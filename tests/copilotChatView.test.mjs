import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import * as acp from "@agentclientprotocol/sdk";
import { fakeAcpProcess, load } from "./helpers.mjs";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost" });
for (const name of ["window", "document", "HTMLElement", "HTMLTextAreaElement", "Element", "Node", "MutationObserver", "getComputedStyle"]) {
  globalThis[name] = name === "getComputedStyle" ? dom.window.getComputedStyle.bind(dom.window) : dom.window[name];
}
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0);
globalThis.cancelAnimationFrame = clearTimeout;
dom.window.HTMLElement.prototype.scrollTo = function() {};
dom.window.HTMLElement.prototype.scrollIntoView = function() {};
dom.window.HTMLElement.prototype.empty = function() { this.replaceChildren(); };

class Component { load() {} unload() {} }
class TFile {}
const project = {
  file: { path: "example/_PROJECT.md" }, absDir: "/projects/example", vaultRelDir: "example",
  frontmatter: { title: "Example" },
  writes: ["/deliverables/primary", "/deliverables/secondary"], reads: ["/references/first", "/references/second"],
};
const settings = { copilotChatEnabled: true, copilotChatParameters: "--agent felix", environmentVariables: "" };

async function createView(server, overrides = {}, sessionId, catalog, hasHistory = false, context = {}) {
  const child = fakeAcpProcess(server);
  const children = [child];
  const catalogCalls = [];
  let spawned = false;
  const { CopilotChatView } = await load("src/ui/CopilotChatView.ts", {
    obsidian: {
      parseYaml: JSON.parse,
      setIcon(element, name) {
        element.dataset.icon = name;
        element.innerHTML = '<svg aria-hidden="true"></svg>';
      },
      Component,
      TFile,
      ItemView: class {
        constructor(leaf) {
          this.app = leaf.app;
          this.contentEl = document.body.appendChild(document.createElement("div"));
          this.contentEl.className = "view-content";
        }
        async setState() {}
      },
      MarkdownRenderer: { async render(app, text, el) { el.textContent = text; } },
    },
    fs: { promises: {
      readdir: context.readdir ?? (async () => []),
      readFile: context.readFile,
      open: context.openFile,
    } },
    child_process: {
      spawn: () => {
        if (!spawned) { spawned = true; return child; }
        const next = fakeAcpProcess(server);
        children.push(next);
        return next;
      },
      execFile: (shell, args, options, callback) => {
        if (args[2].includes("MPP_SESSION_HOME")) {
          if (context.sessionHome) return context.sessionHome(callback);
          queueMicrotask(() => callback(null, "\nMPP_SESSION_HOME=/local/copilot\n"));
          return;
        }
        catalogCalls.push({ shell, args, options });
        if (catalog) return catalog(shell, args, options, callback);
        queueMicrotask(() => callback(null, JSON.stringify({ mcpServers: {} })));
      },
    },
  }, {
    window: dom.window, document: dom.window.document,
    ...(context.timers ? {
      setTimeout: (callback, delay) => {
        if (delay !== 10000) return setTimeout(callback, delay);
        context.timers.push(callback);
        return callback;
      },
      clearTimeout: timer => {
        if (typeof timer === "function") context.timers.splice(context.timers.indexOf(timer), 1);
        else clearTimeout(timer);
      },
    } : {}),
  });
  const config = { ...settings, ...overrides };
  const selectedProject = context.project ?? project;
  const file = Object.assign(new TFile(), selectedProject.file, { parent: { path: selectedProject.vaultRelDir } });
  const savedStates = [];
  const view = new CopilotChatView({ app: {
    workspace: { requestSaveLayout() { savedStates.push(view.getState()); } },
    vault: { adapter: { basePath: "/projects" }, getAbstractFileByPath: (path) => path === file.path ? file : null },
    metadataCache: { getFileCache: () => ({ frontmatter: {
      ...selectedProject.frontmatter, read_paths: selectedProject.reads, write_paths: selectedProject.writes,
    } }) },
  } }, config);
  await act(async () => {
    await view.onOpen();
    if (context.state) await view.setState(context.state, {});
    else view.showProject(selectedProject, sessionId, hasHistory);
  });
  return { view, child, children, config, catalogCalls, savedStates };
}

function cleanupView(t, { view, children }) {
  t.after(() => act(async () => {
    await view.onClose();
    view.contentEl.remove();
    for (const child of children) if (!child.killed) child.kill();
  }));
}

function fileEntry(name, directory = false) {
  return { name, isFile: () => !directory, isDirectory: () => directory };
}

function agent() {
  return acp.agent()
    .onRequest("initialize", () => ({ protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: { loadSession: true } }))
    .onRequest("session/new", () => ({ sessionId: "chat-session" }));
}

function waitFor(conversation, predicate) {
  if (predicate(conversation.getSnapshot())) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { unsubscribe(); reject(new Error("Chat state did not settle")); }, 3000);
    const unsubscribe = conversation.subscribe(() => {
      if (predicate(conversation.getSnapshot())) { clearTimeout(timer); unsubscribe(); resolve(); }
    });
  });
}

