export interface PluginSettings {
  claudeCodeEnabled: boolean;
  claudeCodeParameters: string;
  copilotEnabled: boolean;
  copilotParameters: string;
  copilotChatEnabled: boolean;
  copilotChatParameters: string;
  environmentVariables: string;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  claudeCodeEnabled: true,
  claudeCodeParameters: "--permission-mode auto",
  copilotEnabled: true,
  copilotParameters: "--yolo",
  copilotChatEnabled: true,
  copilotChatParameters: "",
  environmentVariables: "",
};
