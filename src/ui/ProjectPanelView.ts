import { ItemView, Notice, setIcon, TFile, TFolder, WorkspaceLeaf } from "obsidian";
import * as path from "path";
import { VIEW_TYPE } from "../constants";
import { Project, ProjectLink } from "../model/project";
import { discover, findFor, load } from "../model/projectStore";
import { saveLinks } from "../model/persistence";
import { openPath, revealInFileExplorer, waitForMetadata } from "../util/obsidian";
import { DirWatcher } from "../util/watch";
import { setAntIcon } from "../icons";
import { openClaudeCode, openCopilotCli, openTerminalIn } from "../services/terminal";
import { renderHeader } from "./header";
import { renderTree } from "./tree";
import { renderLinksTab } from "./linksTab";
import { renderNewNoteRow } from "./newNote";
import { ProjectSettingsModal } from "./ProjectSettingsModal";
import { PluginSettings } from "../model/settings";

interface Tab {
  label: string;
  access?: string;
  fsPath?: string;
  relDir?: string | null;
  newestFirst?: boolean;
  isNotes?: boolean;
  links?: ProjectLink[];
}

export class ProjectPanelView extends ItemView {
  private project: Project | null = null;
  private activeTabLabel: string | null = null; // remembered tab across reloads
  private activeSharePath: string | null = null;
  private watcher = new DirWatcher(() => void this.reload());

  constructor(
    leaf: WorkspaceLeaf, private settings: PluginSettings,
    private openCopilotChat: (project: Project) => Promise<void>,
  ) {
    super(leaf);
  }

  getViewType(): string { return VIEW_TYPE; }
  getDisplayText(): string { return this.project?.frontmatter.title ?? "Project"; }
  getIcon(): string { return "my-project"; }

