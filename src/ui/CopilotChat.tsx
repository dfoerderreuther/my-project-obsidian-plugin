import { createContext, useContext, useDeferredValue, useEffect, useRef, useSyncExternalStore } from "react";
import {
  ActionBarPrimitive, AssistantRuntimeProvider, ComposerPrimitive, MessagePrimitive,
  ThreadPrimitive, useExternalStoreRuntime,
  type TextMessagePartProps, type ToolCallMessagePartProps, type ThreadMessageLike,
} from "@assistant-ui/react";
import { App, Component, MarkdownRenderer } from "obsidian";
import { CopilotConversation, ConversationState } from "../services/copilotConversation";

const ChatContext = createContext<{ app: App; state: ConversationState }>(null!);
const convertMessage = (message: ThreadMessageLike) => message;

function MarkdownText({ text }: TextMessagePartProps) {
  const { app, state } = useContext(ChatContext);
  const ref = useRef<HTMLDivElement>(null);
  const deferredText = useDeferredValue(text);
  useEffect(() => {
    const component = new Component();
    component.load();
    const container = document.createElement("div");
    let active = true;
    // Render offscreen so an older asynchronous render cannot overwrite a newer chunk.
    void MarkdownRenderer.render(app, deferredText, container, state.project?.file.path ?? "", component)
      .then(() => { if (active) ref.current?.replaceChildren(...Array.from(container.childNodes)); })
      .catch(() => { if (active && ref.current) ref.current.textContent = deferredText; });
    return () => { active = false; component.unload(); };
  }, [app, deferredText, state.project?.file.path]);
  return <div ref={ref} className="mpp-chat-markdown markdown-rendered" />;
}

function Tool({ toolCallId, toolName, argsText, result, status, isError }: ToolCallMessagePartProps) {
  const { state } = useContext(ChatContext);
  const permissions = state.permissions.filter((permission) => permission.request.toolCall.toolCallId === toolCallId);
  return <div className="mpp-chat-tool-wrapper">
    <details className="mpp-chat-tool" data-status={isError ? "failed" : status.type}>
      <summary>{toolName} ({isError ? "failed" : status.type})</summary>
      <div className="mpp-chat-tool-content"><pre>{argsText}</pre>
        {result !== undefined && <pre>{typeof result === "string" ? result : JSON.stringify(result, null, 2)}</pre>}
      </div>
    </details>
    {permissions.map((permission) => <div className="mpp-chat-permission" key={permission.id} role="group" aria-label="Tool permission">
      <strong>{permission.request.toolCall.title ?? "Copilot requests permission"}</strong>
      <pre>{argsText}</pre>
      <div className="mpp-chat-permission-actions">
        {permission.request.options.map((option) =>
          <button key={option.optionId} onClick={() => permission.choose(option.optionId)}>{option.name}</button>,
        )}
        <button onClick={() => permission.choose()}>Cancel</button>
      </div>
    </div>)}
  </div>;
}

function UserMessage() {
  return <MessagePrimitive.Root className="mpp-chat-message mpp-chat-user">
    <div className="mpp-chat-role">You</div>
    <div className="mpp-chat-user-text"><MessagePrimitive.Parts /></div>
  </MessagePrimitive.Root>;
}

function AssistantMessage() {
  return <MessagePrimitive.Root className="mpp-chat-message mpp-chat-assistant">
    <div className="mpp-chat-role">Copilot</div>
    <MessagePrimitive.Parts components={{ Text: MarkdownText, tools: { Fallback: Tool } }} />
    <ActionBarPrimitive.Root className="mpp-chat-message-actions">
      <ActionBarPrimitive.Copy aria-label="Copy response">Copy</ActionBarPrimitive.Copy>
    </ActionBarPrimitive.Root>
  </MessagePrimitive.Root>;
}

export function CopilotChat({ conversation, app }: { conversation: CopilotConversation; app: App }) {
  const state = useSyncExternalStore(conversation.subscribe, conversation.getSnapshot);
  const runtime = useExternalStoreRuntime({
    messages: state.messages,
    convertMessage,
    isRunning: state.running,
    isDisabled: !state.project || !state.enabled,
    onNew: async (message) => conversation.send(message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n")),
    onCancel: () => conversation.stop(),
  });
  return <ChatContext.Provider value={{ app, state }}>
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className="mpp-chat-thread">
        <header className="mpp-chat-header">
          <div><h2>Copilot</h2><div className="mpp-chat-project">{state.project?.frontmatter.title ?? "Choose a project from My Project Panel"}</div></div>
          <button className="mpp-chat-reset" disabled={state.running || !state.project} onClick={() => conversation.reset()}>New chat</button>
        </header>
        <ThreadPrimitive.Viewport className="mpp-chat-messages">
          {!state.messages.length && <div className="mpp-chat-welcome">Ask about this project or work on its files. Copilot uses your local CLI sign-in and configuration.</div>}
          <ThreadPrimitive.Messages>{({ message }) => message.role === "user" ? <UserMessage /> : <AssistantMessage />}</ThreadPrimitive.Messages>
          <ThreadPrimitive.ScrollToBottom className="mpp-chat-latest" aria-label="Scroll to latest message">Latest</ThreadPrimitive.ScrollToBottom>
        </ThreadPrimitive.Viewport>
        <ComposerPrimitive.Root className="mpp-chat-composer">
          {state.error && <div className="mpp-chat-error" role="alert">{state.error}</div>}
          <div className="mpp-chat-status" role="status">{!state.enabled ? "Copilot chat is disabled in settings." : state.status}</div>
          <ComposerPrimitive.Input className="mpp-chat-input" placeholder="Message Copilot..." aria-label="Message Copilot" rows={3} />
          <div className="mpp-chat-compose-actions">
            <span className="mpp-chat-hint">Enter to send, Shift+Enter for a new line</span>
            {state.running
              ? <ComposerPrimitive.Cancel disabled={state.status === "Stopping..."}>Stop</ComposerPrimitive.Cancel>
              : <ComposerPrimitive.Send className="mod-cta">Send</ComposerPrimitive.Send>}
          </div>
        </ComposerPrimitive.Root>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  </ChatContext.Provider>;
}
