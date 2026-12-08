import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ComposerPrimitive, useAui, useAuiState } from "@assistant-ui/react";
import type { CopilotConversation, ConversationState } from "../services/copilotConversation";
import { copilotCompletions, copilotModelOption, type CopilotCompletion } from "../util/copilotCompletion";

export function CopilotComposer({ conversation, state }: { conversation: CopilotConversation; state: ConversationState }) {
  const aui = useAui();
  const text = useAuiState((s) => s.composer.text);
  const input = useRef<HTMLTextAreaElement>(null);
  const pendingCursor = useRef<number | null>(null);
  const [cursor, setCursor] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const suggestions = useMemo(() => copilotCompletions(text, cursor, state.commands, state.mcpServers),
    [text, cursor, state.commands, state.mcpServers]);
  const model = copilotModelOption(state.configOptions);
  const open = focused && !dismissed && state.enabled && !state.running && !!suggestions &&
    (suggestions.items.length > 0 || suggestions.kind === "mcp");
  const index = Math.min(active, Math.max(0, (suggestions?.items.length ?? 0) - 1));

  useEffect(() => { setActive(0); setDismissed(false); }, [text, cursor]);
  useEffect(() => {
    if (focused && state.enabled && /^\/mcp(?:\s|$)/i.test(text)) void conversation.loadMcpServers();
  }, [text, focused, state.project, state.enabled, conversation]);
  useEffect(() => {
    if (pendingCursor.current !== null) {
      input.current?.focus();
      input.current?.setSelectionRange(pendingCursor.current, pendingCursor.current);
      pendingCursor.current = null;
    }
    if (!text) setCursor(0);
  }, [text]);
  useEffect(() => {
    if (open) document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: "nearest" });
  }, [open, index, listId]);

  function choose(item: CopilotCompletion) {
    if (!suggestions) return;
    const value = `${item.value} ${text.slice(suggestions.end).replace(/^ /, "")}`;
    pendingCursor.current = item.value.length + 1;
    setCursor(pendingCursor.current);
    aui.composer.setText(value);
  }

  return <ComposerPrimitive.Root className="mpp-chat-composer">
    {state.error && <div className="mpp-chat-error" role="alert">{state.error}</div>}
    <div className="mpp-chat-status" role="status">{!state.enabled ? "Copilot chat is disabled in settings." : state.status}</div>
    <div className="mpp-chat-input-wrap">
      <ComposerPrimitive.Input ref={input} className="mpp-chat-input" placeholder="Message Copilot..." aria-label="Message Copilot" rows={3}
        role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-activedescendant={open && suggestions?.items.length ? `${listId}-${index}` : undefined}
        onFocus={() => { setFocused(true); void conversation.prepare(); }}
        onBlur={() => setFocused(false)}
        onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
        onChange={(event) => {
          setCursor(event.currentTarget.selectionStart);
          if (event.currentTarget.value.startsWith("/")) void conversation.prepare();
          if (/^\/mcp(?:\s|$)/i.test(event.currentTarget.value)) void conversation.loadMcpServers();
        }}
        onKeyDown={(event) => {
          if (!open || event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") { event.preventDefault(); setDismissed(true); return; }
          if (!suggestions?.items.length || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setActive((index + (event.key === "ArrowDown" ? 1 : suggestions.items.length - 1)) % suggestions.items.length);
          } else if (event.key === "Tab" || event.key === "Enter") {
            event.preventDefault();
            choose(suggestions.items[index]);
          }
        }}
      />
      {open && <div className="mpp-chat-completions" role="listbox" id={listId} aria-label={suggestions?.kind === "mcp" ? "MCP servers" : "Copilot commands and skills"}>
        {suggestions?.items.map((item, i) => <button type="button" role="option" id={`${listId}-${i}`} key={item.value} aria-selected={i === index}
          onMouseDown={(event) => event.preventDefault()} onClick={() => choose(item)}>
          <strong>{item.label}</strong><span>{item.description}</span>
        </button>)}
        {suggestions?.kind === "mcp" && <>
          {state.mcpLoading && <div className="mpp-chat-completion-note" role="status">Loading configured MCP servers...</div>}
          {state.mcpError && <div className="mpp-chat-completion-note" role="alert">{state.mcpError}</div>}
          {state.mcpLoaded && !state.mcpError && !state.mcpServers.length &&
            <div className="mpp-chat-completion-note">No configured MCP servers.</div>}
        </>}
      </div>}
    </div>
    <div className="mpp-chat-compose-actions">
      <div className="mpp-chat-model">
        {model?.type === "select" ? <select aria-label="Copilot model" value={model.currentValue}
          disabled={!state.enabled || !state.connected || state.running || state.configuring}
          onChange={(event) => void conversation.setModel(event.currentTarget.value)}>
          {model.options.map((option) => "options" in option
            ? <optgroup key={option.group} label={option.name}>{option.options.map((value) =>
              <option key={value.value} value={value.value}>{value.name}</option>)}</optgroup>
            : <option key={option.value} value={option.value}>{option.name}</option>)}
        </select> : state.connected
          ? <span className="mpp-chat-hint">Model selection unavailable</span>
          : <button type="button" disabled={!state.enabled || !state.project || state.connecting} onClick={() => void conversation.prepare()}>
            {state.connecting ? "Loading models..." : "Load models"}
          </button>}
      </div>
      <span className="mpp-chat-hint">Enter to send, Shift+Enter for a new line</span>
      {state.running
        ? <ComposerPrimitive.Cancel disabled={state.status === "Stopping..."}>Stop</ComposerPrimitive.Cancel>
        : <ComposerPrimitive.Send className="mod-cta" disabled={state.configuring}>Send</ComposerPrimitive.Send>}
    </div>
  </ComposerPrimitive.Root>;
}
