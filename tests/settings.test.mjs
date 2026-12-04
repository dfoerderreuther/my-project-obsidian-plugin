import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

class Element {
  children = [];
  empty() { this.children = []; }
  addClass() {}
  setAttribute() {}
  addEventListener() {}
  appendChild(child) { this.children.push(child); return child; }
  createEl(tag, options = {}) {
    if (typeof options === "string") options = { cls: options };
    return this.appendChild(Object.assign(new Element(), { tag, ...options }));
  }
  createDiv(options) { return this.createEl("div", options); }
  createSpan(options) { return this.createEl("span", options); }
}

class Setting {
  constructor(container) { container.children.push(this); }
  setName(name) { this.name = name; return this; }
  setDesc() { return this; }
  addToggle(callback) { return this.addText(callback); }
  addTextArea(callback) { return this.addText(callback); }
  addText(callback) {
    callback(this.control);
    return this;
  }
  control = {
    inputEl: {},
    setValue: (value) => { this.value = value; return this.control; },
    setPlaceholder: () => this.control,
    onChange: (callback) => { this.change = callback; return this.control; },
  };
}

const obsidian = {
  Plugin: class {
    registerView(type, factory) { this.viewFactory = factory; }
    addSettingTab(tab) { this.tab = tab; }
    addRibbonIcon() {}
    addCommand() {}
    addStatusBarItem() { return new Element(); }
    registerEvent() {}
  },
  PluginSettingTab: class { containerEl = new Element(); },
  ItemView: class {},
  Modal: class {},
  Notice: class {
    constructor(message) { obsidian.notices.push(message); }
  },
  notices: [],
  Setting,
  addIcon() {},
};

async function load(entry) {
  const { outputFiles } = await build({
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["obsidian", "electron"],
    write: false,
  });
  const module = { exports: {} };
  const require = createRequire(import.meta.url);
  vm.runInNewContext(outputFiles[0].text, {
    module,
    exports: module.exports,
    require: (id) => id === "obsidian" ? obsidian : require(id),
    document: { createElementNS: () => new Element() },
    sleep: async () => {},
    console,
  });
  return module.exports;
}

test("settings load defaults, save all controls, and survive a reload", async () => {
  const { default: Plugin } = await load("src/main.ts");
  let stored = null;
  async function start() {
    const plugin = new Plugin();
    plugin.app = { workspace: { on() {}, getLeavesOfType: () => [] } };
    plugin.loadData = async () => stored;
    plugin.saveData = async (settings) => { stored = structuredClone(settings); };
    await plugin.onload();
    plugin.tab.display();
    return plugin;
  }
  const plugin = await start();
  assert.equal(plugin.tab.containerEl.children[0].text, "My Project Panel");
  const controls = plugin.tab.containerEl.children.slice(1);
  assert.deepEqual(controls.map((control) => control.value),
    [true, "--permission-mode auto", true, "--yolo", ""]);
  const view = plugin.viewFactory({});
  let refreshes = 0;
  view.refreshSettings = () => { refreshes++; };
  plugin.app.workspace.getLeavesOfType = () => [{ view }];
  const values = [false, '--model "custom model"', false, "", "SHARED_VALUE=example"];
  for (const [index, control] of controls.entries()) await control.change(values[index]);
  assert.equal(refreshes, 5);
  assert.equal(view.settings, plugin.settings);
  const reloaded = await start();
  assert.deepEqual(reloaded.tab.containerEl.children.slice(1).map((control) => control.value), values);

  stored = { claudeCodeEnabled: false };
  const upgraded = await start();
  assert.equal(upgraded.settings.claudeCodeEnabled, false);
  assert.equal(upgraded.settings.copilotEnabled, true);
  assert.equal(upgraded.settings.environmentVariables, "");
});

test("header hides disabled launchers independently", async () => {
  const { renderHeader } = await load("src/ui/header.ts");
  for (const claude of [false, true]) {
    for (const copilot of [false, true]) {
      const root = new Element();
      renderHeader(root, { frontmatter: { title: "Test" } }, [], {
        onReload() {},
        onSettings() {},
        onClaude: claude ? () => {} : undefined,
        onCopilot: copilot ? () => {} : undefined,
      });
      const actions = root.children.find((child) => child.cls === "mpp-actions");
      assert.equal(actions?.children.length ?? 0, Number(claude) + Number(copilot));
      const classes = actions?.children.map((child) => child.cls) ?? [];
      assert.equal(classes.includes("mpp-btn-claude"), claude);
      assert.equal(classes.includes("mpp-btn-copilot"), copilot);
    }
  }
});

