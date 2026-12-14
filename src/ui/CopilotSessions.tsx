import { useEffect, useRef, useState } from "react";
import { setIcon } from "obsidian";
import { CopilotSessionActivity } from "../services/copilotSessions";
import { CopilotConversation } from "../services/copilotConversation";

function SessionStatus({ status }: { status: string | null }) {
  const icon = useRef<HTMLSpanElement>(null);
  const known: Record<string, { icon: string; label: string }> = {
    "Last recorded: turn started": { icon: "clock", label: "Turn started" },
    "Last recorded: turn ended": { icon: "circle-check", label: "Turn ended" },
    "Last recorded: session started": { icon: "log-in", label: "Session started" },
    "Last recorded: session shut down": { icon: "log-out", label: "Session ended" },
  };
  const presentation = status && Object.prototype.hasOwnProperty.call(known, status) ? known[status] : null;
  const iconName = presentation?.icon ?? "circle-help";
  const label = presentation?.label ?? (status ? "Unrecognized" : "Unavailable");
  useEffect(() => {
    const element = icon.current;
    if (!element) return;
    setIcon(element, iconName);
    return () => element.replaceChildren();
  }, [iconName]);
  return <span className="mpp-session-status" role="img" title={status ?? "No recorded status available"}
    aria-label={presentation ? status ?? undefined : status ? `Unrecognized recorded status: ${status}` : "Recorded status unavailable"}>
    <span ref={icon} className={`mpp-session-status-icon${status === "Last recorded: turn started" ? " mpp-session-turn-started" : ""}`} aria-hidden="true" />
    <span>{label}</span>
  </span>;
}

function Preview({ value }: { value: string | null }) {
  return <span className={`mpp-session-preview${value ? "" : " mpp-session-unavailable"}`} title={value ?? "Unavailable"}>
    {value ?? "Unavailable"}
  </span>;
}

export function CopilotSessions({ conversation }: { conversation: CopilotConversation }) {
  const [sessions, setSessions] = useState<CopilotSessionActivity[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const update = async () => {
      try {
        const rows = await conversation.listSessions(controller.signal);
        if (active) { setSessions(rows); setError(null); }
      } catch (failure) {
        if (active) setError(failure instanceof Error ? failure.message : "Could not retrieve local sessions.");
      } finally {
        if (active) { setLoading(false); timer = setTimeout(update, 10000); }
      }
    };
    setLoading(true);
    void update();
    return () => { active = false; controller.abort(); clearTimeout(timer); };
  }, [conversation, refresh]);
  return <section className="mpp-sessions" role="tabpanel" aria-label="Sessions">
    <div className="mpp-sessions-toolbar">
      <div className="mpp-sessions-heading"><strong>Local sessions</strong><span>{sessions.length}</span></div>
      <button onClick={() => setRefresh(value => value + 1)}>Refresh sessions</button>
      <p>All local sessions in the selected Copilot home. Read-only; status describes recorded events, not live process state. Refreshes every 10 seconds.</p>
    </div>
    {loading && <p role="status">Loading local sessions...</p>}
    {error && <p role="alert">{error} {sessions.length > 0 && "Showing the last retrieved snapshot."}</p>}
    {!loading && !error && !sessions.length && <p role="status">No local Copilot sessions found.</p>}
    {sessions.length > 0 && <div className="mpp-sessions-table-scroll" role="region" aria-label="Local Copilot sessions" tabIndex={0}>
      <table className="mpp-sessions-table">
        <caption>Local sessions, newest first. Status reflects the last recorded event.</caption>
        <thead><tr>
          <th scope="col">Session</th>
          <th scope="col">Status</th>
          <th scope="col">Project folder</th>
          <th scope="col">Recent activity</th>
          <th scope="col">Updated</th>
        </tr></thead>
        <tbody>{sessions.map(session => <tr key={session.id}>
          <th scope="row">
            <Preview value={session.name} />
            {session.error && <div className="mpp-session-error" role="alert">{session.error}</div>}
          </th>
          <td><SessionStatus status={session.status} /></td>
          <td className="mpp-session-path"><Preview value={session.cwd} /></td>
          <td><Preview value={session.activity} /></td>
          <td className="mpp-session-updated"><Preview value={session.modifiedAt} /></td>
        </tr>)}</tbody>
      </table>
    </div>}
  </section>;
}
