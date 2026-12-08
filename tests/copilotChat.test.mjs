import assert from "node:assert/strict";
import { test } from "node:test";
import * as acp from "@agentclientprotocol/sdk";
import { fakeAcpProcess as fakeProcess, load } from "./helpers.mjs";

function agent() {
  return acp.agent({ name: "test-copilot" })
    .onRequest("initialize", ({ params }) => {
      assert.equal(params.protocolVersion, acp.PROTOCOL_VERSION);
      assert.equal(params.clientCapabilities._meta["github.com/copilot"].interactive, true);
      assert.equal(params.clientCapabilities.fs?.readTextFile ?? false, false);
      assert.equal(params.clientCapabilities.fs?.writeTextFile ?? false, false);
      assert.equal(params.clientCapabilities.terminal ?? false, false);
      return { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: { loadSession: true } };
    })
    .onRequest("session/new", ({ params }) => {
      assert.equal(params.cwd, "/projects/example");
      return { sessionId: "test-session" };
    });
}

const options = {
  cwd: "/projects/example", parameters: "--agent felix",
  environmentVariables: 'COPILOT_HOME="$HOME/.felix/copilot"',
};

function rendererTimers(t) {
  let sequence = 0;
  const timers = new Map();
  t.after(() => { for (const timer of timers.values()) clearTimeout(timer); });
  return {
    setTimeout(callback, milliseconds) {
      const id = ++sequence;
      timers.set(id, setTimeout(callback, milliseconds));
      return id;
    },
    clearTimeout(id) {
      clearTimeout(timers.get(id));
      timers.delete(id);
    },
  };
}

test("ACP chat streams multiple turns and forwards explicit permission choices", async (t) => {
  const updates = [];
  const prompts = [];
  const server = agent().onRequest("session/prompt", async ({ params, client }) => {
    prompts.push(params.prompt[0].text);
    await client.notify("session/update", {
      sessionId: params.sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } },
    });
    const permission = await client.request("session/request_permission", {
      sessionId: params.sessionId,
      toolCall: { toolCallId: "edit-1", title: "Edit note", rawInput: { path: "note.md" } },
      options: [{ optionId: "yes", name: "Allow once", kind: "allow_once" }],
    });
    assert.equal(permission.outcome.optionId, "yes");
    return { stopReason: "end_turn" };
  });
  const child = fakeProcess(server);
  let spawnCount = 0;
  const { CopilotChatSession } = await load("src/services/copilotChat.ts");
  const session = new CopilotChatSession(options, {
    onUpdate: (update) => updates.push(update),
    onPermission: async () => ({ outcome: { outcome: "selected", optionId: "yes" } }),
    onDisconnect: (error) => assert.fail(error.message),
  }, (shell, args, spawnOptions) => {
    spawnCount++;
    assert.equal(spawnOptions.cwd, options.cwd);
    assert.ok(args[2].includes("exec copilot --acp --agent felix"));
    assert.ok(args[2].includes('"${HOME}"'));
    assert.ok(!args[2].includes("--yolo"));
    return child;
  });
  t.after(() => session.dispose());
  assert.equal((await session.prompt("First")).stopReason, "end_turn");
  assert.equal((await session.prompt("Second")).stopReason, "end_turn");
  assert.deepEqual(prompts, ["First", "Second"]);
  assert.equal(updates.length, 2);
  assert.equal(updates[0].content.text, "Hello");
  assert.equal(spawnCount, 1);
  assert.equal(session.sessionId, "test-session");
  session.dispose();
  assert.equal(child.killed, true);
});