test("launchers use custom and empty parameters in the project directory", async () => {
  const { openClaudeCode, openCopilotCli, openTerminalIn } = await load("src/services/terminal.ts");
  const states = [];
  const leaf = {
    tabHeaderInnerTitleEl: {},
    async setViewState(state) { states.push(state); },
  };
  const app = {
    plugins: { plugins: { terminal: {} }, enabledPlugins: new Set(["terminal"]) },
    workspace: { getLeavesOfType: () => [], getLeaf: () => leaf, revealLeaf() {} },
  };
  const project = { absDir: "/projects/example", frontmatter: { title: "Example" } };
  const environment = "SHARED_VALUE=hello world";
  await openClaudeCode(app, project, '--model "custom model"', environment);
  await openCopilotCli(app, project, "", environment);
  await openTerminalIn(app, project.absDir, "Terminal");
  const terminalStates = states.map((state) => Object.values(state.state)[0]);
  assert.ok(terminalStates.every((state) => state.cwd === project.absDir));
  assert.ok(terminalStates[0].profile.args[2].includes('claude --model "custom model";'));
  assert.ok(terminalStates[1].profile.args[2].includes("copilot; exec zsh -l"));
  for (const state of terminalStates.slice(0, 2)) {
    assert.ok(state.profile.args[2].includes("export SHARED_VALUE='hello world';"));
  }
  assert.deepEqual(Array.from(terminalStates[2].profile.args), ["-l"]);
  for (const launch of [openClaudeCode, openCopilotCli]) {
    await launch(app, project, "", "INVALID-NAME=value");
    assert.equal(states.length, 3);
    assert.match(obsidian.notices.at(-1), /Invalid environment variable on line 1/);
  }

  await openCopilotCli(app, project, "--agent felix", 'COPILOT_HOME="$HOME/.felix/copilot"');
  const command = Object.values(states.at(-1).state)[0].profile.args[2];
  const output = execFileSync("/bin/zsh", [
    "-f", "-c",
    `copilot() { printf '%s\\n%s\\n' "$COPILOT_HOME" "$*"; }; ${command.replace(/; exec zsh -l$/, "")}`,
  ], { encoding: "utf8", env: { HOME: "/tmp/example home", PATH: "/usr/bin:/bin" } });
  assert.ok(output.endsWith("/tmp/example home/.felix/copilot\n--agent felix\n"));
});

test("environment values preserve literal shell characters and reject malformed entries", async () => {
  const { environmentExports } = await load("src/util/environment.ts");
  const value = " space='quoted';$(printf unexpected >&2)`printf unexpected >&2` ";
  const command = environmentExports(`# comment\r\n\r\nVALUE=${value}\r\nEMPTY=`);
  const output = execFileSync("/bin/sh", [
    "-c", `${command}printf '%s\\n%s' "$VALUE" "$EMPTY"`,
  ], { encoding: "utf8", env: {} });
  assert.equal(output, `${value}\n`);
  assert.equal(environmentExports(" \n# comment"), "");
  for (const input of ["MISSING", "1INVALID=value", "BAD-NAME=value", "OK=value\nINVALID", "NUL=\0", 'UNCLOSED="value']) {
    assert.throws(() => environmentExports(input), /Invalid environment variable on line/);
  }
});

test("environment values expand variables with shell-style surrounding quotes", async () => {
  const { environmentExports } = await load("src/util/environment.ts");
  const command = environmentExports([
    'COPILOT_HOME="$HOME/.felix/copilot"',
    "AGENTS=${COPILOT_HOME}/agents",
    "LITERAL='$HOME'",
    'ESCAPED="\\$HOME"',
    'UNSET="$MISSING"',
    'QUOTES="say \\"hello\\""',
  ].join("\n"));
  const output = execFileSync("/bin/sh", [
    "-c", `${command}printf '%s\\n' "$COPILOT_HOME" "$AGENTS" "$LITERAL" "$ESCAPED" "$UNSET" "$QUOTES"`,
  ], { encoding: "utf8", env: { HOME: "/tmp/example home's directory" } });
  assert.equal(output, [
    "/tmp/example home's directory/.felix/copilot",
    "/tmp/example home's directory/.felix/copilot/agents",
    "$HOME", "$HOME", "", 'say "hello"', "",
  ].join("\n"));
});
