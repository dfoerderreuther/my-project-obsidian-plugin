import { ItemView, TFile, ViewStateResult, WorkspaceLeaf } from "obsidian";
import { createElement } from "react";
import { createRoot, Root } from "react-dom/client";
import { COPILOT_CHAT_VIEW_TYPE } from "../constants";
import { Project } from "../model/project";
import { load } from "../model/projectStore";
import { PluginSettings } from "../model/settings";
import { CopilotConversation } from "../services/copilotConversation";
import { CopilotChat } from "./CopilotChat";

export class CopilotChatView extends ItemView {
  private root: Root | null = null;
  private conversation: CopilotConversation;

  constructor(leaf: WorkspaceLeaf, settings: PluginSettings) {
    super(leaf);
    this.conversation = new CopilotConversation(settings, () => this.app.workspace.requestSaveLayout());
  }

  getViewType(): string { return COPILOT_CHAT_VIEW_TYPE; }
  getDisplayText(): string {
    return `Copilot: ${this.conversation.getSnapshot().project?.frontmatter.title ?? "Project"}`;
  }
  getIcon(): string { return "messages-square"; }

  async onOpen(): Promise<void> {
    this.conversation.open();
    this.contentEl.empty();
    this.contentEl.classList.add("mpp-chat");
    this.root = createRoot(this.contentEl);
    this.root.render(createElement(CopilotChat, { conversation: this.conversation, app: this.app }));
  }

  async onClose(): Promise<void> {
    this.root?.unmount();
    this.root = null;
    this.conversation.dispose();
  }

  getState(): Record<string, unknown> { return this.conversation.getState(); }

  async setState(state: { projectPath?: string; sessionId?: string; hasHistory?: boolean }, result: ViewStateResult): Promise<void> {
    if (typeof state.projectPath === "string") {
      const file = this.app.vault.getAbstractFileByPath(state.projectPath);
      if (file instanceof TFile) {
        const project = await load(this.app, file);
        if (project) this.showProject(project, typeof state.sessionId === "string" ? state.sessionId : undefined, state.hasHistory === true);
      }
    }
    await super.setState(state, result);
  }

  showProject(project: Project, sessionId?: string, hasHistory = false): void {
    this.conversation.showProject(project, sessionId, hasHistory);
    this.contentEl.querySelector("textarea")?.focus();
  }

  refreshSettings(): void { this.conversation.refreshSettings(); }
}
