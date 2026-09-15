import { App, Menu, Notice, TFile, normalizePath } from "obsidian";
import * as fs from "fs";
import * as path from "path";
import { FILE_ICONS, FILE_COLOR, setAntIcon } from "../icons";
import { openPath, openNoteLeaf, copyAsLink } from "../util/obsidian";
import { PromptModal } from "./promptModal";

interface DragData { fsPath: string; relPath: string | null; isDir: boolean; }

const DRAG_MIME = "application/x-mpp-tree-item";

// Folders the user has expanded, keyed by fsPath. Module-level so expand
// state survives the full tree re-render that follows every create/move/
// delete/reload — otherwise every folder would re-collapse on each change.
const expandedDirs = new Set<string>();

// Render a native-Obsidian file tree.
// relDir = vault-relative dir (md opens in Obsidian, rest external) or
//          null (all entries open externally — files folders).
export function renderTree(
  app: App,
  container: HTMLElement,
  fsDir: string,
  relDir: string | null,
  newestFirst: boolean,
  canDelete = false,
  onDeleted?: () => void,
) {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(fsDir, { withFileTypes: true });
  } catch {
    container.createEl("p", { text: "Cannot read folder", cls: "mpp-empty" });
    return;
  }

  const dirs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));
  const files = entries
    .filter((e) => e.isFile() && !e.name.startsWith(".") && !e.name.startsWith("~$"))
    .sort((a, b) => newestFirst ? b.name.localeCompare(a.name) : a.name.localeCompare(b.name));

  for (const dir of dirs) {
    renderNavFolder(
      app, container, dir.name, path.join(fsDir, dir.name),
      relDir !== null ? relDir + "/" + dir.name : null, newestFirst, canDelete, onDeleted,
    );
  }
  for (const file of files) {
    renderNavFile(
      app, container, file.name, path.join(fsDir, file.name),
      relDir !== null ? relDir + "/" + file.name : null, canDelete, onDeleted,
    );
  }
  if (!dirs.length && !files.length) {
    container.createEl("p", { text: relDir !== null ? "No notes yet" : "Empty", cls: "mpp-empty" });
  }

  if (canDelete) registerDropTarget(app, container, fsDir, relDir, onDeleted);

  // Empty-area right click → New folder (only when the click lands on the
  // container itself, not on a row — rows stop propagation of contextmenu).
  if (canDelete) {
    container.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      showEmptyAreaMenu(e, app, fsDir, relDir, onDeleted);
    });
  }
}

function showEmptyAreaMenu(
  e: MouseEvent, app: App, fsDir: string, relDir: string | null, onDeleted?: () => void,
) {
  const menu = new Menu();
  menu.addItem((i) => i.setTitle("New folder").setIcon("lucide-folder-plus").onClick(() => {
    new PromptModal(app, "New folder", "Folder name", (name) => {
      void createFolder(app, fsDir, relDir, name, onDeleted);
    }).open();
  }));
  menu.showAtMouseEvent(e);
}

async function createFolder(
  app: App, fsDir: string, relDir: string | null, name: string, onDeleted?: () => void,
) {
  try {
    if (relDir !== null) {
      await app.vault.createFolder(normalizePath(relDir + "/" + name));
    } else {
      await fs.promises.mkdir(path.join(fsDir, name), { recursive: false });
    }
    onDeleted?.();
  } catch (err) {
    new Notice(`Failed to create folder: ${(err as Error).message}`);
  }
}

async function createNote(app: App, relDir: string, name: string, onDeleted?: () => void) {
  try {
    let fileName = name;
    if (!fileName.endsWith(".md")) fileName += ".md";
    const relPath = normalizePath(relDir + "/" + fileName);
    let vFile = app.vault.getAbstractFileByPath(relPath) as TFile | null;
    if (!vFile) vFile = await app.vault.create(relPath, "") as TFile;
    openNoteLeaf(app, vFile);
    onDeleted?.();
  } catch (err) {
    new Notice(`Failed to create note: ${(err as Error).message}`);
  }
}

// Move a dragged file/folder into destination dir. Vault-backed moves go
// through fileManager.renameFile (keeps links in sync); external paths use fs.
async function moveEntry(
  app: App, data: DragData, destFsDir: string, destRelDir: string | null, onDeleted?: () => void,
) {
  const base = path.basename(data.fsPath);
  const destFsPath = path.join(destFsDir, base);
  if (destFsPath === data.fsPath || destFsDir === path.dirname(data.fsPath)) return;
  try {
    if (data.relPath !== null && destRelDir !== null) {
      const af = app.vault.getAbstractFileByPath(normalizePath(data.relPath));
      if (af) await app.fileManager.renameFile(af, normalizePath(destRelDir + "/" + base));
    } else {
      await fs.promises.rename(data.fsPath, destFsPath);
    }
    if (data.isDir && expandedDirs.delete(data.fsPath)) expandedDirs.add(destFsPath);
    onDeleted?.();
  } catch (err) {
    new Notice(`Failed to move "${base}": ${(err as Error).message}`);
  }
}