  async onOpen() {
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf?.view.getViewType() === VIEW_TYPE) return;
        void this.refresh();
      }),
    );
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (file instanceof TFile && file.name === "_PROJECT.md") {
          void this.refresh(true); // force re-render even if same project
        }
      }),
    );
    await this.refresh(true);
  }

  async onClose() {
    this.watcher.dispose();
  }

  // Show the project for the active file, unless it's the same one already shown.
  private async refresh(force = false) {
    const file = this.app.workspace.getActiveFile();
    if (!file) return; // no active file — keep current panel (e.g. terminal tab)

    const folder = file.parent instanceof TFolder ? file.parent : null;
    const projectFile = findFor(folder);
    if (!projectFile) {
      this.project = null;
      this.renderNoProject(folder);
      return;
    }

    if (!force && projectFile.path === this.project?.file.path) return; // no change
    await this.loadFile(projectFile);
  }

  // Public: force-show a specific project (used by the file-explorer menu).
  async showProject(projectFile: TFile) {
    await this.loadFile(projectFile);
  }

  refreshSettings(): void {
    this.renderProject();
  }

  // Reload the currently shown project (reload button, watchers, after saves).
  private async reload() {
    if (this.project) await this.loadFile(this.project.file);
  }

  private async loadFile(projectFile: TFile) {
    const project = await load(this.app, projectFile);
    if (!project) { this.renderEmpty("_PROJECT.md missing frontmatter"); return; }
    if (this.project?.file.path !== project.file.path) this.activeSharePath = null;
    this.project = project;
    this.renderProject();
  }

  private renderEmpty(msg: string) {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.className = "mpp";
    contentEl.createEl("p", { text: msg, cls: "mpp-empty" });
  }

  // Active note isn't in any project folder: offer the project switcher
  // (to jump to an existing one) plus a button to create one here.
  private renderNoProject(folder: TFolder | null) {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.className = "mpp";

    const fixed = contentEl.createDiv("mpp-fixed");
    const header = fixed.createDiv("mpp-header");

    const projects = discover(this.app);
    if (projects.length) {
      const sel = header.createEl("select", { cls: "mpp-project-select dropdown" });
      const placeholder = sel.createEl("option", { text: "Jump to project…", value: "" });
      placeholder.selected = true;
      placeholder.disabled = true;
      for (const p of projects) sel.createEl("option", { text: p.title, value: p.file.path });
      sel.addEventListener("change", () => {
        const target = projects.find((p) => p.file.path === sel.value);
        if (target) void this.loadFile(target.file);
      });
    } else {
      header.createEl("h2", { text: "No project", cls: "mpp-title" });
    }

    contentEl.createEl("p", {
      text: folder ? "This note isn't in a project folder yet." : "Open a note in a folder to create a project.",
      cls: "mpp-empty",
    });

    if (folder) {
      const actions = contentEl.createDiv("mpp-actions");
      const btn = actions.createEl("button", { cls: "mpp-btn-claude mod-cta" });
      setAntIcon(btn.createSpan({ cls: "mpp-btn-icon" }), "project");
      btn.createSpan({ text: "Create project" });
      btn.addEventListener("click", () => this.openSettings());
    }
  }

  private renderProject() {
    const { contentEl } = this;
    const project = this.project;
    if (!project) return;

    contentEl.empty();
    contentEl.className = "mpp";

    // Fixed top region.
    const fixed = contentEl.createDiv("mpp-fixed");
    renderHeader(fixed, project, discover(this.app), {
      onSelectProject: (file) => void this.loadFile(file),
      onReload: () => void this.reload(),
      onSettings: () => this.openSettings(),
      onClaude: this.settings.claudeCodeEnabled
        ? () => void openClaudeCode(this.app, project, this.settings.claudeCodeParameters, this.settings.environmentVariables)
        : undefined,
      onCopilotCli: this.settings.copilotEnabled
        ? () => void openCopilotCli(this.app, project, this.settings.copilotParameters, this.settings.environmentVariables)
        : undefined,
      onCopilot: this.settings.copilotChatEnabled
        ? () => void this.openCopilotChat(project)
        : undefined,
    });

    const ordered: string[] = [];
    for (const p of [...project.reads, ...project.writes]) if (!ordered.includes(p)) ordered.push(p);

    const tabs: Tab[] = [{
      label: "Notes", fsPath: project.absDir, relDir: project.vaultRelDir,
      newestFirst: true, isNotes: true,
    }];
    tabs.push({ label: "Links", links: project.links });
    tabs.push({ label: "Files" });
    const pathTabs: Tab[] = ordered.map((p) => ({
      label: path.basename(p),
      access: (project.reads.includes(p) ? "R" : "") + (project.writes.includes(p) ? "W" : ""),
      fsPath: p, relDir: null, newestFirst: false,
    }));
    // Writable first (W in access), read-only last.
    const rank = (a: string) => (a.includes("W") ? 0 : 1);
    pathTabs.sort((a, b) => rank(a.access ?? "") - rank(b.access ?? "") || a.label.localeCompare(b.label));

    const tabBar = contentEl.createDiv("mpp-tabs");
    const body   = contentEl.createDiv("mpp-tab-body");

    const activeLabel =
      this.activeTabLabel && tabs.some((t) => t.label === this.activeTabLabel)
        ? this.activeTabLabel : tabs[0].label;

    const btns = new Map<string, HTMLElement>();
    const show = (label: string) => {
      this.activeTabLabel = label;
      for (const [l, b] of btns) b.toggleClass("is-active", l === label);
      body.empty();
      body.classList.remove("mpp-files-body");
      const tab = tabs.find((t) => t.label === label);
      if (tab?.label === "Files") this.renderFilesBody(body, pathTabs);
      else if (tab) this.renderTabBody(body, tab);
    };

    for (const tab of tabs) {
      const btn = tabBar.createDiv({ cls: "mpp-tab", attr: { title: tab.fsPath ?? tab.label } });
      if (tab.isNotes) {
        setAntIcon(btn.createSpan({ cls: "mpp-tab-icon" }), "book");
      } else if (tab.links) {
        setAntIcon(btn.createSpan({ cls: "mpp-tab-icon" }), "link");
      } else {
        setAntIcon(btn.createSpan({ cls: "mpp-tab-icon" }), "folderOpen");
      }
      btn.createSpan({ text: tab.label, cls: "mpp-tab-label" });
      btns.set(tab.label, btn);
      btn.addEventListener("click", () => show(tab.label));
    }

    show(activeLabel);

    // Watch the vault notes dir + every external path for changes.
    this.watcher.watch([project.absDir, ...ordered]);
  }

  private renderFilesBody(body: HTMLElement, shares: Tab[]) {
    body.classList.add("mpp-files-body");
    if (!shares.length) {
      body.createEl("p", { text: "No file shares configured.", cls: "mpp-empty" });
      return;
    }

    const shareBar = body.createDiv({ cls: "mpp-file-shares", attr: { "aria-label": "File shares" } });
    const folder = body.createDiv("mpp-file-share-content");
    const buttons = new Map<string, HTMLButtonElement>();
    const show = (share: Tab) => {
      this.activeSharePath = share.fsPath!;
      for (const [fsPath, button] of buttons) {
        const selected = fsPath === share.fsPath;
        button.toggleClass("is-active", selected);
        button.setAttribute("aria-pressed", String(selected));
      }
      folder.empty();
      this.renderTabBody(folder, share);
    };

    for (const share of shares) {
      const button = shareBar.createEl("button", {
        cls: "mpp-file-share",
        attr: { title: share.fsPath!, type: "button", "aria-pressed": "false" },
      });
      button.createSpan({ text: share.access, cls: `mpp-access mpp-access-${share.access!.toLowerCase()}` });
      button.createSpan({ text: share.label, cls: "mpp-file-share-label" });
      buttons.set(share.fsPath!, button);
      button.addEventListener("click", () => show(share));
    }
    show(shares.find((share) => share.fsPath === this.activeSharePath) ?? shares[0]);
  }

  private renderTabBody(body: HTMLElement, tab: Tab) {
    // Links tab.
    if (tab.links) {
      renderLinksTab(body, tab.links, {
        onAdd: (link) => void this.addLink(link),
        onRemove: (url) => void this.removeLink(url),
      });
      return;
    }

    // Folder tab (Notes or external path).
    const bar = body.createDiv("mpp-tab-bar");
    bar.createSpan({ text: tab.fsPath, cls: "mpp-tab-path", attr: { title: tab.fsPath ?? "" } });
    const term = bar.createDiv({ cls: "mpp-path-finder", attr: { title: "Open terminal here" } });
    setAntIcon(term, "code");
    term.addEventListener("click", () => void openTerminalIn(this.app, tab.fsPath!, tab.label));
    const finder = bar.createDiv({ cls: "mpp-path-finder", attr: { title: "Open in Finder" } });
    setAntIcon(finder, "folderOpen");
    finder.addEventListener("click", () => openPath(tab.fsPath!));
    if (tab.relDir) {
      const reveal = bar.createDiv({ cls: "mpp-path-finder", attr: { title: "Reveal in file explorer" } });
      setIcon(reveal, "compass");
      reveal.addEventListener("click", () => revealInFileExplorer(this.app, tab.relDir!));
    }

    // Notes tab: new-note creator on top, above the file tree.
    if (tab.isNotes && this.project) {
      renderNewNoteRow(this.app, body, this.project.vaultRelDir, () => void this.reload());
    }

    // Delete is allowed on the Notes tab (in-vault) and any declared write path,
    // but never on a read-only reference path.
    const canDelete = tab.isNotes || (tab.access ?? "").includes("W");
    const tree = body.createDiv("nav-files-container");
    renderTree(
      this.app, tree, tab.fsPath!, tab.relDir ?? null, tab.newestFirst ?? false,
      canDelete, () => void this.reload(),
    );
  }

  private openSettings() {
    // Target the current _PROJECT.md, or create one in the active file's folder.
    let file: TFile | null = this.project?.file ?? null;
    let folder: TFolder | null = file?.parent instanceof TFolder ? file.parent : null;
    if (!file) {
      const active = this.app.workspace.getActiveFile();
      folder = active?.parent instanceof TFolder ? active.parent : null;
    }
    if (!file && !folder) {
      new Notice("Open a note in a project folder first");
      return;
    }
    new ProjectSettingsModal(this.app, file, folder, this.project?.frontmatter ?? {}, async (saved) => {
      await waitForMetadata(this.app, saved);
      await this.loadFile(saved);
    }).open();
  }

  private async addLink(link: ProjectLink) {
    if (!this.project) return;
    await saveLinks(this.app, this.project.file, [...this.project.links, link]);
    await waitForMetadata(this.app, this.project.file);
    await this.reload();
  }

  private async removeLink(url: string) {
    if (!this.project) return;
    await saveLinks(this.app, this.project.file, this.project.links.filter((l) => l.url !== url));
    await waitForMetadata(this.app, this.project.file);
    await this.reload();
  }
}
