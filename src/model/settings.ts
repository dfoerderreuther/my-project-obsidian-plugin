export interface PluginSettings {
  claudeCodeEnabled: boolean;
  claudeCodeParameters: string;
  copilotEnabled: boolean;
  copilotParameters: string;
  environmentVariables: string;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  claudeCodeEnabled: true,
  claudeCodeParameters: "--permission-mode auto",
  copilotEnabled: true,
  copilotParameters: "--yolo",
  environmentVariables: "",
};
