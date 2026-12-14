import type { AvailableCommand, CreateElicitationRequest, CreateElicitationResponse, RequestPermissionRequest, RequestPermissionResponse, SessionConfigOption, SessionUpdate, ToolCallUpdate } from "@agentclientprotocol/sdk";
import type { ThreadMessageLike } from "@assistant-ui/react";
import { Project } from "../model/project";
import { PluginSettings } from "../model/settings";
import { CopilotChatSession } from "./copilotChat";
import { CopilotMcpServer, listCopilotMcpServers } from "./copilotCatalog";
import { questionFields } from "../util/copilotQuestions";
import { listCopilotSessions } from "./copilotSessions";

type MessagePart = Exclude<ThreadMessageLike["content"], string>[number];

export interface ChatPermission {
  id: number;
  request: RequestPermissionRequest;
  choose(optionId?: string): void;
}

export interface ChatQuestion {
  id: number;
  request: CreateElicitationRequest;
  answer(response: CreateElicitationResponse): void;
}

export interface ConversationState {
  project: Project | null;
  messages: readonly ThreadMessageLike[];
  permissions: readonly ChatPermission[];
  questions: readonly ChatQuestion[];
  running: boolean;
  enabled: boolean;
  status: string;
  error: string | null;
  notice: string | null;
  connected: boolean;
  connecting: boolean;
  configuring: boolean;
  commands: readonly AvailableCommand[];
  configOptions: readonly SessionConfigOption[];
  mcpServers: readonly CopilotMcpServer[];
  mcpLoading: boolean;
  mcpLoaded: boolean;
  mcpError: string | null;
}

export class CopilotConversation {
  private state: ConversationState;
  private listeners = new Set<() => void>();
  private session: CopilotChatSession | null = null;
  private savedSessionId: string | undefined;
  private savedHasHistory = false;
  private sequence = 0;
  private turn = 0;
  private closed = false;
  private restoring = false;
  private assistantId: string | undefined;
  private messageId: string | null | undefined;
  private tools = new Map<string, ToolCallUpdate>();
  private catalogRequest: AbortController | null = null;

  constructor(private settings: PluginSettings, private saveLayout: () => void) {
    this.state = {
      project: null, messages: [], permissions: [], questions: [], running: false,
      enabled: settings.copilotChatEnabled, status: "Ready", error: null, notice: null,
      connected: false, connecting: false, configuring: false,
      commands: [], configOptions: [], mcpServers: [], mcpLoading: false, mcpLoaded: false, mcpError: null,
    };
  }