function button(view, text) {
  return [...view.contentEl.querySelectorAll("button")].find((item) => item.textContent === text);
}

async function type(view, text) {
  const input = view.contentEl.querySelector("textarea");
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, text);
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  return input;
}

async function key(input, value) {
  await act(async () => {
    input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));
  });
}

test("Sessions tab lists other projects without controlling sessions and preserves the chat draft", async (t) => {
  let metadataReads = 0;
  const result = await createView(agent(), {}, undefined, undefined, false, {
    readdir: async () => [fileEntry("other-session", true)],
    readFile: async () => JSON.stringify({ name: `Other session ${++metadataReads}`, cwd: "/other project" }),
    openFile: async () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); },
  });
  cleanupView(t, result);
  const { view, child } = result;
  await type(view, "Keep my draft");
  await act(async () => button(view, "Sessions").click());
  assert.match(view.contentEl.textContent, /Other session 1/);
  const cells = view.contentEl.querySelectorAll("tbody td");
  assert.equal(cells[1].textContent, "/other project");
  assert.equal(cells[2].textContent, "Unavailable");
  assert.equal(cells[0].textContent, "Unavailable");
  assert.equal(child.stdin.readableLength, 0);
  assert.equal(view.contentEl.querySelector('[aria-label="Chat"]').hidden, true);
  await act(async () => button(view, "Refresh sessions").click());
  assert.match(view.contentEl.textContent, /Other session 2/);
  assert.equal(view.contentEl.querySelectorAll(".mpp-sessions button").length, 1);
  await act(async () => button(view, "Chat").click());
  assert.equal(view.contentEl.querySelector("textarea").value, "Keep my draft");
  assert.equal(button(view, "New chat"), undefined);
});

test("Chat and Sessions tabs sit beside the project title inside the header divider", async (t) => {
  const result = await createView(agent());
  cleanupView(t, result);
  const header = result.view.contentEl.querySelector(".mpp-chat-header");
  const tabs = header.querySelector('[role="tablist"]');
  assert.ok(tabs);
  assert.equal(tabs.previousElementSibling.querySelector(".mpp-chat-project").textContent, "Example");
  assert.equal(tabs.nextElementSibling, null);
  assert.equal(result.view.contentEl.querySelectorAll('[role="tablist"]').length, 1);
  const chat = tabs.querySelector('[role="tab"][aria-selected="true"]');
  assert.equal(chat.textContent, "Chat");
  await act(async () => button(result.view, "Sessions").click());
  assert.equal(button(result.view, "New chat"), undefined);
  assert.equal(header.children.length, 2);
  assert.equal(tabs.querySelector('[aria-selected="true"]').textContent, "Sessions");
  await act(async () => chat.click());
  assert.equal(chat.getAttribute("aria-selected"), "true");
  assert.equal(button(result.view, "New chat"), undefined);
});

test("Sessions table exposes full previews and accessible historical status icons without actions", async (t) => {
  const result = await createView(agent());
  cleanupView(t, result);
  const statuses = [
    "Last recorded: turn started", "Last recorded: turn ended",
    "Last recorded: session started", "Last recorded: session shut down",
    null, "Unexpected recorded event",
  ];
  const longName = "Session name ".repeat(40);
  const longPath = "/project with spaces/".repeat(20);
  const longActivity = "Copilot: Long activity preview ".repeat(20);
  let fail = false;
  result.view.conversation.listSessions = async () => {
    if (fail) throw new Error("Session retrieval failed");
    return statuses.map((status, i) => ({
      id: `session-${i}`, name: i === 0 ? longName : `Session ${i}`,
      cwd: longPath, modifiedAt: "2026-12-14T13:00:00Z", activity: longActivity,
      status, error: i === 1 ? "Could not read session metadata." : null,
    }));
  };
  await act(async () => button(result.view, "Sessions").click());
  const table = result.view.contentEl.querySelector("table");
  assert.deepEqual([...table.querySelectorAll("thead th")].map(cell => cell.textContent),
    ["Session", "Status", "Project folder", "Recent activity", "Updated"]);
  assert.equal(table.querySelectorAll('thead th[scope="col"]').length, 5);
  assert.equal(table.querySelectorAll('tbody th[scope="row"]').length, 6);
  assert.equal(table.querySelector("tbody th .mpp-session-preview").title, longName);
  assert.equal(table.querySelector(".mpp-session-path .mpp-session-preview").title, longPath);
  assert.equal(table.querySelector("tbody td:nth-child(4) .mpp-session-preview").title, longActivity);
  const icons = [...table.querySelectorAll(".mpp-session-status-icon")];
  assert.deepEqual(icons.map(icon => icon.classList.contains("mpp-session-turn-started")), [true, false, false, false, false, false]);
  assert.deepEqual(icons.map(icon => icon.dataset.icon), ["clock", "circle-check", "log-in", "log-out", "circle-help", "circle-help"]);
  for (const icon of icons) assert.equal(icon.getAttribute("aria-hidden"), "true");
  const labels = [...table.querySelectorAll(".mpp-session-status")];
  for (const label of labels) assert.equal(label.getAttribute("role"), "img");
  assert.equal(labels[0].getAttribute("aria-label"), "Last recorded: turn started");
  assert.equal(labels[0].textContent, "Turn started");
  assert.equal(labels[4].textContent, "Unavailable");
  assert.equal(labels[5].textContent, "Unrecognized");
  assert.equal(labels[5].getAttribute("aria-label"), "Unrecognized recorded status: Unexpected recorded event");
  assert.match(result.view.contentEl.textContent, /not live process state/);
  assert.match(table.textContent, /Could not read session metadata/);
  assert.equal(table.querySelectorAll("button, a").length, 0);
  const scroll = table.parentElement;
  assert.equal(scroll.tabIndex, 0);
  assert.equal(scroll.getAttribute("role"), "region");
  statuses[0] = "Last recorded: turn ended";
  await act(async () => button(result.view, "Refresh sessions").click());
  assert.equal(table.querySelectorAll(".mpp-session-turn-started").length, 0);
  assert.equal(table.querySelector(".mpp-session-status").textContent, "Turn ended");
  assert.equal(table.querySelector(".mpp-session-status").getAttribute("aria-label"), "Last recorded: turn ended");
  fail = true;
  await act(async () => button(result.view, "Refresh sessions").click());
  assert.match(result.view.contentEl.textContent, /Could not retrieve local sessions.*Showing the last retrieved snapshot/);
  assert.equal(table.querySelectorAll("tbody tr").length, 6);
  await act(async () => button(result.view, "Chat").click());
  assert.equal(result.view.contentEl.querySelector('[aria-label="Chat"]').hidden, false);
});

