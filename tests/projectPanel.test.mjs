import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { load } from "./helpers.mjs";

async function createPanel(t, frontmatter = {}) {
  const dom = new JSDOM("<!doctype html><body></body>");
  t.after(() => dom.window.close());
  const proto = dom.window.HTMLElement.prototype;
  dom.window.Element.prototype.addClass = function(...names) { this.classList.add(...names); };
  proto.empty = function() { this.replaceChildren(); };
  proto.toggleClass = function(name, enabled) { this.classList.toggle(name, enabled); };
  proto.createEl = function(tag, options = {}) {
    if (typeof options === "string") options = { cls: options };
    const element = dom.window.document.createElement(tag);
    if (options.cls) element.className = options.cls;
    if (options.text) element.textContent = options.text;
    for (const [key, value] of Object.entries(options.attr ?? {})) element.setAttribute(key, value);
    this.appendChild(element);
    return element;
  };
  proto.createDiv = function(options) { return this.createEl("div", options); };
  proto.createSpan = function(options) { return this.createEl("span", options); };
  const file = { path: "example/_PROJECT.md", parent: { path: "example" } };
  const app = {
    vault: { adapter: { basePath: "/vault" }, getMarkdownFiles: () => [] },
    metadataCache: { getFileCache: () => ({ frontmatter: { title: "Example", ...frontmatter } }) },
  };
  const reads = [];
  const watched = [];
  const { ProjectPanelView } = await load("src/ui/ProjectPanelView.ts", {
    obsidian: {
      ItemView: class {
        constructor() { this.app = app; this.contentEl = dom.window.document.body.createDiv(); }
      },
      Modal: class {}, TFile: class {}, TFolder: class {}, setIcon() {},
    },
    fs: {
      readdirSync(folder) { reads.push(folder); return []; },
      watch(folder) { watched.push(folder); return { close() {} }; },
    },
  }, { document: dom.window.document, window: dom.window });
  const view = new ProjectPanelView({}, {}, async () => {});
  t.after(() => view.onClose());
  await view.showProject(file);
  return { view, file, app, reads, watched };
}

function clickTab(view, label) {
  [...view.contentEl.querySelectorAll(".mpp-tab")].find((tab) => tab.textContent === label).click();
}

test("Files groups shares, selects the first, and preserves selection across reloads", async (t) => {
  const { view, file, reads, watched } = await createPanel(t, {
    write_paths: ["/write/alpha", "/write/shared"],
    read_paths: ["/read/zeta", "/write/shared", "/read/alpha"],
  });
  assert.deepEqual([...view.contentEl.querySelectorAll(".mpp-tab")].map((tab) => tab.textContent), ["Notes", "Links", "Files"]);
  assert.ok(view.contentEl.querySelector(".mpp-new-note"));
  clickTab(view, "Files");
  const shares = () => [...view.contentEl.querySelectorAll(".mpp-file-share")];
  assert.deepEqual(shares().map((button) => button.title), ["/write/alpha", "/write/shared", "/read/alpha", "/read/zeta"]);
  assert.deepEqual(shares().map((button) => button.querySelector(".mpp-access").textContent), ["W", "RW", "R", "R"]);
  assert.equal(shares()[0].getAttribute("aria-pressed"), "true");
  assert.equal(reads.at(-1), "/write/alpha");
  assert.equal(view.contentEl.querySelector(".mpp-new-note"), null);
  shares()[2].click();
  assert.equal(reads.at(-1), "/read/alpha");
  assert.equal(shares().filter((button) => button.classList.contains("is-active")).length, 1);
  assert.equal(view.contentEl.querySelector(".mpp-tab-path").textContent, "/read/alpha");
  clickTab(view, "Notes");
  assert.ok(view.contentEl.querySelector(".mpp-new-note"));
  assert.equal(view.contentEl.querySelector(".mpp-files-body"), null);
  clickTab(view, "Links");
  assert.ok(view.contentEl.querySelector(".mpp-new-link"));
  clickTab(view, "Files");
  assert.equal(shares()[2].getAttribute("aria-pressed"), "true");
  await view.showProject(file);
  assert.equal(shares()[2].getAttribute("aria-pressed"), "true");
  assert.ok(watched.includes("/vault/example"));
  assert.ok(watched.includes("/read/zeta"));
  await view.showProject({ path: "other/_PROJECT.md", parent: { path: "other" } });
  assert.equal(shares()[0].getAttribute("aria-pressed"), "true");
});

test("Files handles absent shares and falls back when a selected share is removed", async (t) => {
  const { view, file, app } = await createPanel(t, { write_paths: ["/write/first", "/write/second"] });
  clickTab(view, "Files");
  view.contentEl.querySelectorAll(".mpp-file-share")[1].click();
  app.metadataCache.getFileCache = () => ({ frontmatter: { title: "Example", read_paths: ["/read/remaining"] } });
  await view.showProject(file);
  assert.equal(view.contentEl.querySelector(".mpp-file-share.is-active").title, "/read/remaining");
  app.metadataCache.getFileCache = () => ({ frontmatter: { title: "Example" } });
  await view.showProject(file);
  assert.match(view.contentEl.querySelector(".mpp-tab-body").textContent, /No file shares configured/);
  assert.equal(view.contentEl.querySelector(".mpp-file-shares"), null);
});
