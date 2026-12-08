import assert from "node:assert/strict";
import { test } from "node:test";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { load } from "./helpers.mjs";

async function temporaryFolder(t) {
  const folder = await fs.mkdtemp(path.join(tmpdir(), "mpp-folder-summary-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  return folder;
}

test("folder summaries list immediate files and subfolders, excluding hidden and temporary entries", async (t) => {
  const folder = await temporaryFolder(t);
  await fs.mkdir(path.join(folder, "references"));
  await fs.mkdir(path.join(folder, ".hidden"));
  await Promise.all(["note2.md", "note.md", ".hidden.md", "~$draft.docx", "references/nested.md"]
    .map((name) => fs.writeFile(path.join(folder, name), "")));
  await fs.symlink(path.join(folder, "references"), path.join(folder, "linked-folder"));
  const { readFolderSummary } = await load("src/services/folderSummary.ts");
  const summary = await readFolderSummary(folder);
  assert.equal(summary.text, "references/, note.md, note2.md (2)");
  assert.equal(summary.fileCount, 2);
  assert.equal(summary.folderCount, 1);
});

test("folder previews stop at 150 characters and retain the full file count", async (t) => {
  const folder = await temporaryFolder(t);
  const names = ["01", "02", "03"].map((prefix) => `${prefix}-${"a".repeat(60)}.md`);
  await Promise.all(names.map((name) => fs.writeFile(path.join(folder, name), "")));
  const { readFolderSummary } = await load("src/services/folderSummary.ts");
  const summary = await readFolderSummary(folder);
  assert.equal(summary.text, `${names.join(", ").slice(0, 150)}... (3)`);
  assert.equal(summary.fileCount, 3);
});

test("truncation preserves complete Unicode characters in long filenames", async (t) => {
  const folder = await temporaryFolder(t);
  const prefix = `${"a".repeat(149)}\u{1F600}`;
  await fs.writeFile(path.join(folder, `${prefix}.md`), "");
  const { readFolderSummary } = await load("src/services/folderSummary.ts");
  assert.equal((await readFolderSummary(folder)).text, `${prefix}... (1)`);
});

test("empty folders have a zero count and missing folders remain errors", async (t) => {
  const folder = await temporaryFolder(t);
  const { readFolderSummary } = await load("src/services/folderSummary.ts");
  assert.equal((await readFolderSummary(folder)).text, "No files or subfolders (0)");
  await assert.rejects(readFolderSummary(path.join(folder, "missing")), { code: "ENOENT" });
});