test("Sessions empty and error states leave chat usable", async (t) => {
  let fail = false;
  const result = await createView(agent(), {}, undefined, undefined, false, {
    sessionHome: callback => queueMicrotask(() => callback(fail ? new Error("denied") : null, "\nMPP_SESSION_HOME=/local/copilot\n")),
  });
  cleanupView(t, result);
  await act(async () => button(result.view, "Sessions").click());
  assert.match(result.view.contentEl.textContent, /No local Copilot sessions found/);
  fail = true;
  await act(async () => button(result.view, "Refresh sessions").click());
  assert.match(result.view.contentEl.textContent, /Could not locate local Copilot sessions/);
  await act(async () => button(result.view, "Chat").click());
  await type(result.view, "Chat still works");
  assert.equal(result.view.contentEl.querySelector("textarea").value, "Chat still works");
});

test("Sessions refreshes while visible and cleans up when returning to chat", async (t) => {
  const timers = [];
  let reads = 0;
  const result = await createView(agent(), {}, undefined, undefined, false, {
    timers,
    readdir: async () => [fileEntry("session", true)],
    readFile: async () => JSON.stringify({ name: `Snapshot ${++reads}` }),
    openFile: async () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); },
  });
  cleanupView(t, result);
  await act(async () => button(result.view, "Sessions").click());
  assert.match(result.view.contentEl.textContent, /Snapshot 1/);
  await act(async () => timers.shift()());
  assert.match(result.view.contentEl.textContent, /Snapshot 2/);
  await act(async () => button(result.view, "Chat").click());
  assert.equal(timers.length, 0);
});

test("assistant-ui sends composer messages, shows tool approvals, and avoids duplicate echoed prompts", async (t) => {
  const prompts = [];
  const server = agent().onRequest("session/prompt", async ({ params, client }) => {
    prompts.push(params.prompt[0].text);
    await client.notify("session/update", {
      sessionId: params.sessionId,
      update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: params.prompt[0].text } },
    });
    await client.notify("session/update", {
      sessionId: params.sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working on the note." } },
    });
    const permission = await client.request("session/request_permission", {
      sessionId: params.sessionId, toolCall: { toolCallId: "edit", title: "Edit note", rawInput: { path: "note.md" } },
      options: [
        { optionId: "allow", name: "Allow once", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    });
    assert.equal(permission.outcome.optionId, "reject");
    return { stopReason: "end_turn" };
  });
  const { view, savedStates } = await createView(server);
  t.after(() => act(async () => { await view.onClose(); view.contentEl.remove(); }));
  assert.ok(view.contentEl.classList.contains("view-content"));
  const input = view.contentEl.querySelector("textarea");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, "Update the note");
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  await act(async () => {
    button(view, "Send").click();
    await waitFor(view.conversation, (state) => state.permissions.length === 1);
  });
  assert.equal(view.conversation.getSnapshot().running, true);
  assert.equal(view.contentEl.querySelector(".mpp-chat-markdown").textContent, "Working on the note.");
  const choices = [...view.contentEl.querySelectorAll(".mpp-chat-permission button")];
  assert.deepEqual(choices.map((item) => item.textContent), ["Allow once", "Reject", "Cancel"]);
  await act(async () => {
    button(view, "Reject").click();
    await waitFor(view.conversation, (state) => !state.running);
  });
  assert.deepEqual(prompts, ["Update the note"]);
  assert.equal(view.contentEl.querySelectorAll(".mpp-chat-user").length, 1);
  assert.equal(view.contentEl.querySelector(".mpp-chat-markdown").textContent, "Working on the note.");
  assert.equal(view.getState().sessionId, "chat-session");
  assert.equal(view.getState().hasHistory, true);
  assert.ok(savedStates.some((state) => state.hasHistory));
  assert.ok(button(view, "Copy"));
});

