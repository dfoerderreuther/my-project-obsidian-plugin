import assert from "node:assert/strict";
import { test } from "node:test";
import { Buffer } from "node:buffer";
import { load } from "./helpers.mjs";

async function service({ count = 2, directoryError, metadataError, activityError, events, partial = "" } = {}) {
  const calls = [];
  const closed = [];
  const { listCopilotSessions } = await load("src/services/copilotSessions.ts", {
    obsidian: { parseYaml: JSON.parse },
    child_process: { execFile(shell, args, options, callback) {
      calls.push({ shell, args, options });
      queueMicrotask(() => callback(null, "\nMPP_SESSION_HOME=/local/copilot\n"));
    } },
    fs: { promises: {
      async readdir(directory) {
        assert.equal(directory, "/local/copilot/session-state");
        if (directoryError) throw directoryError;
        return Array.from({ length: count }, (_, i) => ({ name: `session-${i}`, isDirectory: () => true }));
      },
      async readFile(file) {
        if (metadataError) throw metadataError;
        const id = Number(file.match(/session-(\d+)/)[1]);
        return JSON.stringify({ name: `Session ${id}`, cwd: `/project ${id}`, updated_at: "2026-12-14T10:00:00Z" });
      },
      async open(file, mode) {
        assert.equal(mode, "r");
        if (activityError) throw activityError;
        const data = Buffer.from((events ?? [
          { type: "user.message", data: { content: "Recent prompt" }, timestamp: "2026-12-14T11:00:00Z" },
          { type: "assistant.turn_end", timestamp: "2026-12-14T11:01:00Z" },
        ]).map(event => JSON.stringify(event) + "\n").join("") + partial);
        return {
          async stat() { return { size: data.length }; },
          async read(buffer, offset, length, position) { return { bytesRead: data.copy(buffer, offset, position, position + length) }; },
          async close() { closed.push(file); },
        };
      },
    } },
  }, { Buffer });
  return { list: () => listCopilotSessions('COPILOT_HOME="$HOME/custom"', new AbortController().signal), calls, closed };
}

test("lists every local session across more than 100 project folders without CLI control", async () => {
  const { list, calls, closed } = await service({ count: 105 });
  const sessions = await list();
  assert.equal(sessions.length, 105);
  assert.equal(new Set(sessions.map(session => session.cwd)).size, 105);
  assert.equal(sessions[0].name, "Session 0");
  assert.equal(sessions[0].activity, "User: Recent prompt");
  assert.equal(sessions[0].status, "Last recorded: turn ended");
  assert.equal(sessions[0].modifiedAt, "2026-12-14T11:01:00Z");
  assert.equal(closed.length, 105);
  assert.equal(calls.length, 1);
  assert.match(calls[0].args[2], /export COPILOT_HOME=/);
  assert.doesNotMatch(calls[0].args[2], /copilot (sessions|--acp)|session\/load/);
});

test("missing metadata/activity stays honestly unavailable", async () => {
  const missing = Object.assign(new Error("missing"), { code: "ENOENT" });
  const { list } = await service({ metadataError: missing, activityError: missing });
  const rows = await list();
  assert.equal(rows[0].name, "session-0");
  for (const key of ["cwd", "activity", "status", "modifiedAt"]) assert.equal(rows[0][key], null);
});

test("empty store and absent store are empty; retrieval failures are explicit", async () => {
  assert.equal((await (await service({ count: 0 })).list()).length, 0);
  assert.equal((await (await service({ directoryError: Object.assign(new Error(), { code: "ENOENT" }) })).list()).length, 0);
  await assert.rejects((await service({ directoryError: new Error("denied") })).list(), /permissions/);
  const rows = await (await service({ metadataError: new Error("denied"), activityError: new Error("denied") })).list();
  assert.match(rows[0].error, /metadata.*activity/);
});

test("refresh rereads metadata and tolerates an incomplete final event", async () => {
  const { list, calls } = await service({ partial: '{"type":' });
  assert.equal((await list())[0].activity, "User: Recent prompt");
  await list();
  assert.equal(calls.length, 2);
});

test("invalid complete activity data reports an error and closes its file", async () => {
  const { list, closed } = await service({ events: [], partial: "invalid\n" });
  assert.match((await list())[0].error, /activity/);
  assert.equal(closed.length, 2);
});
