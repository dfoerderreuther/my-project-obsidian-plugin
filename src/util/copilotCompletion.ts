import type { AvailableCommand, SessionConfigOption } from "@agentclientprotocol/sdk";
import type { CopilotMcpServer } from "../services/copilotCatalog";

export interface CopilotCompletion {
  value: string;
  label: string;
  description: string;
}

export interface CopilotCompletions {
  kind: "command" | "mcp";
  end: number;
  items: CopilotCompletion[];
}

export function copilotCompletions(
  text: string, cursor: number, commands: readonly AvailableCommand[], servers: readonly CopilotMcpServer[],
): CopilotCompletions | null {
  const prefix = text.slice(0, cursor);
  const remaining = text.slice(cursor);
  const end = cursor + (remaining.search(/\s/) < 0 ? remaining.length : remaining.search(/\s/));
  const mcp = prefix.match(/^\/mcp(?:\s+(show|enable|disable))?(?:\s+([^\s]*))?$/i);
  if (mcp && commands.some((command) => command.name === "mcp")) {
    const action = mcp[1]?.toLowerCase() ?? "show";
    const query = (mcp[2] ?? "").toLowerCase();
    const items = servers.filter((server) => server.name.toLowerCase().includes(query)).map((server) => ({
      value: `/mcp ${action} ${server.name}`,
      label: server.name,
      description: `${server.source}, ${server.enabled ? "Enabled" : "Disabled"}`,
    }));
    if (!mcp[1] && "list".startsWith(query)) {
      items.unshift({ value: "/mcp list", label: "/mcp list", description: "List all configured MCP servers" });
    }
    return { kind: "mcp", end, items };
  }
  const command = prefix.match(/^\/([^\s]*)$/);
  if (!command) return null;
  const query = command[1].toLowerCase();
  const items = commands.filter((item) => item.name.toLowerCase().includes(query)).map((item) => ({
    value: `/${item.name}`,
    label: `/${item.name}`,
    description: [item.description, item.input?.hint].filter(Boolean).join(" "),
  }));
  return { kind: "command", end, items };
}

export function copilotModelOption(options: readonly SessionConfigOption[]) {
  return options.find((option) => option.type === "select" && (option.category === "model" || option.id === "model"));
}