test("assistant-ui Stop cancels approval prompts and closing chat disposes its process", async (t) => {
  const server = agent().onNotification("session/cancel", () => {}).onRequest("session/prompt", async ({ params, client }) => {
    const permission = await client.request("session/request_permission", {
      sessionId: params.sessionId, toolCall: { toolCallId: "execute", title: "Run command" }, options: [],
    });
    assert.equal(permission.outcome.outcome, "cancelled");
    return { stopReason: "cancelled" };
  });
  const { view, child } = await createView(server);
  t.after(() => act(async () => { await view.onClose(); view.contentEl.remove(); }));
  let sending;
  await act(async () => {
    sending = view.conversation.send("Do something");
    await waitFor(view.conversation, (state) => state.permissions.length === 1);
  });
  await act(async () => { button(view, "Stop").click(); await sending; });
  assert.equal(view.contentEl.querySelector(".mpp-chat-status").textContent, "Stopped");
  assert.equal(view.contentEl.querySelector(".mpp-chat-permission"), null);
  assert.equal(child.killed, false);
  await act(async () => { await view.onClose(); });
  assert.equal(child.killed, true);
  assert.equal(view.contentEl.children.length, 0);
});

test("disabling native chat disables assistant-ui without changing the CLI setting", async (t) => {
  const { view, child, config } = await createView(agent(), { copilotChatEnabled: false, copilotEnabled: true });
  t.after(() => act(async () => { await view.onClose(); view.contentEl.remove(); child.kill(); }));
  assert.equal(view.contentEl.querySelector("textarea").disabled, true);
  assert.equal(button(view, "Send").disabled, true);
  await act(async () => { await view.conversation.send("Do not send"); });
  assert.equal(view.conversation.getSnapshot().messages.length, 0);
  assert.equal(config.copilotEnabled, true);
  await act(async () => { config.copilotChatEnabled = true; view.refreshSettings(); });
  assert.equal(view.contentEl.querySelector("textarea").disabled, false);
});

test("assistant-ui restores ACP history and preserves internal conversation reset", async (t) => {
  const server = agent().onRequest("session/load", async ({ params, client }) => {
    assert.equal(params.sessionId, "saved-session");
    for (const [sessionUpdate, text] of [
      ["user_message_chunk", "Earlier "], ["user_message_chunk", "prompt"],
      ["agent_message_chunk", "Earlier reply"],
    ]) {
      await client.notify("session/update", {
        sessionId: params.sessionId, update: { sessionUpdate, content: { type: "text", text } },
      });
    }
    return {};
  }).onRequest("session/prompt", async ({ params, client }) => {
    await client.notify("session/update", {
      sessionId: params.sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Next reply" } },
    });
    return { stopReason: "end_turn" };
  });
  const { view, child } = await createView(server, {}, "saved-session");
  t.after(() => act(async () => { await view.onClose(); view.contentEl.remove(); }));
  await act(async () => { await view.conversation.send("Next prompt"); });
  assert.deepEqual(Array.from(view.conversation.getSnapshot().messages, (message) => message.content[0].text),
    ["Earlier prompt", "Earlier reply", "Next prompt", "Next reply"]);
  assert.equal(view.contentEl.querySelectorAll(".mpp-chat-user").length, 2);
  await act(async () => { view.conversation.reset(); });
  assert.equal(view.conversation.getSnapshot().messages.length, 0);
  assert.equal(view.getState().sessionId, undefined);
  assert.equal(view.getState().hasHistory, false);
  assert.equal(child.killed, true);
});

test("Stop during connection startup prevents the prompt without displaying a connection error", async (t) => {
  let release;
  let initialized;
  let prompts = 0;
  const starting = new Promise((resolve) => { initialized = resolve; });
  const server = acp.agent().onRequest("initialize", async () => {
    initialized();
    await new Promise((resolve) => { release = resolve; });
    return { protocolVersion: acp.PROTOCOL_VERSION };
  }).onRequest("session/new", () => ({ sessionId: "chat-session" }))
    .onRequest("session/prompt", () => { prompts++; return { stopReason: "end_turn" }; });
  const { view, child } = await createView(server);
  t.after(() => act(async () => { release?.(); await view.onClose(); view.contentEl.remove(); }));
  let sending;
  await act(async () => {
    sending = view.conversation.send("Do not send");
    await starting;
  });
  await act(async () => {
    button(view, "Stop").click();
    release();
    await sending;
  });
  assert.equal(view.conversation.getSnapshot().running, false);
  assert.equal(view.contentEl.querySelector(".mpp-chat-status").textContent, "Stopped");
  assert.equal(view.contentEl.querySelector(".mpp-chat-error"), null);
  assert.equal(prompts, 0);
  assert.equal(child.killed, true);
});

