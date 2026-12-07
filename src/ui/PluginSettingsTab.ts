import { App, PluginSettingTab, Setting } from "obsidian";
import type MyProjectPlugin from "../main";
import { DEFAULT_SETTINGS } from "../model/settings";

export class MyProjectSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: MyProjectPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "My Project Panel" });

    new Setting(containerEl)
      .setName("Claude Code")
      .setDesc("Show the Claude Code launcher in the project panel.")
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.claudeCodeEnabled)
        .onChange(async (value) => {
          this.plugin.settings.claudeCodeEnabled = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Claude Code Parameters")
      .setDesc("Command-line arguments passed to claude. Leave empty for no arguments.")
      .addText((text) => text
        .setPlaceholder(DEFAULT_SETTINGS.claudeCodeParameters)
        .setValue(this.plugin.settings.claudeCodeParameters)
        .onChange(async (value) => {
          this.plugin.settings.claudeCodeParameters = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Copilot CLI")
      .setDesc("Show the Copilot CLI terminal launcher in the project panel.")
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.copilotEnabled)
        .onChange(async (value) => {
          this.plugin.settings.copilotEnabled = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Copilot CLI Parameters")
      .setDesc("Command-line arguments passed to copilot. Leave empty for no arguments.")
      .addText((text) => text
        .setPlaceholder(DEFAULT_SETTINGS.copilotParameters)
        .setValue(this.plugin.settings.copilotParameters)
        .onChange(async (value) => {
          this.plugin.settings.copilotParameters = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Copilot")
      .setDesc("Show the native Copilot chat launcher. Does not require the Terminal plugin.")
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.copilotChatEnabled)
        .onChange(async (value) => {
          this.plugin.settings.copilotChatEnabled = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Copilot Parameters")
      .setDesc("Arguments for native chat, for example --agent felix. ACP is enabled automatically. Empty by default, so tool permissions can be reviewed in chat.")
      .addText((text) => text
        .setPlaceholder("--agent felix")
        .setValue(this.plugin.settings.copilotChatParameters)
        .onChange(async (value) => {
          this.plugin.settings.copilotChatParameters = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Environment variables")
      .setDesc("Shared by Claude Code, Copilot CLI and Copilot chat. One NAME=value per line. Supports double quotes and $HOME or ${VARIABLE} expansion; single quotes keep values literal. Saved in plain text in the plugin's data.json.")
      .addTextArea((text) => {
        text.inputEl.rows = 5;
        text.setPlaceholder('COPILOT_HOME="$HOME/.felix/copilot"')
          .setValue(this.plugin.settings.environmentVariables)
          .onChange(async (value) => {
            this.plugin.settings.environmentVariables = value;
            await this.plugin.saveSettings();
          });
      });
  }
}
