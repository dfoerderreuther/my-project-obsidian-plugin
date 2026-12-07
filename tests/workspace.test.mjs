import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./helpers.mjs";

test("assistant tabs reuse terminal or chat groups and fall back to a bottom split", async () => {
  const { openAssistantLeaf } = await load("src/util/obsidian.ts", { obsidian: {} });
  const { TERMINAL_VIEW_TYPE, COPILOT_CHAT_VIEW_TYPE } = await load("src/constants.ts");
  for (const type of [TERMINAL_VIEW_TYPE, COPILOT_CHAT_VIEW_TYPE, null]) {
    const parent = { children: [{}, {}] };
    const leaf = {};
    const calls = [];
    const app = { workspace: {
      getLeavesOfType: (requested) => requested === type ? [{ parent }] : [],
      createLeafInParent(group, index) { calls.push([group, index]); return leaf; },
      getLeaf(...args) { calls.push(args); return leaf; },
    } };
    assert.equal(openAssistantLeaf(app), leaf);
    if (type) {
      assert.equal(calls[0][0], parent);
      assert.equal(calls[0][1], 2);
    } else {
      assert.deepEqual(calls, [["split", "horizontal"]]);
    }
  }
});

test("assistant tabs create a bottom split when an existing group cannot be reused", async () => {
  const { openAssistantLeaf } = await load("src/util/obsidian.ts", { obsidian: {} });
  const calls = [];
  const leaf = {};
  const app = { workspace: {
    getLeavesOfType: () => [{ parent: {} }],
    createLeafInParent() { throw new Error("Group is no longer available"); },
    getLeaf(...args) { calls.push(args); return leaf; },
  } };
  assert.equal(openAssistantLeaf(app), leaf);
  assert.deepEqual(calls, [["split", "horizontal"]]);
});

test("opening a note while Copilot is active keeps the note out of the assistant group", async () => {
  const { openNoteLeaf } = await load("src/util/obsidian.ts", { obsidian: {} });
  const { COPILOT_CHAT_VIEW_TYPE } = await load("src/constants.ts");
  const notes = {};
  const file = {};
  const active = [];
  let opened;
  const leaf = { openFile(value) { opened = value; } };
  const app = { workspace: {
    getMostRecentLeaf: () => ({ view: { getViewType: () => COPILOT_CHAT_VIEW_TYPE } }),
    getLeavesOfType: (type) => type === "markdown" ? [notes] : [],
    setActiveLeaf(value) { active.push(value); },
    getLeaf(type) { assert.equal(type, "tab"); assert.equal(active.at(-1), notes); return leaf; },
  } };
  openNoteLeaf(app, file);
  assert.equal(opened, file);
  assert.equal(active.at(-1), leaf);
});