test("switching projects cancels pending permissions and ignores the previous turn", async (t) => {
  const server = agent().onRequest("session/prompt", async ({ params, client }) => {
    const permission = await client.request("session/request_permission", {
      sessionId: params.sessionId, toolCall: { toolCallId: "edit", title: "Edit note" }, options: [],
    });
    assert.equal(permission.outcome.outcome, "cancelled");
    return { stopReason: "cancelled" };
  });
  const { view, child } = await createView(server);
  t.after(() => act(async () => { await view.onClose(); view.contentEl.remove(); }));
  let sending;
  await act(async () => {
    sending = view.conversation.send("Edit this project");
    await waitFor(view.conversation, (state) => state.permissions.length === 1);
  });
  await act(async () => {
    view.showProject({ ...project, file: { path: "other/_PROJECT.md" }, absDir: "/projects/other" });
    await sending;
    await waitFor(view.conversation, (state) => state.connected && !state.connecting);
  });
  const state = view.conversation.getSnapshot();
  assert.equal(state.project.file.path, "other/_PROJECT.md");
  assert.equal(state.messages.length, 0);
  assert.equal(state.permissions.length, 0);
  assert.equal(state.running, false);
  assert.equal(state.error, null);
  assert.equal(state.status, "Ready");
  assert.equal(view.getState().sessionId, "chat-session");
  assert.equal(child.killed, true);
});

test("slash completion loads live skills, accepts keyboard choices, and does not submit on completion", async (t) => {
  const prompts = [];
  const server = acp.agent()
    .onRequest("initialize", () => ({ protocolVersion: acp.PROTOCOL_VERSION }))
    .onRequest("session/new", async ({ client }) => {
      await client.notify("session/update", { sessionId: "chat-session", update: {
        sessionUpdate: "available_commands_update", availableCommands: [
          { name: "mcp", description: "Manage MCP servers" },
          { name: "plugin:deploy", description: "Deploy the project", input: { hint: "target" } },
          { name: "plan", description: "Plan work" },
        ],
      } });
      return { sessionId: "chat-session" };
    })
    .onRequest("session/prompt", ({ params }) => { prompts.push(params.prompt[0].text); return { stopReason: "end_turn" }; });
  const { view, catalogCalls } = await createView(server, {}, undefined, (shell, args, options, callback) => {
    queueMicrotask(() => callback(null, JSON.stringify({ mcpServers: {
      alpha: { source: "user", enabled: true },
      beta: { source: "plugin", enabled: false },
    } })));
  });
  t.after(() => act(async () => { await view.onClose(); view.contentEl.remove(); }));
  const input = await type(view, "/");
  await act(async () => { await waitFor(view.conversation, (state) => state.connected); });
  assert.equal(view.contentEl.querySelectorAll('[role="option"]').length, 3);
  assert.equal(view.conversation.getSnapshot().messages.length, 0);
  await key(input, "Enter");
  assert.equal(input.value, "/mcp ");
  await act(async () => { await waitFor(view.conversation, (state) => state.mcpLoaded); });
  assert.equal(catalogCalls.length, 1);
  assert.ok(view.contentEl.querySelector('[aria-label="MCP servers"]').textContent.includes("beta"));
  assert.ok(view.contentEl.querySelector('[aria-label="MCP servers"]').textContent.includes("Disabled"));
  await key(input, "ArrowDown");
  await key(input, "Tab");
  assert.equal(input.value, "/mcp show alpha ");
  assert.equal(prompts.length, 0);
  await type(view, "/deploy");
  assert.equal(view.contentEl.querySelector('[role="option"] strong').textContent, "/plugin:deploy");
  await key(input, "Escape");
  assert.equal(view.contentEl.querySelector('[role="listbox"]'), null);
  await type(view, "/deplo");
  await key(input, "Tab");
  assert.equal(input.value, "/plugin:deploy ");
  assert.equal(prompts.length, 0);
  await type(view, "/plugin:deploy staging");
  await act(async () => {
    button(view, "Send").click();
    await waitFor(view.conversation, (state) => !state.running);
  });
  assert.deepEqual(prompts, ["/plugin:deploy staging"]);
});