test("cancelling a turn cancels pending permissions and preserves the session", async (t) => {
  let permissionStarted;
  const waiting = new Promise((resolve) => { permissionStarted = resolve; });
  const server = agent().onRequest("session/prompt", async ({ params, client }) => {
    const response = await client.request("session/request_permission", {
      sessionId: params.sessionId, toolCall: { toolCallId: "tool-1", title: "Run command" },
      options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }],
    });
    assert.equal(response.outcome.outcome, "cancelled");
    return { stopReason: "cancelled" };
  }).onNotification("session/cancel", () => {});
  const child = fakeProcess(server);
  const { CopilotChatSession } = await load("src/services/copilotChat.ts");
  const session = new CopilotChatSession(options, {
    onUpdate() {}, onDisconnect(error) { assert.fail(error.message); },
    onPermission: (_, signal) => new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve({ outcome: { outcome: "cancelled" } }), { once: true });
      permissionStarted();
    }),
  }, () => child);
  t.after(() => session.dispose());
  const prompt = session.prompt("Change a file");
  await waiting;
  await session.cancel();
  assert.equal((await prompt).stopReason, "cancelled");
  assert.equal(session.connected, true);
  assert.equal(child.killed, false);
});

test("saved ACP sessions replay history and ignore other sessions", async (t) => {
  const updates = [];
  const server = agent().onRequest("session/load", async ({ params, client }) => {
    assert.equal(params.sessionId, "saved-session");
    for (const sessionId of ["saved-session", "unrelated"]) {
      await client.notify("session/update", {
        sessionId, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Earlier prompt" } },
      });
    }
    return {};
  });
  const child = fakeProcess(server);
  const { CopilotChatSession } = await load("src/services/copilotChat.ts");
  const session = new CopilotChatSession({ ...options, sessionId: "saved-session" }, {
    onUpdate: (update) => updates.push(update), onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
    onDisconnect(error) { assert.fail(error.message); },
  }, () => child);
  t.after(() => session.dispose());
  await session.start();
  assert.equal(session.sessionId, "saved-session");
  assert.equal(updates.filter((update) => update.content?.text === "Earlier prompt").length, 1);
});

test("process failure rejects pending requests and releases the ACP process", async (t) => {
  let initializeStarted;
  const waiting = new Promise((resolve) => { initializeStarted = resolve; });
  const child = fakeProcess(acp.agent().onRequest("initialize", () => {
    initializeStarted();
    return new Promise(() => {});
  }));
  const errors = [];
  const { CopilotChatSession } = await load("src/services/copilotChat.ts");
  const session = new CopilotChatSession(options, {
    onUpdate() {}, onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
    onDisconnect: (error) => errors.push(error),
  }, () => child);
  t.after(() => session.dispose());
  const starting = session.start();
  const rejected = assert.rejects(starting);
  await waiting;
  child.emit("error", new Error("Missing CLI"));
  await rejected;
  assert.equal(session.connected, false);
  assert.equal(child.killed, true);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /Missing CLI/);
});

test("ACP exposes model configuration and changes models in the existing session", async (t) => {
  let currentValue = "first";
  const requests = [];
  const models = () => [{
    id: "session-model", name: "Model", category: "model", type: "select", currentValue,
    options: [{ group: "available", name: "Available", options: [
      { value: "first", name: "First model" }, { value: "second", name: "Second model" },
    ] }],
  }];
  const server = acp.agent()
    .onRequest("initialize", () => ({ protocolVersion: acp.PROTOCOL_VERSION }))
    .onRequest("session/new", () => ({ sessionId: "model-session", configOptions: models() }))
    .onRequest("session/set_config_option", ({ params }) => {
      requests.push(params);
      assert.equal(params.sessionId, "model-session");
      assert.equal(params.configId, "session-model");
      currentValue = params.value;
      return { configOptions: models() };
    });
  const child = fakeProcess(server);
  const updates = [];
  const { CopilotChatSession } = await load("src/services/copilotChat.ts");
  const session = new CopilotChatSession(options, {
    onUpdate: (update) => updates.push(update), onDisconnect(error) { assert.fail(error.message); },
    onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
  }, () => child);
  t.after(() => session.dispose());
  await session.start();
  assert.equal(updates.at(-1).configOptions[0].currentValue, "first");
  await session.setModel("second");
  assert.equal(updates.at(-1).configOptions[0].currentValue, "second");
  assert.equal(session.sessionId, "model-session");
  await assert.rejects(session.setModel("unknown"), /not available/);
  assert.equal(requests.length, 1);
});

