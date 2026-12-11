import { ChildProcessWithoutNullStreams, spawn } from "child_process";
import { Readable, Writable } from "stream";
import { clearTimeout, setTimeout } from "timers";
import * as acp from "@agentclientprotocol/sdk";
import { environmentExports } from "../util/environment";

export interface CopilotChatOptions {
  cwd: string;
  parameters: string;
  environmentVariables: string;
  sessionId?: string;
}

export interface CopilotChatCallbacks {
  onUpdate(update: acp.SessionUpdate): void;
  onPermission(request: acp.RequestPermissionRequest, signal: AbortSignal): Promise<acp.RequestPermissionResponse>;
  onElicitation?(request: acp.CreateElicitationRequest, signal: AbortSignal): Promise<acp.CreateElicitationResponse>;
  onDisconnect(error: Error): void;
  onSessionUnavailable?(): void;
}

export class CopilotChatSession {
  sessionId: string | null = null;
  private process: ChildProcessWithoutNullStreams | null = null;
  private connection: acp.ClientConnection | null = null;
  private starting: Promise<void> | null = null;
  private disposed = false;
  private prompting = false;
  private cancelling = false;
  private stderr = "";
  private permissions = new Set<AbortController>();
  private cancelTimer: ReturnType<typeof setTimeout> | null = null;
  private configOptions: acp.SessionConfigOption[] = [];
  private historyUnavailable = false;

  constructor(
    private options: CopilotChatOptions,
    private callbacks: CopilotChatCallbacks,
    private spawnProcess: typeof spawn = spawn,
  ) {}

  get connected(): boolean {
    return !!this.sessionId && !this.disposed;
  }