test("model selection applies confirmed session values, preserves the draft, and reports rejection", async (t) => {
  let currentValue = "first";
  let release;
  let started;
  let reject = false;
  const changing = new Promise((resolve) => { started = resolve; });
  const prompts = [];
  const configOptions = () => [{
    id: "model", name: "Model", category: "model", type: "select", currentValue,
    options: [{ value: "first", name: "First model" }, { value: "second", name: "Second model" }],
  }];
  const server = acp.agent()
    .onRequest("initialize", () => ({ protocolVersion: acp.PROTOCOL_VERSION }))
    .onRequest("session/new", () => ({ sessionId: "chat-session", configOptions: configOptions() }))
    .onRequest("session/set_config_option", async ({ params }) => {
      if (reject) throw acp.RequestError.invalidParams(undefined, "Model cannot be selected");
      started();
      await new Promise((resolve) => { release = resolve; });
      currentValue = params.value;
      return { configOptions: configOptions() };
    })
    .onRequest("session/prompt", ({ params }) => {
      prompts.push({ text: params.prompt[0].text, model: currentValue });
      return { stopReason: "end_turn" };
    });
  const { view } = await createView(server);
  t.after(() => act(async () => { release?.(); await view.onClose(); view.contentEl.remove(); }));
  const input = await type(view, "Keep this draft");
  await act(async () => { await waitFor(view.conversation, (state) => state.connected); });
  const select = view.contentEl.querySelector('[aria-label="Copilot model"]');
  assert.equal(select.value, "first");
  await act(async () => {
    select.value = "second";
    select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await changing;
  });
  assert.equal(button(view, "Send").disabled, true);
  assert.equal(button(view, "New chat"), undefined);
  await act(async () => { await view.conversation.send("Do not send during model change"); });
  assert.equal(prompts.length, 0);
  await act(async () => { release(); await waitFor(view.conversation, (state) => !state.configuring); });
  assert.equal(select.value, "second");
  assert.equal(input.value, "Keep this draft");
  await act(async () => {
    button(view, "Send").click();
    await waitFor(view.conversation, (state) => !state.running);
  });
  assert.deepEqual(prompts, [{ text: "Keep this draft", model: "second" }]);
  reject = true;
  await act(async () => {
    select.value = "first";
    select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await waitFor(view.conversation, (state) => !state.configuring);
  });
  assert.equal(select.value, "second");
  assert.match(view.contentEl.querySelector(".mpp-chat-error").textContent, /Model cannot be selected/);
  assert.equal(view.getState().sessionId, "chat-session");
});

test("closing chat aborts MCP discovery and ignores its late catalog result", async () => {
  let callback;
  let signal;
  const { view } = await createView(agent(), {}, undefined, (shell, args, options, finish) => {
    signal = options.signal;
    callback = finish;
  });
  await type(view, "/mcp");
  assert.equal(view.conversation.getSnapshot().mcpLoading, true);
  await act(async () => { await view.onClose(); });
  assert.equal(signal.aborted, true);
  await act(async () => {
    callback(null, JSON.stringify({ mcpServers: { late: { enabled: true } } }));
    await Promise.resolve();
  });
  assert.equal(view.conversation.getSnapshot().mcpServers.length, 0);
  view.contentEl.remove();
});

test("an unavailable restored session clears partial history and saves a fresh working chat", async (t) => {
  let loads = 0;
  let created = 0;
  const prompts = [];
  const server = acp.agent()
    .onRequest("initialize", () => ({ protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: { loadSession: true } }))
    .onRequest("session/load", async ({ params, client }) => {
      loads++;
      await client.notify("session/update", { sessionId: params.sessionId, update: {
        sessionUpdate: "user_message_chunk", content: { type: "text", text: "Partial old history" },
      } });
      throw acp.RequestError.resourceNotFound(`Session ${params.sessionId} not found`);
    })
    .onRequest("session/new", async ({ client }) => {
      created++;
      await client.notify("session/update", { sessionId: "fresh-session", update: {
        sessionUpdate: "available_commands_update", availableCommands: [{ name: "mcp", description: "MCP servers" }],
      } });
      return { sessionId: "fresh-session", configOptions: [{
        id: "model", name: "Model", category: "model", type: "select", currentValue: "auto",
        options: [{ value: "auto", name: "Auto" }],
      }] };
    })
    .onRequest("session/prompt", ({ params }) => {
      prompts.push(params.prompt[0].text);
      assert.equal(params.sessionId, "fresh-session");
      return { stopReason: "end_turn" };
    });
  const { view } = await createView(server, {}, "missing-session");
  t.after(() => act(async () => { await view.onClose(); view.contentEl.remove(); }));
  await act(async () => { await view.conversation.prepare(); });
  assert.equal(view.conversation.getSnapshot().messages.length, 0);
  assert.equal(view.conversation.getSnapshot().error, null);
  assert.equal(view.getState().sessionId, "fresh-session");
  assert.match(view.contentEl.querySelector(".mpp-chat-notice").textContent, /previous conversation is unavailable/);
  assert.equal(view.contentEl.querySelector('[aria-label="Copilot model"]').value, "auto");
  assert.equal(view.conversation.getSnapshot().commands[0].name, "mcp");
  await act(async () => { await view.conversation.send("Fresh prompt"); });
  assert.deepEqual(prompts, ["Fresh prompt"]);
  assert.equal(loads, 1);
  assert.equal(created, 1);
  assert.equal(view.conversation.getSnapshot().messages.length, 1);
  await act(async () => { view.conversation.reset(); });
  assert.equal(view.conversation.getSnapshot().notice, null);
});

