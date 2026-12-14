import { execFile } from "child_process";
import { promises as fs } from "fs";
import * as path from "path";
import { parseYaml } from "obsidian";
import { environmentExports } from "../util/environment";

export interface CopilotSessionActivity {
  id: string;
  name: string;
  cwd: string | null;
  modifiedAt: string | null;
  activity: string | null;
  status: string | null;
  error: string | null;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid local session data");
  return value as Record<string, unknown>;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function missing(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && error.code === "ENOENT";
}

function sessionHome(environmentVariables: string, signal: AbortSignal): Promise<string> {
  const exports = environmentExports(environmentVariables);
  const shell = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
  return new Promise((resolve, reject) => {
    execFile(shell, ["-l", "-c", `${exports}printf '\\nMPP_SESSION_HOME=%s\\n' "\${COPILOT_HOME:-$HOME/.copilot}"`], {
      signal, timeout: 10000, maxBuffer: 65536, encoding: "utf8",
    }, (error, stdout) => {
      if (error) { reject(new Error("Could not locate local Copilot sessions. Check your login shell and environment settings.")); return; }
      const home = stdout.match(/\nMPP_SESSION_HOME=([^\n]+)\n?$/)?.[1];
      if (!home || !path.isAbsolute(home)) { reject(new Error("COPILOT_HOME must resolve to an absolute directory.")); return; }
      resolve(home);
    });
  });
}

async function activity(file: string): Promise<Pick<CopilotSessionActivity, "activity" | "status" | "modifiedAt">> {
  const handle = await fs.open(file, "r");
  try {
    const size = (await handle.stat()).size;
    const offset = Math.max(0, size - 256 * 1024);
    const buffer = Buffer.alloc(size - offset);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    const lines = buffer.subarray(0, bytesRead).toString("utf8").split("\n");
    if (offset) lines.shift();
    let recent: string | null = null;
    let status: string | null = null;
    let modifiedAt: string | null = null;
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      let event: Record<string, unknown>;
      try { event = record(JSON.parse(lines[i])); }
      catch (error) {
        if (i === lines.length - 1) continue; // A session can be writing its final JSONL record.
        throw error;
      }
      modifiedAt = text(event.timestamp) ?? modifiedAt;
      const type = text(event.type);
      if (type === "assistant.turn_start") status = "Last recorded: turn started";
      if (type === "assistant.turn_end") status = "Last recorded: turn ended";
      if (type === "session.shutdown") status = "Last recorded: session shut down";
      if (type === "session.start") status = "Last recorded: session started";
      if (type === "user.message" || type === "assistant.message") {
        const data = record(event.data);
        const content = text(data.content);
        recent = `${type === "user.message" ? "User" : "Copilot"}: ${content ? content.slice(0, 240) : "Message recorded"}`;
      } else if (type === "tool.execution_start" || type === "tool.execution_complete") {
        recent = type === "tool.execution_start" ? "Tool started" : "Tool completed";
      }
    }
    return { activity: recent, status, modifiedAt };
  } finally {
    await handle.close();
  }
}

export async function listCopilotSessions(environmentVariables: string, signal: AbortSignal): Promise<CopilotSessionActivity[]> {
  const directory = path.join(await sessionHome(environmentVariables, signal), "session-state");
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); }
  catch (error) { if (missing(error)) return []; throw new Error("Could not read the local Copilot session directory. Check its permissions."); }
  const directories = entries.filter(entry => entry.isDirectory());
  const sessions: CopilotSessionActivity[] = [];
  for (let start = 0; start < directories.length; start += 8) {
    signal.throwIfAborted();
    sessions.push(...await Promise.all(directories.slice(start, start + 8).map(async entry => {
      const session: CopilotSessionActivity = {
        id: entry.name, name: entry.name, cwd: null, modifiedAt: null, activity: null, status: null, error: null,
      };
      try {
        const metadata = record(parseYaml(await fs.readFile(path.join(directory, entry.name, "workspace.yaml"), "utf8")));
        session.name = text(metadata.name) ?? entry.name;
        session.cwd = text(metadata.cwd);
        session.modifiedAt = text(metadata.updated_at);
      } catch (error) {
        if (!missing(error)) session.error = "Could not read session metadata.";
      }
      try {
        const events = await activity(path.join(directory, entry.name, "events.jsonl"));
        session.activity = events.activity;
        session.status = events.status;
        if (events.modifiedAt && (!session.modifiedAt || events.modifiedAt > session.modifiedAt)) {
          session.modifiedAt = events.modifiedAt;
        }
      } catch (error) {
        if (!missing(error)) session.error = [session.error, "Could not read session activity."].filter(Boolean).join(" ");
      }
      return session;
    })));
  }
  signal.throwIfAborted();
  return sessions.sort((a, b) => (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? "") || a.id.localeCompare(b.id));
}