test("ACP cleanup works when renderer globals return numeric timer IDs", async (t) => {
  const child = fakeProcess(agent());
  const { CopilotChatSession } = await load("src/services/copilotChat.ts", {}, rendererTimers(t));
  const session = new CopilotChatSession(options, {
    onUpdate() {}, onDisconnect(error) { assert.fail(error.message); },
    onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
  }, () => child);
  t.after(() => session.dispose());
  await session.start();
  session.dispose();
  assert.equal(child.killed, true);
  assert.equal(session.connected, false);
});

test("renderer cleanup preserves the original ACP startup error", async (t) => {
  const child = fakeProcess(acp.agent().onRequest("initialize", () => ({
    protocolVersion: acp.PROTOCOL_VERSION + 1,
  })));
  const { CopilotChatSession } = await load("src/services/copilotChat.ts", {}, rendererTimers(t));
  const session = new CopilotChatSession(options, {
    onUpdate() {}, onDisconnect(error) { assert.fail(error.message); },
    onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
  }, () => child);
  t.after(() => session.dispose());
  await assert.rejects(session.start(), /Unsupported Copilot ACP version/);
  assert.equal(child.killed, true);
  assert.equal(session.connected, false);
});

test("missing saved sessions recover and accept the new session's discovery updates", async (t) => {
  for (const legacy of [false, true]) {
    let reset = 0;
    let created = 0;
    const updates = [];
    const server = acp.agent()
      .onRequest("initialize", () => ({ protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: { loadSession: true } }))
      .onRequest("session/load", ({ params }) => {
        throw legacy
          ? acp.RequestError.resourceNotFound(`Session ${params.sessionId} not found`)
          : acp.RequestError.sessionNotFound(params.sessionId);
      })
      .onRequest("session/new", async ({ client }) => {
        created++;
        await client.notify("session/update", { sessionId: "fresh-session", update: {
          sessionUpdate: "available_commands_update", availableCommands: [{ name: "mcp", description: "MCP servers" }],
        } });
        return { sessionId: "fresh-session" };
      });
    const child = fakeProcess(server);
    const { CopilotChatSession } = await load("src/services/copilotChat.ts");
    const session = new CopilotChatSession({ ...options, sessionId: "missing-session" }, {
      onUpdate: (update) => updates.push(update), onSessionUnavailable() { reset++; },
      onDisconnect(error) { assert.fail(error.message); },
      onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
    }, () => child);
    t.after(() => session.dispose());
    await session.start();
    assert.equal(session.connected, true);
    assert.equal(session.sessionId, "fresh-session");
    assert.equal(reset, 1);
    assert.equal(created, 1);
    assert.equal(updates.at(-1).availableCommands[0].name, "mcp");
    session.dispose();
  }
});

test("other restoration failures do not discard the saved conversation", async (t) => {
  let created = 0;
  let reset = 0;
  const server = acp.agent()
    .onRequest("initialize", () => ({ protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: { loadSession: true } }))
    .onRequest("session/load", () => { throw acp.RequestError.resourceNotFound("missing-config-file"); })
    .onRequest("session/new", () => { created++; return { sessionId: "unexpected" }; });
  const child = fakeProcess(server);
  const { CopilotChatSession } = await load("src/services/copilotChat.ts");
  const session = new CopilotChatSession({ ...options, sessionId: "saved-session" }, {
    onUpdate() {}, onSessionUnavailable() { reset++; }, onDisconnect(error) { assert.fail(error.message); },
    onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
  }, () => child);
  t.after(() => session.dispose());
  await assert.rejects(session.start(), /missing-config-file/);
  assert.equal(created, 0);
  assert.equal(reset, 0);
  assert.equal(child.killed, true);
});
