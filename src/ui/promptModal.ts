import { App, Modal, Setting } from "obsidian";

// Single-text-field modal used for "New folder" / "New note" naming.
export class PromptModal extends Modal {
  private value: string;

  constructor(
    app: App,
    private title: string,
    private placeholder: string,
    private onSubmit: (name: string) => void,
    private defaultValue = "",
  ) {
    super(app);
    this.value = defaultValue;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: this.title });

    const submit = () => {
      const name = this.value.trim();
      if (!name) return;
      this.close();
      this.onSubmit(name);
    };

    new Setting(contentEl).addText((t) => {
      t.setPlaceholder(this.placeholder).setValue(this.defaultValue).onChange((v) => (this.value = v));
      t.inputEl.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
      t.inputEl.focus();
      const len = t.inputEl.value.length;
      t.inputEl.setSelectionRange(len, len); // cursor after date prefix, not select-all
    });

    new Setting(contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) => b.setButtonText("Create").setCta().onClick(submit));
  }

  onClose() { this.contentEl.empty(); }
}