function readDragData(e: DragEvent): DragData | null {
  const raw = e.dataTransfer?.getData(DRAG_MIME);
  if (!raw) return null;
  try { return JSON.parse(raw) as DragData; } catch { return null; }
}

function makeDraggable(el: HTMLElement, data: DragData) {
  el.draggable = true;
  el.addEventListener("dragstart", (e) => {
    e.dataTransfer?.setData(DRAG_MIME, JSON.stringify(data));
    e.dataTransfer!.effectAllowed = "move";
  });
}

// Accept drops onto a directory-level container (folder contents or root).
function registerDropTarget(
  app: App, el: HTMLElement, fsDir: string, relDir: string | null, onDeleted?: () => void,
) {
  el.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types.includes(DRAG_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  });
  el.addEventListener("drop", (e) => {
    const data = readDragData(e);
    if (!data) return;
    e.preventDefault();
    e.stopPropagation();
    void moveEntry(app, data, fsDir, relDir, onDeleted);
  });
}

function renderNavFolder(
  app: App,
  container: HTMLElement,
  name: string,
  fsPath: string,
  relPath: string | null,
  newestFirst: boolean,
  canDelete: boolean,
  onDeleted?: () => void,
) {
  // Native file-explorer markup: .tree-item.nav-folder > .tree-item-self.nav-folder-title
  const folderEl = container.createDiv({ cls: "tree-item nav-folder is-collapsed" });
  const titleEl  = folderEl.createDiv({
    cls: "tree-item-self nav-folder-title is-clickable mod-collapsible",
  });
  const collapseEl = titleEl.createDiv({
    cls: "tree-item-icon collapse-icon nav-folder-collapse-indicator is-collapsed",
  });
  setAntIcon(collapseEl, "caretRight"); // rotates 90° when expanded (CSS)
  titleEl.createDiv({ cls: "tree-item-inner nav-folder-title-content", text: name });

  if (canDelete) makeDraggable(titleEl, { fsPath, relPath, isDir: true });

  let childrenEl: HTMLElement | null = null;
  let collapsed = true;

  const setExpanded = (expand: boolean) => {
    collapsed = !expand;
    folderEl.toggleClass("is-collapsed", collapsed);
    collapseEl.toggleClass("is-collapsed", collapsed); // rotates the triangle
    if (expand) {
      expandedDirs.add(fsPath);
      if (!childrenEl) {
        childrenEl = folderEl.createDiv({ cls: "tree-item-children nav-folder-children" });
        renderTree(app, childrenEl, fsPath, relPath, newestFirst, canDelete, onDeleted);
      }
    } else {
      expandedDirs.delete(fsPath);
      if (childrenEl) {
        childrenEl.remove(); // Obsidian removes children DOM when collapsing
        childrenEl = null;
      }
    }
  };

  titleEl.addEventListener("click", () => setExpanded(collapsed));

  if (expandedDirs.has(fsPath)) setExpanded(true);

  const remove = async () => {
    try {
      if (relPath !== null) {
        const af = app.vault.getAbstractFileByPath(normalizePath(relPath));
        if (af) await app.fileManager.trashFile(af);
      } else {
        await fs.promises.rm(fsPath, { recursive: true, force: true });
      }
      folderEl.remove();
      expandedDirs.delete(fsPath);
      onDeleted?.();
    } catch (err) {
      new Notice(`Failed to delete: ${(err as Error).message}`);
    }
  };

  // Let this folder receive drops directly (moving into it), independent of
  // whether it's expanded — stop propagation so the parent container (which
  // is also a drop target for "move to this level") doesn't also fire.
  if (canDelete) {
    titleEl.addEventListener("dragover", (e) => {
      if (!e.dataTransfer?.types.includes(DRAG_MIME)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "move";
      titleEl.addClass("mpp-drop-target");
    });
    titleEl.addEventListener("dragleave", () => titleEl.removeClass("mpp-drop-target"));
    titleEl.addEventListener("drop", (e) => {
      const data = readDragData(e);
      titleEl.removeClass("mpp-drop-target");
      if (!data) return;
      e.preventDefault();
      e.stopPropagation();
      void moveEntry(app, data, fsPath, relPath, onDeleted);
    });
  }

  titleEl.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const menu = new Menu();
    if (relPath !== null) {
      menu.addItem((i) => i.setTitle("New note").setIcon("lucide-file-plus").onClick(() => {
        const today = new Date().toISOString().slice(0, 10); // yyyy-mm-dd
        new PromptModal(app, "New note", "yyyy-mm-dd note title", (n) => {
          void createNote(app, relPath, n, onDeleted);
        }, today + " ").open();
      }));
    }
    menu.addItem((i) => i.setTitle("New folder").setIcon("lucide-folder-plus").onClick(() => {
      new PromptModal(app, "New folder", "Folder name", (n) => {
        void createFolder(app, fsPath, relPath, n, onDeleted);
      }).open();
    }));
    menu.addSeparator();
    menu.addItem((i) => i.setTitle("Open in Finder").setIcon("lucide-arrow-up-right").onClick(() => openPath(fsPath)));
    menu.addSeparator();
    menu.addItem((i) => i.setTitle("Copy path").setIcon("lucide-copy").onClick(() => {
      void navigator.clipboard.writeText(fsPath);
      new Notice("Path copied");
    }));
    menu.addItem((i) => i.setTitle("Copy name").setIcon("lucide-copy").onClick(() => {
      void navigator.clipboard.writeText(name);
      new Notice("Name copied");
    }));
    if (relPath !== null) {
      menu.addItem((i) => i.setTitle("Copy as link").setIcon("lucide-link").onClick(() => {
        copyAsLink(app, relPath, true);
      }));
    }
    if (canDelete) {
      menu.addSeparator();
      menu.addItem((i) => i.setTitle("Delete").setIcon("lucide-trash-2").onClick(() => {
        if (!window.confirm(`Delete "${name}"? This cannot be undone.`)) return;
        void remove();
      }));
    }
    menu.showAtMouseEvent(e);
  });
}

