import type { RequestPermissionRequest, RequestPermissionResponse, SessionUpdate, ToolCallUpdate } from "@agentclientprotocol/sdk";
import type { ThreadMessageLike } from "@assistant-ui/react";
import { Project } from "../model/project";
import { PluginSettings } from "../model/settings";
import { CopilotChatSession } from "./copilotChat";

type MessagePart = Exclude<ThreadMessageLike["content"], string>[number];

export interface ChatPermission {
  id: number;
  request: RequestPermissionRequest;
  choose(optionId?: string): void;
}

export interface ConversationState {
  project: Project | null;
  messages: readonly ThreadMessageLike[];
  permissions: readonly ChatPermission[];
  running: boolean;
  enabled: boolean;
  status: string;
  error: string | null;
}

export class CopilotConversation {
  private state: ConversationState;
  private listeners = new Set<() => void>();
  private session: CopilotChatSession | null = null;
  private savedSessionId: string | undefined;
  private sequence = 0;
  private turn = 0;
  private closed = false;
  private restoring = false;
  private assistantId: string | undefined;
  private messageId: string | null | undefined;
  private tools = new Map<string, ToolCallUpdate>();

  constructor(private settings: PluginSettings, private saveLayout: () => void) {
    this.state = {
      project: null, messages: [], permissions: [], running: false,
      enabled: settings.copilotChatEnabled, status: "Ready", error: null,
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
  open(): void { this.closed = false; }

  getState(): Record<string, unknown> {
    return { projectPath: this.state.project?.file.path, sessionId: this.session?.sessionId ?? this.savedSessionId };
  }

  showProject(project: Project, sessionId?: string): void {
    if (this.state.project?.file.path === project.file.path) return;
    this.turn++;
    this.session?.dispose();
    this.session = null;
    this.savedSessionId = sessionId;
    this.clearMessages();
    this.update({ project, running: false, error: null, status: sessionId ? "Send a message to restore this conversation." : "Ready" });
  }

  private clearMessages(): void {
    this.assistantId = undefined;
    this.messageId = undefined;
    this.tools.clear();
    this.update({ messages: [], permissions: [] });
  }

  async send(text: string): Promise<void> {
    const project = this.state.project;
    if (this.closed || this.state.running || !project || !text.trim()) return;
    if (!this.settings.copilotChatEnabled) {
      this.update({ error: "Copilot chat is disabled in My Project Panel settings." });
      return;
    }
    const turn = ++this.turn;
    this.update({ running: true, error: null, status: this.session?.connected ? "Working..." : "Connecting to Copilot..." });
    let session = this.session;
    if (!session) {
      this.restoring = !!this.savedSessionId;
      if (this.restoring) this.clearMessages();
      session = new CopilotChatSession({
        cwd: project.absDir,
        parameters: this.settings.copilotChatParameters,
        environmentVariables: this.settings.environmentVariables,
        sessionId: this.savedSessionId,
      }, {
        onUpdate: (update) => { if (!this.closed && this.session === session) this.onUpdate(update); },
        onPermission: (request, signal) => this.requestPermission(request, signal),
        onDisconnect: (error) => {
          if (this.closed || this.session !== session) return;
          this.session = null;
          this.update({ error: error.message, status: "Disconnected. Send a message to reconnect." });
        },
      });
      this.session = session;
    }
    try {
      await session.start();
      if (this.closed || this.session !== session || this.turn !== turn) return;
      this.restoring = false;
      this.savedSessionId = session.sessionId ?? undefined;
      this.saveLayout();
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

  async stop(): Promise<void> {
    if (!this.state.running || !this.session) return;
    if (!this.session.connected) {
      this.turn++;
      this.session.dispose();
      this.session = null;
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
    if (this.state.running) return;
    this.turn++;
    this.session?.dispose();
    this.session = null;
    this.savedSessionId = undefined;
    this.clearMessages();
    this.update({ status: "Ready", error: null });
    this.saveLayout();
  }

  private appendMessage(role: "user" | "assistant", content: MessagePart[]): string {
    const id = `message-${++this.sequence}`;
    this.update({ messages: [...this.state.messages, { id, role, content }] });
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
    if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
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

  dispose(): void {
    this.closed = true;
    this.turn++;
    this.session?.dispose();
    this.session = null;
    this.update({ running: false, permissions: [] });
  }
}