  getSnapshot = (): ConversationState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private update(patch: Partial<ConversationState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  refreshSettings(): void { this.update({ enabled: this.settings.copilotChatEnabled }); }
  listSessions(signal: AbortSignal) { return listCopilotSessions(this.settings.environmentVariables, signal); }
  open(): void { this.closed = false; }

  getState(): Record<string, unknown> {
    return {
      projectPath: this.state.project?.file.path,
      sessionId: this.session?.sessionId ?? this.savedSessionId,
      hasHistory: this.hasConversationHistory(),
    };
  }

  private hasConversationHistory(): boolean {
    return this.savedHasHistory || this.state.messages.some((message) =>
      typeof message.content === "string" ? !!message.content.trim()
        : message.content.some((part) => part.type !== "text" || !!part.text.trim()),
    );
  }

  showProject(project: Project, sessionId?: string, hasHistory = false): void {
    if (this.state.project?.file.path === project.file.path) return;
    this.turn++;
    this.clearDiscovery();
    this.session?.dispose();
    this.session = null;
    this.savedSessionId = sessionId;
    this.savedHasHistory = hasHistory;
    this.clearMessages();
    this.update({ project, running: false, error: null, notice: null, status: sessionId ? "Send a message to restore this conversation." : "Ready" });
  }

  private clearDiscovery(): void {
    this.catalogRequest?.abort();
    this.catalogRequest = null;
    this.update({
      connected: false, connecting: false, configuring: false,
      commands: [], configOptions: [], mcpServers: [], mcpLoading: false, mcpLoaded: false, mcpError: null,
    });
  }

  private clearMessages(): void {
    this.assistantId = undefined;
    this.messageId = undefined;
    this.tools.clear();
    this.update({ messages: [], permissions: [], questions: [] });
  }

  async send(text: string): Promise<void> {
    const project = this.state.project;
    if (this.closed || this.state.running || this.state.configuring || !project || !text.trim()) return;
    if (!this.settings.copilotChatEnabled) {
      this.update({ error: "Copilot chat is disabled in My Project Panel settings." });
      return;
    }
    const turn = ++this.turn;
    this.update({ running: true, error: null, status: this.session?.connected ? "Working..." : "Connecting to Copilot..." });
    const session = this.getSession();
    try {
      await session.start();
      if (this.closed || this.session !== session || this.turn !== turn) return;
      this.sessionReady(session);
      this.assistantId = undefined;
      this.appendMessage("user", [{ type: "text", text: text.trim() }]);
      this.update({ status: "Working..." });
      const response = await session.prompt(text.trim());
      if (!this.closed && this.turn === turn) {
        this.update({ status: response.stopReason === "cancelled" ? "Stopped" : "Ready" });
      }
    } catch (error) {
      if (!this.closed && this.turn === turn) {
        this.update({
          error: error instanceof Error ? error.message : String(error),
          status: "Check Copilot CLI sign-in and settings, then try again.",
          connecting: false,
        });
      }
      if (!session.connected && this.session === session) this.session = null;
    } finally {
      if (!this.closed && this.turn === turn) {
        this.restoring = false;
        this.finishTools();
        this.update({ running: false });
      }
    }
  }

  private getSession(): CopilotChatSession {
    if (this.session) return this.session;
    const project = this.state.project!;
    this.restoring = !!this.savedSessionId;
    if (this.restoring) this.clearMessages();
    const session = new CopilotChatSession({
      cwd: project.absDir,
      parameters: this.settings.copilotChatParameters,
      environmentVariables: this.settings.environmentVariables,
      sessionId: this.savedSessionId,
    }, {
      onUpdate: (update) => { if (!this.closed && this.session === session) this.onUpdate(update); },
      onPermission: (request, signal) => this.requestPermission(request, signal),
      onElicitation: (request, signal) => this.requestQuestion(request, signal),
      onSessionUnavailable: () => {
        if (this.closed || this.session !== session) return;
        const hasHistory = this.hasConversationHistory();
        this.savedSessionId = undefined;
        this.savedHasHistory = false;
        this.restoring = false;
        this.clearMessages();
        this.update({
          commands: [], configOptions: [],
          notice: hasHistory ? "The previous conversation is unavailable. A new chat has been started." : null,
        });
        this.saveLayout();
      },
      onDisconnect: (error) => {
        if (this.closed || this.session !== session) return;
        this.session = null;
        this.update({
          connected: false, connecting: false, configuring: false,
          commands: [], configOptions: [],
          error: error.message, status: "Disconnected. Send a message to reconnect.",
        });
      },
    });
    this.session = session;
    this.update({ connected: false, connecting: true, commands: [], configOptions: [] });
    return session;
  }

  private sessionReady(session: CopilotChatSession): void {
    this.restoring = false;
    this.savedSessionId = session.sessionId ?? undefined;
    this.update({ connected: true, connecting: false });
    this.saveLayout();
  }

  async prepare(): Promise<void> {
    if (this.closed || !this.state.project || !this.settings.copilotChatEnabled ||
        this.state.connected || this.state.connecting || this.state.running) return;
    const session = this.getSession();
    this.update({ error: null, status: "Connecting to Copilot..." });
    try {
      await session.start();
      if (!this.closed && this.session === session) {
        this.sessionReady(session);
        if (!this.state.running) this.update({ status: "Ready" });
      }
    } catch (error) {
      if (!this.closed && this.session === session) {
        this.session = null;
        this.update({
          connecting: false, connected: false,
          error: error instanceof Error ? error.message : String(error), status: "Could not connect to Copilot.",
        });
      }
    }
  }

  async setModel(value: string): Promise<void> {
    const session = this.session;
    if (this.closed || !this.settings.copilotChatEnabled || !session?.connected ||
        this.state.running || this.state.configuring) return;
    this.update({ configuring: true, error: null, status: "Switching model..." });
    try {
      await session.setModel(value);
      if (!this.closed && this.session === session) this.update({ status: "Ready" });
    } catch (error) {
      if (!this.closed && this.session === session) {
        this.update({ error: error instanceof Error ? error.message : String(error), status: "Could not change model." });
      }
    } finally {
      if (!this.closed && this.session === session) this.update({ configuring: false });
    }
  }

  async loadMcpServers(): Promise<void> {
    if (this.closed || !this.state.project || !this.settings.copilotChatEnabled ||
        this.state.mcpLoading || this.state.mcpLoaded) return;
    const request = new AbortController();
    this.catalogRequest = request;
    this.update({ mcpLoading: true, mcpError: null });
    try {
      const servers = await listCopilotMcpServers(this.state.project.absDir, this.settings.environmentVariables, request.signal);
      if (!this.closed && this.catalogRequest === request) this.update({ mcpServers: servers, mcpLoaded: true });
    } catch (error) {
      if (!this.closed && this.catalogRequest === request && !request.signal.aborted) {
        this.update({ mcpError: error instanceof Error ? error.message : String(error), mcpLoaded: true });
      }
    } finally {
      if (!this.closed && this.catalogRequest === request) {
        this.catalogRequest = null;
        this.update({ mcpLoading: false });
      }
    }
  }

  async stop(): Promise<void> {
    if (!this.state.running || !this.session) return;
    if (!this.session.connected) {
      this.turn++;
      this.session.dispose();
      this.session = null;
      this.clearDiscovery();
      this.restoring = false;
      this.finishTools();
      this.update({ running: false, permissions: [], status: "Stopped", error: null });
      return;
    }
    this.update({ status: "Stopping..." });
    try { await this.session.cancel(); }
    catch (error) { this.update({ error: String(error) }); }
  }

  reset(): void {
    if (this.state.running || this.state.configuring) return;
    this.turn++;
    this.clearDiscovery();
    this.session?.dispose();
    this.session = null;
    this.savedSessionId = undefined;
    this.savedHasHistory = false;
    this.clearMessages();
    this.update({ status: "Ready", error: null, notice: null });
    this.saveLayout();
  }

  private appendMessage(role: "user" | "assistant", content: MessagePart[]): string {
    const id = `message-${++this.sequence}`;
    this.update({ messages: [...this.state.messages, { id, role, content }] });
    if (role === "user") this.saveLayout();
    return id;
  }

  private assistant(): string {
    return this.assistantId ?? (this.assistantId = this.appendMessage("assistant", []));
  }

  private changeContent(id: string, change: (parts: readonly MessagePart[]) => MessagePart[]): void {
    this.update({ messages: this.state.messages.map((message) =>
      message.id === id ? { ...message, content: change(message.content as readonly MessagePart[]) } : message,
    ) });
  }

  private onUpdate(update: SessionUpdate): void {
    if (update.sessionUpdate === "available_commands_update") {
      this.update({ commands: update.availableCommands });
    } else if (update.sessionUpdate === "config_option_update") {
      this.update({ configOptions: update.configOptions });
    } else if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
      if (update.messageId && update.messageId !== this.messageId) this.assistantId = undefined;
      this.messageId = update.messageId;
      const text = update.content.text;
      this.changeContent(this.assistant(), (parts) => {
        const last = parts[parts.length - 1];
        return last?.type === "text"
          ? [...parts.slice(0, -1), { ...last, text: last.text + text }]
          : [...parts, { type: "text", text }];
      });
    } else if (this.restoring && update.sessionUpdate === "user_message_chunk" && update.content.type === "text") {
      const last = this.state.messages[this.state.messages.length - 1];
      const text = update.content.text;
      if (last?.role === "user" && (!update.messageId || update.messageId === this.messageId)) {
        this.changeContent(last.id!, (parts) => [{ type: "text", text: (parts[0]?.type === "text" ? parts[0].text : "") + text }]);
      } else {
        this.appendMessage("user", [{ type: "text", text }]);
      }
      this.messageId = update.messageId;
      this.assistantId = undefined;
    } else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      this.updateTool(update);
    } else if (update.sessionUpdate === "plan") {
      this.update({ status: update.entries.find((entry) => entry.status === "in_progress")?.content ?? "Working..." });
    } else if (update.sessionUpdate === "notice") {
      this.update({ status: [update.title, update.description].filter(Boolean).join(": ") });
    }
  }

  private updateTool(update: ToolCallUpdate): void {
    const tool = { ...this.tools.get(update.toolCallId), ...update };
    this.tools.set(tool.toolCallId, tool);
    const input = tool.rawInput ?? tool.content ?? {};
    const part: MessagePart = {
      type: "tool-call", toolCallId: tool.toolCallId, toolName: tool.title ?? "Tool",
      args: { input: JSON.stringify(input) },
      argsText: JSON.stringify(input, null, 2),
      ...(tool.status === "completed" || tool.status === "failed"
        ? { result: tool.rawOutput ?? tool.content ?? tool.status, isError: tool.status === "failed" } : {}),
    };
    const existing = this.state.messages.find((message) =>
      Array.isArray(message.content) && message.content.some((item) => item.type === "tool-call" && item.toolCallId === tool.toolCallId),
    );
    if (existing) {
      this.changeContent(existing.id!, (parts) => parts.map((item) =>
        item.type === "tool-call" && item.toolCallId === tool.toolCallId ? part : item,
      ));
    } else {
      this.changeContent(this.assistant(), (parts) => [...parts, part]);
    }
  }

  private finishTools(): void {
    for (const tool of this.tools.values()) {
      if (tool.status !== "completed" && tool.status !== "failed") {
        this.updateTool({ ...tool, status: "failed", rawOutput: "Tool did not complete." });
      }
    }
  }

  private requestPermission(
    request: RequestPermissionRequest, signal: AbortSignal,
  ): Promise<RequestPermissionResponse> {
    if (signal.aborted || this.closed) return Promise.resolve({ outcome: { outcome: "cancelled" } });
    this.updateTool(request.toolCall);
    return new Promise((resolve) => {
      const id = ++this.sequence;
      let answered = false;
      const choose = (optionId?: string) => {
        if (answered) return;
        if (optionId && !request.options.some((option) => option.optionId === optionId)) return;
        answered = true;
        signal.removeEventListener("abort", abort);
        this.update({ permissions: this.state.permissions.filter((permission) => permission.id !== id), status: "Working..." });
        resolve({ outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } });
      };
      const abort = () => choose();
      signal.addEventListener("abort", abort, { once: true });
      this.update({ permissions: [...this.state.permissions, { id, request, choose }], status: "Waiting for your permission..." });
    });
  }

  private requestQuestion(request: CreateElicitationRequest, signal: AbortSignal): Promise<CreateElicitationResponse> {
    if (signal.aborted || this.closed) return Promise.resolve({ action: "cancel" });
    if (!questionFields(request)) return Promise.resolve({ action: "decline" });
    return new Promise((resolve) => {
      const id = ++this.sequence;
      let answered = false;
      const answer = (response: CreateElicitationResponse) => {
        if (answered) return;
        answered = true;
        signal.removeEventListener("abort", abort);
        this.update({ questions: this.state.questions.filter((question) => question.id !== id), status: "Working..." });
        resolve(response);
      };
      const abort = () => answer({ action: "cancel" });
      signal.addEventListener("abort", abort, { once: true });
      this.update({ questions: [...this.state.questions, { id, request, answer }], status: "Waiting for your answer..." });
    });
  }

  dispose(): void {
    this.closed = true;
    this.turn++;
    this.clearDiscovery();
    this.session?.dispose();
    this.session = null;
    this.update({ running: false, permissions: [], questions: [] });
  }
}
