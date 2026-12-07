import { App, Notice, TFile, TFolder, WorkspaceLeaf, normalizePath } from "obsidian";
import { COPILOT_CHAT_VIEW_TYPE, TERMINAL_VIEW_TYPE } from "../constants";

// Absolute filesystem path of the vault root.
export function vaultBasePath(app: App): string {
  return (app.vault.adapter as unknown as { basePath: string }).basePath;
}

// Open a filesystem path with the OS default handler (Finder / default app).
export function openPath(p: string): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require("electron") as { shell: { openPath: (p: string) => void } }).shell.openPath(p);
}

// Open a URL in the external browser.
export function openExternal(url: string): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require("electron") as { shell: { openExternal: (u: string) => void } }).shell.openExternal(url);
}

// Keep assistant tabs together in the lower split, including when chat opened first.
export function openAssistantLeaf(app: App): WorkspaceLeaf {
  const existing = app.workspace.getLeavesOfType(TERMINAL_VIEW_TYPE);
  const siblings = existing.length ? existing : app.workspace.getLeavesOfType(COPILOT_CHAT_VIEW_TYPE);
  const sibling = siblings[siblings.length - 1];
  if (sibling) {
    try {
      const parent = (sibling as unknown as { parent?: { children?: unknown[] } }).parent;
      if (parent) {
        const workspace = app.workspace as unknown as {
          createLeafInParent(parent: unknown, index: number): WorkspaceLeaf;
        };
        return workspace.createLeafInParent(parent, parent.children?.length ?? 0);
      }
    } catch {
      // Fall back to a bottom split if Obsidian cannot reuse the tab group.
    }
  }
  return app.workspace.getLeaf("split", "horizontal");
}

// Open `file` in a new note tab, beside existing notes — never inside the
// assistant group even if it was the most recently focused leaf.
export function openNoteLeaf(app: App, file: TFile): void {
  const recent = app.workspace.getMostRecentLeaf();
  const notesGroup = recent && ![TERMINAL_VIEW_TYPE, COPILOT_CHAT_VIEW_TYPE].includes(recent.view.getViewType())
    ? recent
    : app.workspace.getLeavesOfType("markdown")[0] ?? null;
  // getLeaf("tab") opens a new tab in whichever group is currently active, so make
  // the notes group active first (falls back to the active group if none exists).
  if (notesGroup) app.workspace.setActiveLeaf(notesGroup, { focus: false });
  const leaf = app.workspace.getLeaf("tab");
  void leaf.openFile(file);
  app.workspace.setActiveLeaf(leaf, { focus: true });
}

// Copy a wikilink for a vault entry, pasteable into another note.
// Files: honors user's link-format setting via generateMarkdownLink.
// Folders (no TFile target): plain `[[relPath]]` wikilink.
export function copyAsLink(app: App, relPath: string, isDir: boolean): void {
  const af = !isDir ? app.vault.getAbstractFileByPath(normalizePath(relPath)) : null;
  const link = af instanceof TFile
    ? app.fileManager.generateMarkdownLink(af, "")
    : `[[${relPath}]]`;
  void navigator.clipboard.writeText(link);
  new Notice("Link copied");
}

// Reveal a vault folder in Obsidian's built-in file explorer (left sidebar).
export function revealInFileExplorer(app: App, vaultRelDir: string): void {
  const folder = app.vault.getAbstractFileByPath(normalizePath(vaultRelDir));
  if (!(folder instanceof TFolder)) { new Notice("Folder not found in vault"); return; }

  const leaf = app.workspace.getLeavesOfType("file-explorer")[0];
  if (!leaf) { new Notice("File explorer isn't open"); return; }

  app.workspace.revealLeaf(leaf);
  const view = leaf.view as unknown as { revealInFolder?: (f: TFolder) => void };
  view.revealInFolder?.(folder);
}

// Resolve once the metadata cache reflects a change to `file` (or after a timeout).
export function waitForMetadata(app: App, file: TFile, timeoutMs = 800): Promise<void> {
  return new Promise<void>((res) => {
    const ref = app.metadataCache.on("changed", (f) => {
      if (f.path === file.path) { app.metadataCache.offref(ref); res(); }
    });
    window.setTimeout(() => { app.metadataCache.offref(ref); res(); }, timeoutMs);
  });
}

interface ElectronDialog {
  showOpenDialog(opts: { properties: string[] }): Promise<{ canceled: boolean; filePaths: string[] }>;
}

// Native directory picker (multi-select). Returns [] on cancel or error.
export async function pickFolders(): Promise<string[]> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require("electron") as { remote?: { dialog: ElectronDialog } };
    const dialog: ElectronDialog =
      electron.remote?.dialog ??
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      (require("@electron/remote") as { dialog: ElectronDialog }).dialog;
    const res = await dialog.showOpenDialog({ properties: ["openDirectory", "multiSelections"] });
    if (res.canceled) return [];
    return res.filePaths ?? [];
  } catch (e) {
    new Notice(`Folder picker unavailable: ${e}`);
    return [];
  }
}