  start(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error("Copilot connection is closed. Start a new connection."));
    if (this.connected) return Promise.resolve();
    return this.starting ?? (this.starting = this.connect());
  }

  private async connect(): Promise<void> {
    try {
      if (process.platform === "win32") throw new Error("Copilot chat currently requires macOS or Linux.");
      const exports = environmentExports(this.options.environmentVariables);
      const shell = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
      const command = `export PATH="$HOME/.local/bin:$PATH"; ${exports}exec copilot --acp ${this.options.parameters}`;
      const child = this.spawnProcess(shell, ["-l", "-c", command], {
        cwd: this.options.cwd,
        stdio: ["pipe", "pipe", "pipe"],
      }) as ChildProcessWithoutNullStreams;
      this.process = child;
      child.stderr.on("data", (data) => { this.stderr = (this.stderr + data.toString()).slice(-4000); });
      child.on("error", (error) => this.disconnected(new Error(`Could not start Copilot: ${error.message}`)));
      child.on("exit", (code, signal) => this.disconnected(new Error(
        `Copilot exited (${signal ?? code ?? "unknown"}). ${this.stderr.trim() || "Check that copilot is installed and run copilot login in a terminal."}`,
      )));

      const client = acp.client({ name: "my-project-panel" })
        .onNotification("session/update", ({ params }) => {
          const expectedSession = this.sessionId ?? (this.historyUnavailable ? undefined : this.options.sessionId);
          if (!this.disposed && (!expectedSession || params.sessionId === expectedSession)) {
            if (params.update.sessionUpdate === "config_option_update") {
              this.configOptions = params.update.configOptions;
            }
            this.callbacks.onUpdate(params.update);
          }
        })
        .onRequest("session/request_permission", ({ params, signal }) => this.requestPermission(params, signal))
        .onRequest("elicitation/create", ({ params, signal }) => this.requestElicitation(params, signal));
      const connection = client.connect(acp.ndJsonStream(
        Writable.toWeb(child.stdin),
        Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      ));
      this.connection = connection;
      void connection.closed.then(() => this.disconnected(new Error(
        `Copilot connection closed. ${this.stderr.trim() || "Check your CLI installation and sign-in with copilot login."}`,
      )));

      const initialized = await this.withTimeout(connection.agent.request("initialize", {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientInfo: { name: "my-project-panel", title: "My Project Panel", version: "1.0.0" },
        clientCapabilities: {
          ...(this.callbacks.onElicitation ? { elicitation: { form: {} } } : {}),
          _meta: { "github.com/copilot": { interactive: true } },
        },
      }), 30000);
      if (initialized.protocolVersion !== acp.PROTOCOL_VERSION) {
        throw new Error("Unsupported Copilot ACP version. Update Copilot CLI.");
      }
      if (this.options.sessionId) {
        if (!initialized.agentCapabilities?.loadSession) {
          throw new Error("This Copilot version cannot restore the conversation. Use New chat.");
        }
        try {
          const session = await this.withTimeout(connection.agent.request("session/load", {
            sessionId: this.options.sessionId, cwd: this.options.cwd, mcpServers: [],
          }), 90000);
          this.sessionId = this.options.sessionId;
          if (session.configOptions) this.updateConfig(session.configOptions);
        } catch (error) {
          if (!this.isMissingSession(error, this.options.sessionId)) throw error;
          this.historyUnavailable = true;
          this.configOptions = [];
          this.abortPermissions();
          this.callbacks.onSessionUnavailable?.();
        }
      }
      if (!this.sessionId) {
        const session = await this.withTimeout(connection.agent.request("session/new", {
          cwd: this.options.cwd, mcpServers: [],
        }), 90000);
        this.sessionId = session.sessionId;
        if (session.configOptions) this.updateConfig(session.configOptions);
      }
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  private isMissingSession(error: unknown, sessionId: string): boolean {
    if (!(error instanceof acp.RequestError) || error.code !== -32002) return false;
    if (error.data && typeof error.data === "object" && "sessionId" in error.data) {
      return error.data.sessionId === sessionId;
    }
    return error.message.toLowerCase() === `Resource not found: Session ${sessionId} not found`.toLowerCase();
  }

  private updateConfig(configOptions: acp.SessionConfigOption[]): void {
    if (this.disposed) return;
    this.configOptions = configOptions;
    this.callbacks.onUpdate({ sessionUpdate: "config_option_update", configOptions });
  }

  async setModel(value: string): Promise<void> {
    if (!this.connected || !this.connection || this.prompting) {
      throw new Error("Connect to Copilot and finish the current turn before changing models.");
    }
    const config = this.configOptions.find((option) => option.type === "select" &&
      (option.category === "model" || option.id === "model"));
    if (!config || config.type !== "select" ||
        !config.options.flatMap((option) => "options" in option ? option.options : [option])
          .some((option) => option.value === value)) {
      throw new Error("This model is not available in the Copilot session.");
    }
    const response = await this.withTimeout(this.connection.agent.request("session/set_config_option", {
      sessionId: this.sessionId!, configId: config.id, value,
    }), 30000);
    this.updateConfig(response.configOptions);
  }

  private async withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(
            "Copilot connection timed out. Check your CLI sign-in and MCP server configuration.",
          )), milliseconds);
        }),
      ]);
    } finally {
      clearTimeout(timer!);
    }
  }

  async prompt(text: string): Promise<acp.PromptResponse> {
    if (this.prompting) throw new Error("Wait for the current response or stop it first.");
    this.prompting = true;
    this.cancelling = false;
    try {
      await this.start();
      return await this.connection!.agent.request("session/prompt", {
        sessionId: this.sessionId!, prompt: [{ type: "text", text }],
      });
    } finally {
      this.prompting = false;
      this.cancelling = false;
      this.abortPermissions();
      if (this.cancelTimer) clearTimeout(this.cancelTimer);
      this.cancelTimer = null;
    }
  }

  async cancel(): Promise<void> {
    this.cancelling = true;
    this.abortPermissions();
    if (!this.connected || !this.connection) { this.dispose(); return; }
    this.cancelTimer = setTimeout(() => {
      this.disconnected(new Error("Copilot did not stop in time. Reconnect to continue this conversation."));
    }, 5000);
    await this.connection.agent.notify("session/cancel", { sessionId: this.sessionId! });
  }

  private async requestPermission(
    request: acp.RequestPermissionRequest, signal: AbortSignal,
  ): Promise<acp.RequestPermissionResponse> {
    const cancelled: acp.RequestPermissionResponse = { outcome: { outcome: "cancelled" } };
    if (this.disposed || this.cancelling || (this.sessionId && request.sessionId !== this.sessionId)) return cancelled;
    const controller = new AbortController();
    const abort = () => controller.abort();
    this.permissions.add(controller);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    try {
      const response = await this.callbacks.onPermission(request, controller.signal);
      if (controller.signal.aborted) return cancelled;
      const outcome = response.outcome;
      if (outcome.outcome === "selected" &&
          !request.options.some((option) => option.optionId === outcome.optionId)) return cancelled;
      return response;
    } finally {
      signal.removeEventListener("abort", abort);
      this.permissions.delete(controller);
    }
  }

  private abortPermissions(): void {
    for (const controller of this.permissions) controller.abort();
    this.permissions.clear();
  }

  private async requestElicitation(
    request: acp.CreateElicitationRequest, signal: AbortSignal,
  ): Promise<acp.CreateElicitationResponse> {
    if (this.disposed || this.cancelling || signal.aborted ||
        ("sessionId" in request && this.sessionId && request.sessionId !== this.sessionId)) return { action: "cancel" };
    if (request.mode !== "form" || !this.callbacks.onElicitation) return { action: "decline" };
    const controller = new AbortController();
    const abort = () => controller.abort();
    this.permissions.add(controller);
    signal.addEventListener("abort", abort, { once: true });
    try {
      const response = await this.callbacks.onElicitation(request, controller.signal);
      return controller.signal.aborted ? { action: "cancel" } : response;
    } finally {
      signal.removeEventListener("abort", abort);
      this.permissions.delete(controller);
    }
  }

  private disconnected(error: Error): void {
    if (this.disposed) return;
    this.dispose();
    this.callbacks.onDisconnect(error);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abortPermissions();
    if (this.cancelTimer) clearTimeout(this.cancelTimer);
    this.connection?.close();
    const child = this.process;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill();
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 2000);
      timer.unref();
      child.once("exit", () => clearTimeout(timer));
    }
  }
}
