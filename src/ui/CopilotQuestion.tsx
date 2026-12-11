import { useId, useState } from "react";
import type { ElicitationContentValue } from "@agentclientprotocol/sdk";
import type { ChatQuestion } from "../services/copilotConversation";
import { questionFields } from "../util/copilotQuestions";

export function CopilotQuestion({ question }: { question: ChatQuestion }) {
  const fields = questionFields(question.request) ?? [];
  const id = useId();
  const [values, setValues] = useState<Record<string, ElicitationContentValue>>(() =>
    Object.fromEntries(fields.filter((field) => field.initial !== undefined && field.initial !== null)
      .map((field) => [field.name, field.initial!])));
  const [error, setError] = useState<string | null>(null);
  const set = (name: string, value: ElicitationContentValue) => setValues((current) => ({ ...current, [name]: value }));
  return <form className="mpp-chat-question" aria-label="Copilot question" onSubmit={(event) => {
    event.preventDefault();
    const content: Record<string, ElicitationContentValue> = {};
    for (const field of fields) {
      const value = values[field.name];
      if (value === undefined || value === "") {
        if (field.required) { setError(`Answer "${field.title}" before submitting.`); return; }
        continue;
      }
      if (Array.isArray(value) && ((field.min != null && value.length < field.min) ||
          (field.max != null && value.length > field.max))) {
        setError(`Check the number of choices for "${field.title}".`); return;
      }
      content[field.name] = value;
    }
    question.answer({ action: "accept", content });
  }}>
    <p className="mpp-chat-question-message">{question.request.message}</p>
    {fields.map((field, index) => {
      const inputId = `${id}-${index}`;
      const helpId = `${inputId}-help`;
      const value = values[field.name];
      return <div className="mpp-chat-question-field" key={field.name}>
        <label id={`${inputId}-label`} htmlFor={inputId}>{field.title}{field.required && " *"}</label>
        {field.description && <p id={helpId}>{field.description}</p>}
        {field.type === "array" ? <div role="group" aria-labelledby={`${inputId}-label`} aria-describedby={field.description ? helpId : undefined}>
          {field.choices?.map((choice) => <label className="mpp-chat-question-choice" key={choice.value}>
            <input type="checkbox" checked={Array.isArray(value) && value.includes(choice.value)}
              onChange={(event) => {
                const selected = Array.isArray(value) ? value : [];
                set(field.name, event.target.checked ? [...selected, choice.value] : selected.filter((item) => item !== choice.value));
              }} />{choice.label}
          </label>)}
        </div> : field.type === "boolean" ? <select id={inputId} value={value === undefined ? "" : String(value)} required={field.required}
          aria-describedby={field.description ? helpId : undefined} onChange={(event) => {
            if (event.target.value === "") setValues((current) => { const next = { ...current }; delete next[field.name]; return next; });
            else set(field.name, event.target.value === "true");
          }}>
          <option value="">Choose...</option><option value="true">Yes</option><option value="false">No</option>
        </select> : field.choices ? <select id={inputId} value={typeof value === "string" ? value : ""} required={field.required}
          aria-describedby={field.description ? helpId : undefined} onChange={(event) => set(field.name, event.target.value)}>
          <option value="">Choose...</option>
          {field.choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        </select> : <input id={inputId} type={field.type === "string" ? field.format === "email" ? "email" : field.format === "uri" ? "url" : "text" : "number"} value={typeof value === "string" || typeof value === "number" ? value : ""}
          required={field.required} min={field.min ?? undefined} max={field.max ?? undefined}
          step={field.type === "integer" ? 1 : "any"} minLength={field.minLength ?? undefined} maxLength={field.maxLength ?? undefined}
          pattern={field.pattern ?? undefined}
          aria-describedby={field.description ? helpId : undefined}
          onChange={(event) => set(field.name, field.type === "string" || event.target.value === "" ? event.target.value : Number(event.target.value))} />}
      </div>;
    })}
    {error && <p role="alert">{error}</p>}
    <div className="mpp-chat-permission-actions">
      <button type="submit">Submit answer</button>
      <button type="button" onClick={() => question.answer({ action: "decline" })}>Decline</button>
      <button type="button" onClick={() => question.answer({ action: "cancel" })}>Cancel question</button>
    </div>
  </form>;
}