test("project welcome orders context folders and shows immediate entries with file counts", async (t) => {
  const calls = [];
  const fixture = await createView(agent(), {}, undefined, undefined, false, {
    readdir: async (folder, options) => {
      calls.push(folder);
      assert.equal(options.withFileTypes, true);
      return folder === project.absDir ? [fileEntry("note.md"), fileEntry("references", true)] : [];
    },
  });
  cleanupView(t, fixture);
  const { view } = fixture;
  const welcome = view.contentEl.querySelector(".mpp-chat-welcome");
  assert.match(welcome.textContent, /You're working on Example/);
  assert.match(welcome.textContent, /GitHub Copilot uses this project's Obsidian Notes folder for new notes and the first Write folder for new documents/);
  assert.match(welcome.textContent, /Read folders provide reference material/);
  assert.deepEqual([...welcome.querySelectorAll("thead th")].map((cell) => cell.textContent), ["Context", "Location", "Files"]);
  const rows = [...welcome.querySelectorAll("tbody tr")];
  assert.deepEqual(rows.map((row) => row.cells[0].textContent), ["Notes", "Write", "Write", "Read", "Read"]);
  assert.deepEqual(rows.map((row) => row.querySelector("code").textContent), [project.absDir, ...project.writes, ...project.reads]);
  assert.equal(rows[0].cells[2].textContent, "references/, note.md (1)");
  assert.match(rows[0].cells[2].title, /1 file, 1 subfolder/);
  assert.equal(welcome.querySelectorAll(".mpp-chat-document-target").length, 1);
  assert.ok(rows[1].querySelector(".mpp-chat-document-target"));
  assert.equal(calls.length, 5);
});

test("project welcome distinguishes unconfigured locations from unreadable folders", async (t) => {
  const fixture = await createView(agent(), {}, undefined, undefined, false, {
    project: { ...project, writes: [], reads: [] },
    readdir: async () => { throw new Error("Permission denied"); },
  });
  cleanupView(t, fixture);
  const welcome = fixture.view.contentEl.querySelector(".mpp-chat-welcome");
  assert.match(welcome.textContent, /No Write folder is configured/);
  assert.doesNotMatch(welcome.textContent, /Read folders provide reference material/);
  const rows = [...welcome.querySelectorAll("tbody tr")];
  assert.equal(rows[0].cells[2].textContent, "Cannot read folder");
  assert.deepEqual(rows.slice(1).map((row) => row.cells[1].textContent), ["Not configured", "Not configured"]);
  assert.equal(welcome.querySelector(".mpp-chat-document-target"), null);
});

test("project welcome shares folder reads and ignores late results from a previous project", async (t) => {
  let release;
  let sharedReads = 0;
  const shared = project.reads[0];
  const fixture = await createView(agent(), {}, undefined, undefined, false, {
    project: { ...project, writes: [...project.writes, shared] },
    readdir: async (folder) => {
      if (folder !== shared) return [];
      if (sharedReads++ === 0) return new Promise((resolve) => { release = resolve; });
      return [fileEntry("current.md")];
    },
  });
  cleanupView(t, fixture);
  const { view } = fixture;
  const sharedCells = () => [...view.contentEl.querySelectorAll("tbody tr")]
    .filter((row) => row.querySelector("code")?.textContent === shared).map((row) => row.cells[2].textContent);
  assert.equal(sharedReads, 1);
  assert.deepEqual(sharedCells(), ["Loading...", "Loading..."]);
  await act(async () => { view.showProject({
    ...project, file: { path: "other/_PROJECT.md" }, absDir: "/projects/other",
    frontmatter: { title: "Other" },
  }); });
  assert.deepEqual(sharedCells(), ["current.md (1)"]);
  await act(async () => { release([fileEntry("outdated.md")]); await Promise.resolve(); });
  assert.deepEqual(sharedCells(), ["current.md (1)"]);
});

for (const hasHistory of [false, true]) {
  test(`missing saved ${hasHistory ? "nonempty" : "empty"} chat ${hasHistory ? "shows" : "suppresses"} the history notice`, async (t) => {
    const server = agent().onRequest("session/load", ({ params }) => {
      throw acp.RequestError.sessionNotFound(params.sessionId);
    });
    const fixture = await createView(server, {}, "missing-session", undefined, hasHistory);
    cleanupView(t, fixture);
    const { view } = fixture;
    assert.equal(view.getState().hasHistory, hasHistory);
    await act(async () => { await view.conversation.prepare(); });
    assert.equal(view.getState().sessionId, "chat-session");
    assert.equal(view.getState().hasHistory, false);
    assert.equal(view.conversation.getSnapshot().error, null);
    assert.equal(!!view.contentEl.querySelector(".mpp-chat-notice"), hasHistory);
  });
}

test("workspace restoration preserves known history until internal reset clears it", async (t) => {
  const server = agent().onRequest("session/load", () => ({}));
  const fixture = await createView(server, {}, undefined, undefined, false, {
    state: { projectPath: project.file.path, sessionId: "saved-session", hasHistory: true },
  });
  cleanupView(t, fixture);
  const { view, savedStates } = fixture;
  assert.equal(view.getState().hasHistory, true);
  await act(async () => { await view.conversation.prepare(); });
  assert.equal(view.getState().sessionId, "saved-session");
  assert.equal(savedStates.at(-1).hasHistory, true);
  await act(async () => { view.conversation.reset(); });
  assert.equal(view.getState().hasHistory, false);
  assert.equal(savedStates.at(-1).hasHistory, false);
});

test("Copilot question forms send selected choices and typed answers through ACP", async (t) => {
  let response;
  const server = agent().onRequest("initialize", ({ params }) => {
    assert.ok(params.clientCapabilities.elicitation.form);
    assert.equal(params.clientCapabilities.elicitation.url, undefined);
    return { protocolVersion: acp.PROTOCOL_VERSION };
  }).onRequest("session/prompt", async ({ params, client }) => {
    response = await client.request("elicitation/create", {
      mode: "form", sessionId: params.sessionId, message: "May I create the Workfront summary?",
      requestedSchema: {
        type: "object", required: ["action", "confirm", "count", "sources", "title"],
        properties: {
          action: { type: "string", title: "Next action", oneOf: [
            { const: "run", title: "Run the skill" }, { const: "skip", title: "Skip for now" },
          ] },
          confirm: { type: "boolean", title: "Include links" },
          count: { type: "integer", title: "Maximum documents", default: 3, minimum: 1, maximum: 10 },
          sources: { type: "array", title: "Reference sources", minItems: 1, maxItems: 1,
            items: { anyOf: [{ const: "notes", title: "Obsidian notes" }, { const: "share", title: "SharePoint" }] } },
          title: { type: "string", title: "Summary title", description: "Name the new summary" },
        },
      },
    });
    return { stopReason: "end_turn" };
  });
  const fixture = await createView(server);
  cleanupView(t, fixture);
  const { view } = fixture;
  let sending;
  await act(async () => {
    sending = view.conversation.send("Create the summary");
    await waitFor(view.conversation, (state) => state.questions.length === 1);
  });
  const form = view.contentEl.querySelector(".mpp-chat-question");
  assert.match(form.textContent, /May I create the Workfront summary/);
  assert.match(view.contentEl.querySelector(".mpp-chat-status").textContent, /Waiting for your answer/);
  const fields = [...form.querySelectorAll(".mpp-chat-question-field")];
  assert.equal(fields[2].querySelector("input").value, "3");
  async function change(input, value) {
    await act(async () => {
      const prototype = input.tagName === "SELECT" ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value").set.call(input, value);
      input.dispatchEvent(new dom.window.Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    });
  }
  await change(fields[0].querySelector("select"), "run");
  await change(fields[1].querySelector("select"), "false");
  await change(fields[4].querySelector("input"), "Project summary");
  await act(async () => { form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
  assert.match(form.querySelector('[role="alert"]').textContent, /Answer "Reference sources"/);
  await act(async () => { fields[3].querySelector("input").click(); });
  await act(async () => { fields[3].querySelectorAll("input")[1].click(); });
  await act(async () => { form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
  assert.match(form.querySelector('[role="alert"]').textContent, /number of choices/);
  await act(async () => { fields[3].querySelectorAll("input")[1].click(); });
  await act(async () => { form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); await sending; });
  assert.deepEqual(response, { action: "accept", content: {
    action: "run", confirm: false, count: 3, sources: ["notes"], title: "Project summary",
  } });
  assert.equal(view.contentEl.querySelector(".mpp-chat-question"), null);
});

for (const action of ["decline", "cancel", "stop", "close", "switch"]) {
  test(`Copilot question forms resolve safely on ${action}`, async (t) => {
    let response;
    const server = agent().onNotification("session/cancel", () => {}).onRequest("session/prompt", async ({ params, client }) => {
      response = await client.request("elicitation/create", {
        mode: "form", sessionId: params.sessionId, message: "Choose an option",
        requestedSchema: { properties: { choice: { type: "string", enum: ["Run", "Skip"] } } },
      });
      return { stopReason: action === "stop" ? "cancelled" : "end_turn" };
    });
    const fixture = await createView(server);
    cleanupView(t, fixture);
    const { view } = fixture;
    let sending;
    await act(async () => {
      sending = view.conversation.send("Start");
      await waitFor(view.conversation, (state) => state.questions.length === 1);
    });
    await act(async () => {
      if (action === "close") await view.onClose();
      else if (action === "switch") view.showProject({ ...project, file: { path: "other/_PROJECT.md" } });
      else button(view, action === "decline" ? "Decline" : action === "cancel" ? "Cancel question" : "Stop").click();
      await sending;
    });
    assert.equal(view.conversation.getSnapshot().questions.length, 0);
    assert.equal(view.contentEl.querySelector(".mpp-chat-question"), null);
    if (action !== "close" && action !== "switch") assert.equal(response.action, action === "decline" ? "decline" : "cancel");
  });
}

test("unsupported question modes and unrelated sessions do not expose interactive forms", async (t) => {
  const server = agent().onRequest("session/prompt", async ({ params, client }) => {
    for (const [request, expected] of [
      [{ mode: "url", sessionId: params.sessionId, message: "Open URL", url: "https://example.com", elicitationId: "url" }, "decline"],
      [{ mode: "form", sessionId: "other-session", message: "Wrong session", requestedSchema: {} }, "cancel"],
      [{ mode: "form", sessionId: params.sessionId, message: "Unsupported field", requestedSchema: { properties: { nested: { type: "object" } } } }, "decline"],
    ]) {
      assert.equal((await client.request("elicitation/create", request)).action, expected);
    }
    return { stopReason: "end_turn" };
  });
  const fixture = await createView(server);
  cleanupView(t, fixture);
  await act(async () => { await fixture.view.conversation.send("Ask questions"); });
  assert.equal(fixture.view.conversation.getSnapshot().questions.length, 0);
  assert.equal(fixture.view.conversation.getSnapshot().error, null);
});
