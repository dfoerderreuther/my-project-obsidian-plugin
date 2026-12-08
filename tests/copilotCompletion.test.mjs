import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./helpers.mjs";

test("slash completion filters qualified skills and preserves text after the command", async () => {
  const { copilotCompletions } = await load("src/util/copilotCompletion.ts");
  const commands = [
    { name: "mcp", description: "MCP servers" },
    { name: "plugin:deploy", description: "Deploy a project", input: { hint: "target" } },
    { name: "plan", description: "Plan work" },
  ];
  assert.equal(copilotCompletions("/", 1, commands, []).items.length, 3);
  const result = copilotCompletions("/depoy staging", 4, commands, []);
  assert.deepEqual(Array.from(result.items, (item) => item.value), ["/plugin:deploy"]);
  assert.equal(result.end, 6);
  assert.equal(`/plugin:deploy ${"/depoy staging".slice(result.end).replace(/^ /, "")}`, "/plugin:deploy staging");
  assert.equal(copilotCompletions("Mention /plan", 13, commands, []), null);
  assert.equal(copilotCompletions("/plan instructions", 18, commands, []), null);
});

test("MCP completion lists configured servers and completes explicit subcommands", async () => {
  const { copilotCompletions } = await load("src/util/copilotCompletion.ts");
  const commands = [{ name: "mcp", description: "Manage servers" }];
  const servers = [
    { name: "Alpha", source: "user", enabled: true },
    { name: "Beta", source: "plugin", enabled: false },
  ];
  assert.deepEqual(Array.from(copilotCompletions("/mcp", 4, commands, servers).items, (item) => item.value),
    ["/mcp list", "/mcp show Alpha", "/mcp show Beta"]);
  const result = copilotCompletions("/mcp disable be", 15, commands, servers);
  assert.equal(result.items[0].value, "/mcp disable Beta");
  assert.match(result.items[0].description, /Disabled/);
  assert.equal(copilotCompletions("/mcp list ", 10, commands, servers), null);
  assert.equal(copilotCompletions("/mcp show Alpha ", 16, commands, servers), null);
});

test("MCP discovery uses shared environment and returns no server credentials", async () => {
  const { listCopilotMcpServers } = await load("src/services/copilotCatalog.ts", { child_process: {
    execFile(shell, args, options, callback) {
      assert.equal(options.cwd, "/projects/example");
      assert.ok(options.signal instanceof AbortSignal);
      assert.ok(args[2].includes('exec copilot mcp list --json'));
      assert.ok(args[2].includes('"${HOME}"'));
      callback(null, JSON.stringify({ mcpServers: {
        beta: { source: "plugin", enabled: false, headers: { Authorization: "secret" } },
        alpha: { source: "user", enabled: true, env: { TOKEN: "secret" } },
      } }));
    },
  } });
  const servers = await listCopilotMcpServers("/projects/example", 'COPILOT_HOME="$HOME/.felix/copilot"', new AbortController().signal);
  assert.deepEqual(JSON.parse(JSON.stringify(servers)), [
    { name: "alpha", source: "user", enabled: true },
    { name: "beta", source: "plugin", enabled: false },
  ]);
});

test("MCP discovery reports malformed catalogs and hides failed launch commands", async () => {
  for (const response of [{ mcpServers: [] }, { mcpServers: { broken: null } }, null]) {
    const { listCopilotMcpServers } = await load("src/services/copilotCatalog.ts", { child_process: {
      execFile(shell, args, options, callback) {
        if (response === null) callback(new Error("Command failed: export TOKEN=secret"));
        else callback(null, JSON.stringify(response));
      },
    } });
    await assert.rejects(listCopilotMcpServers("/projects/example", "", new AbortController().signal), (error) =>
      !error.message.includes("secret") && /Copilot|MCP/.test(error.message));
  }
});
