import { execFile } from "child_process";
import { environmentExports } from "../util/environment";

export interface CopilotMcpServer {
  name: string;
  source: string;
  enabled: boolean;
}

export function listCopilotMcpServers(
  cwd: string, environmentVariables: string, signal: AbortSignal,
): Promise<CopilotMcpServer[]> {
  const exports = environmentExports(environmentVariables);
  const shell = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
  const command = `export PATH="$HOME/.local/bin:$PATH"; ${exports}exec copilot mcp list --json`;
  return new Promise((resolve, reject) => {
    execFile(shell, ["-l", "-c", command], {
      cwd, signal, timeout: 30000, maxBuffer: 2 * 1024 * 1024, encoding: "utf8",
    }, (error, stdout) => {
      if (error) {
        reject(new Error("Could not list MCP servers. Check your Copilot CLI installation and configuration."));
        return;
      }
      try {
        const data: unknown = JSON.parse(stdout);
        if (!data || typeof data !== "object" || !("mcpServers" in data) ||
            !data.mcpServers || typeof data.mcpServers !== "object" || Array.isArray(data.mcpServers)) {
          throw new Error("Invalid MCP catalog");
        }
        const servers = Object.entries(data.mcpServers).map(([name, value]) => {
          if (!value || typeof value !== "object") throw new Error("Invalid MCP server");
          const server = value as Record<string, unknown>;
          return {
            name,
            source: typeof server.source === "string" ? server.source : "Configured",
            enabled: server.enabled !== false,
          };
        });
        resolve(servers.sort((a, b) => a.name.localeCompare(b.name)));
      } catch {
        reject(new Error("Copilot returned an unsupported MCP catalog. Update Copilot CLI and try again."));
      }
    });
  });
}