function renderNavFile(
  app: App,
  container: HTMLElement,
  name: string,
  fsPath: string,
  relPath: string | null,
  canDelete: boolean,
  onDeleted?: () => void,
) {
  const ext      = path.extname(name).toLowerCase();
  const baseName = name.slice(0, -ext.length) || name;
  const iconName = FILE_ICONS[ext] ?? "file";
  const color    = FILE_COLOR[ext] ?? "";

  // Native markup: .tree-item.nav-file > .tree-item-self.nav-file-title
  const fileEl  = container.createDiv({ cls: "tree-item nav-file" });
  const titleEl = fileEl.createDiv({ cls: "tree-item-self nav-file-title is-clickable" });

  if (canDelete) makeDraggable(titleEl, { fsPath, relPath, isDir: false });

  const iconEl = titleEl.createDiv({ cls: `nav-file-icon${color ? " mpp-icon-" + color : ""}` });
  setAntIcon(iconEl, iconName);

  titleEl.createDiv({ cls: "tree-item-inner nav-file-title-content", text: baseName });

  if (ext) {
    titleEl.createDiv({ text: ext.slice(1), cls: "nav-file-tag" });
  }

  // md inside the vault → open in Obsidian; everything else → default app
  const openInVault = relPath !== null && ext === ".md";
  const open = () => {
    if (openInVault) {
      const vFile = app.vault.getAbstractFileByPath(normalizePath(relPath!));
      if (vFile instanceof TFile) openNoteLeaf(app, vFile);
    } else {
      openPath(fsPath);
    }
  };

  const remove = async () => {
    try {
      if (relPath !== null) {
        const af = app.vault.getAbstractFileByPath(normalizePath(relPath));
        if (af) await app.fileManager.trashFile(af);
      } else {
        await fs.promises.unlink(fsPath);
      }
      fileEl.remove();
      onDeleted?.();
    } catch (err) {
      new Notice(`Failed to delete: ${(err as Error).message}`);
    }
  };

  titleEl.addEventListener("click", open);
  titleEl.addEventListener("contextmenu", (e) => showRowMenu(e, { app, name, fsPath, relPath, open, canDelete, remove }));
}

// Right-click menu for a file row: Open, Copy path, Copy name, Copy as link, (Delete).
function showRowMenu(
  e: MouseEvent,
  opts: {
    app: App; name: string; fsPath: string; relPath: string | null; open: () => void; openLabel?: string;
    canDelete?: boolean; remove?: () => void | Promise<void>;
  },
) {
  e.preventDefault();
  e.stopPropagation();
  const menu = new Menu();
  menu.addItem((i) => i.setTitle(opts.openLabel ?? "Open").setIcon("lucide-arrow-up-right").onClick(opts.open));
  menu.addSeparator();
  menu.addItem((i) => i.setTitle("Copy path").setIcon("lucide-copy").onClick(() => {
    void navigator.clipboard.writeText(opts.fsPath);
    new Notice("Path copied");
  }));
  menu.addItem((i) => i.setTitle("Copy name").setIcon("lucide-copy").onClick(() => {
    void navigator.clipboard.writeText(opts.name);
    new Notice("Name copied");
  }));
  if (opts.relPath !== null) {
    menu.addItem((i) => i.setTitle("Copy as link").setIcon("lucide-link").onClick(() => {
      copyAsLink(opts.app, opts.relPath!, false);
    }));
  }
  if (opts.canDelete && opts.remove) {
    menu.addSeparator();
    menu.addItem((i) => i.setTitle("Delete").setIcon("lucide-trash-2").onClick(() => {
      if (!window.confirm(`Delete "${opts.name}"? This cannot be undone.`)) return;
      void opts.remove!();
    }));
  }
  menu.showAtMouseEvent(e);
}
