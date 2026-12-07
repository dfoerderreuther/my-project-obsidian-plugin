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
const project = { file: { path: "example/_PROJECT.md" }, absDir: "/projects/example", frontmatter: { title: "Example" } };
const settings = { copilotChatEnabled: true, copilotChatParameters: "--agent felix", environmentVariables: "" };

async function createView(server, overrides = {}, sessionId) {
  const child = fakeAcpProcess(server);
  const { CopilotChatView } = await load("src/ui/CopilotChatView.ts", {
    obsidian: {
      Component,
      ItemView: class {
        constructor(leaf) {
          this.app = leaf.app;
          this.contentEl = document.body.appendChild(document.createElement("div"));
          this.contentEl.className = "view-content";
        }
      },
      MarkdownRenderer: { async render(app, text, el) { el.textContent = text; } },
    },
    child_process: { spawn: () => child },
  }, { window: dom.window, document: dom.window.document });
  const config = { ...settings, ...overrides };
  const view = new CopilotChatView({ app: { workspace: { requestSaveLayout() {} } } }, config);
  await act(async () => { await view.onOpen(); view.showProject(project, sessionId); });
  return { view, child, config };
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
  const { view } = await createView(server);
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

test("assistant-ui restores ACP history and starts a fresh conversation with New chat", async (t) => {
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
  await act(async () => { button(view, "New chat").click(); });
  assert.equal(view.conversation.getSnapshot().messages.length, 0);
  assert.equal(view.getState().sessionId, undefined);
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
  });
  const state = view.conversation.getSnapshot();
  assert.equal(state.project.file.path, "other/_PROJECT.md");
  assert.equal(state.messages.length, 0);
  assert.equal(state.permissions.length, 0);
  assert.equal(state.running, false);
  assert.equal(state.error, null);
  assert.equal(state.status, "Ready");
  assert.equal(view.getState().sessionId, undefined);
  assert.equal(child.killed, true);
});
