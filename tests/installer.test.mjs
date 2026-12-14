import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, readdirSync, chmodSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const source = readFileSync(new URL("../install.sh", import.meta.url), "utf8");
const functions = source.replace(/\nmain "\$@"\s*$/, "\n");
const macOnly = { skip: process.platform !== "darwin" };
const ids = ["terminal", "my-project-panel"];

function fixture(t, panelVersion = "1.1.0") {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "panel-installer-test-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const vault = path.join(root, "My Vault with spaces");
  const fixtures = path.join(root, "fixtures");
  const bin = path.join(root, "bin");
  for (const dir of [vault, fixtures, bin, path.join(root, "home")]) mkdirSync(dir);
  mkdirSync(path.join(fixtures, "Obsidian.app/Contents"), { recursive: true });
  writeFileSync(path.join(fixtures, "Obsidian.app/Contents/Info.plist"), `<?xml version="1.0"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>md.obsidian</string>
<key>CFBundleShortVersionString</key><string>1.15.1</string>
</dict></plist>`);
  for (const id of ids) {
    const dir = path.join(fixtures, id);
    mkdirSync(dir);
    writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({
      id, name: id, minAppVersion: "1.4.11", version: id === "terminal" ? "3.30.1" : panelVersion,
    }));
    writeFileSync(path.join(dir, "main.js"), "module.exports = class Plugin {};\n");
    writeFileSync(path.join(dir, "styles.css"), ".plugin { color: inherit; }\n");
  }
  const zip = spawnSync("/usr/bin/zip", ["-qr", "panel.zip", "my-project-panel"], { cwd: fixtures });
  assert.equal(zip.status, 0, zip.stderr?.toString());
  const release = (tag) => ({
    tag_name: tag, draft: false, prerelease: false,
    assets: [{
      name: "my-project-panel.zip", state: "uploaded",
      browser_download_url: `https://github.com/dfoerderreuther/my-project-obsidian-plugin/releases/download/${tag}/my-project-panel.zip`,
    }],
  });
  writeFileSync(path.join(fixtures, "release.json"), JSON.stringify(release(`v${panelVersion}`)));
  const mock = (name, body) => writeFileSync(path.join(bin, name), `#!/bin/bash\nset -eu\n${body}\n`, { mode: 0o755 });
  mock("curl", `
url="" destination=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    https://*) url=$1 ;;
    -o) shift; destination=$1 ;;
  esac
  shift
done
printf '%s\\n' "$url" >> "$TEST_ROOT/download-urls"
if [ -n "\${FAIL_DOWNLOAD:-}" ] && [[ "$url" == *"$FAIL_DOWNLOAD"* ]]; then exit 22; fi
case "$url" in
  https://api.github.com/repos/dfoerderreuther/my-project-obsidian-plugin/releases/latest)
    cp "$FIXTURES/release.json" "$destination"
    if [ -f "$FIXTURES/release-next.json" ]; then
      mv "$FIXTURES/release-next.json" "$FIXTURES/release.json"
    fi
    ;;
  */my-project-panel.zip) cp "$FIXTURES/panel.zip" "$destination" ;;
  */3.30.1/*) cp "$FIXTURES/terminal/\${url##*/}" "$destination" ;;
  */Obsidian-1.15.1.dmg) printf dmg > "$destination" ;;
  *) printf 'Unexpected download: %s\\n' "$url" >&2; exit 1 ;;
esac`);
  mock("open", 'printf "%s\\n" "$@" > "$TEST_ROOT/open-args"');
  mock("codesign", ":");
  mock("spctl", ":");
  mock("hdiutil", `
if [ "$1" = attach ]; then
  while [ "$1" != -mountpoint ]; do shift; done
  mkdir -p "$2/Obsidian.app/Contents"
  printf app > "$2/Obsidian.app/Contents/runtime"
  cp "$FIXTURES/Obsidian.app/Contents/Info.plist" "$2/Obsidian.app/Contents/Info.plist"
fi`);
  mock("ditto", 'cp -R "$1" "$2"');
  const env = {
    ...process.env, HOME: path.join(root, "home"), PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    TEST_ROOT: root, FIXTURES: fixtures, TEST_VAULT: vault,
  };
  const prelude = `${functions}
trap 'cleanup $?' EXIT
work=$(mktemp -d "$TEST_ROOT/work.XXXXXX")
prepare_json
vault=$TEST_VAULT
python="/example/Python 3/bin/python3"
activate=yes
`;
  return {
    root, vault, fixtures, env, release,
    repack() {
      rmSync(path.join(fixtures, "panel.zip"));
      const result = spawnSync("/usr/bin/zip", ["-qr", "panel.zip", "my-project-panel"], { cwd: fixtures });
      assert.equal(result.status, 0, result.stderr?.toString());
    },
    run(body, extraEnv = {}) {
      return spawnSync("/bin/bash", ["-c", prelude + body], {
        env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 30000,
      });
    },
    seed() {
      mkdirSync(path.join(root, "home/Library/Application Support/obsidian"), { recursive: true });
      writeFileSync(path.join(root, "home/Library/Application Support/obsidian/obsidian.json"), JSON.stringify({
        theme: "system", vaults: { other: { path: "/other/vault", ts: 1, open: false } },
      }));
      mkdirSync(path.join(vault, ".obsidian/plugins/other-plugin"), { recursive: true });
      writeFileSync(path.join(vault, "A note.md"), "Keep my note.\n");
      writeFileSync(path.join(vault, ".obsidian/app.json"), '{ "unrelated": true }\n');
      writeFileSync(path.join(vault, ".obsidian/community-plugins.json"), '[ "other-plugin" ]\n');
      for (const id of ids) {
        const dir = path.join(vault, ".obsidian/plugins", id);
        mkdirSync(dir);
        writeFileSync(path.join(dir, "main.js"), `old ${id}\n`);
        writeFileSync(path.join(dir, "data.json"), '{ "custom": "keep exactly" }\n');
      }
    },
    read(relative) { return readFileSync(path.join(vault, relative), "utf8"); },
  };
}

test("reinstallation enables each plugin once and preserves notes and settings", macOnly, (t) => {
  const f = fixture(t);
  f.seed();
  for (let i = 0; i < 2; i++) {
    const result = f.run("stage_plugins\ninstall_plugins");
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(f.read(".obsidian/community-plugins.json")), ["other-plugin", ...ids]);
    for (const id of ids) {
      assert.match(f.read(`.obsidian/plugins/${id}/main.js`), /module.exports/);
      assert.equal(f.read(`.obsidian/plugins/${id}/data.json`), '{ "custom": "keep exactly" }\n');
    }
    assert.equal(f.read("A note.md"), "Keep my note.\n");
    assert.equal(f.read(".obsidian/app.json"), '{ "unrelated": true }\n');
    assert.ok(existsSync(path.join(f.vault, ".obsidian/plugins/other-plugin")));
    assert.ok(!readdirSync(path.join(f.vault, ".obsidian")).some(name => name.startsWith(".my-project-install")));
    const registry = JSON.parse(readFileSync(path.join(f.root, "home/Library/Application Support/obsidian/obsidian.json"), "utf8"));
    assert.equal(registry.theme, "system");
    assert.deepEqual(registry.vaults.other, { path: "/other/vault", ts: 1, open: false });
    assert.equal(Object.values(registry.vaults).filter(vault => vault.path === f.vault).length, 1);
  }
});

test("declining activation preserves its exact bytes and creates no activation file for a new vault", macOnly, (t) => {
  const f = fixture(t);
  f.seed();
  const existing = f.run("activate=no\nstage_plugins\ninstall_plugins");
  assert.equal(existing.status, 0, existing.stderr);
  assert.equal(f.read(".obsidian/community-plugins.json"), '[ "other-plugin" ]\n');
  rmSync(path.join(f.vault, ".obsidian/community-plugins.json"));
  const fresh = f.run("activate=no\nstage_plugins\ninstall_plugins");
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.ok(!existsSync(path.join(f.vault, ".obsidian/community-plugins.json")));
});

test("vault registration reuses an existing macOS path alias without altering its ID or settings", macOnly, (t) => {
  const f = fixture(t);
  f.seed();
  const registry = path.join(f.root, "home/Library/Application Support/obsidian/obsidian.json");
  const existing = { vaults: { saved: { path: f.vault.replace(/^\/private\/var\//, "/var/"), ts: 1, open: false } } };
  writeFileSync(registry, JSON.stringify(existing));
  const result = f.run("stage_plugins\ninstall_plugins");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(registry, "utf8")), existing);
});

test("new Terminal profile uses the detected Python path", macOnly, (t) => {
  const f = fixture(t);
  const result = f.run("stage_plugins\ninstall_plugins");
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(f.read(".obsidian/plugins/terminal/data.json"));
  assert.equal(data.profiles.darwinIntegratedDefault.pythonExecutable, "/example/Python 3/bin/python3");
  assert.equal(data.profiles.darwinIntegratedDefault.executable, "/bin/zsh");
});

test("declining a missing Python prerequisite fails before installing plugins or changing the registry", macOnly, (t) => {
  const f = fixture(t);
  f.seed();
  const registry = path.join(f.root, "home/Library/Application Support/obsidian/obsidian.json");
  const original = readFileSync(registry, "utf8");
  const result = f.run(`
find_python() { :; }
confirm() { return 1; }
prepare_python
install_plugins`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Install Python 3.9\+/);
  for (const id of ids) assert.equal(f.read(`.obsidian/plugins/${id}/main.js`), `old ${id}\n`);
  assert.equal(readFileSync(registry, "utf8"), original);
});

test("download and manifest failures do not replace installed plugins", macOnly, (t) => {
  const f = fixture(t);
  f.seed();
  const failed = f.run("stage_plugins\ninstall_plugins", { FAIL_DOWNLOAD: "manifest.json" });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Download failed/);
  writeFileSync(path.join(f.fixtures, "terminal/manifest.json"), '{"id":"wrong"}');
  const invalid = f.run("stage_plugins\ninstall_plugins");
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /Unexpected plugin manifest/);
  for (const id of ids) assert.equal(f.read(`.obsidian/plugins/${id}/main.js`), `old ${id}\n`);
});

for (const version of ["1.1.0", "1.2.0"]) {
  test(`latest stable ${version} is resolved once, installed, and reported`, macOnly, async (t) => {
    const f = fixture(t, version);
    writeFileSync(path.join(f.fixtures, "release-next.json"), JSON.stringify(f.release("v9.0.0")));
    const result = await interactive(f, [
      ["Press Return once", ""], ["existing vault [1]", "1"],
      ["Vault folder path", f.vault], ["enabled plugins in this vault? [Y/n]", "y"],
    ]);
    assert.equal(result.status, 0, result.output);
    assert.ok(result.output.includes(`Installed Terminal 3.30.1 and My Project Panel ${version} in `));
    assert.equal(JSON.parse(f.read(".obsidian/plugins/my-project-panel/manifest.json")).version, version);
    const urls = readFileSync(path.join(f.root, "download-urls"), "utf8").trim().split("\n");
    assert.equal(urls.filter(url => url.endsWith("/releases/latest")).length, 1);
    assert.ok(urls.includes(`https://github.com/dfoerderreuther/my-project-obsidian-plugin/releases/download/v${version}/my-project-panel.zip`));
    assert.ok(!urls.some(url => url.includes("v9.0.0")));
  });
}

test("a later invocation discovers the current release again", macOnly, (t) => {
  const f = fixture(t);
  assert.equal(f.run("stage_plugins").status, 0);
  writeFileSync(path.join(f.fixtures, "release.json"), JSON.stringify(f.release("v1.2.0")));
  const result = f.run("stage_plugins");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unexpected plugin manifest/);
  const urls = readFileSync(path.join(f.root, "download-urls"), "utf8");
  assert.equal(urls.split("\n").filter(url => url.endsWith("/releases/latest")).length, 2);
  assert.match(urls, /download\/v1\.2\.0\/my-project-panel\.zip/);
});

for (const problem of ["version mismatch", "wrong plugin ID", "missing runtime file"]) {
  test(`selected panel release rejects ${problem} and preserves installed files`, macOnly, (t) => {
    const f = fixture(t);
    f.seed();
    const manifestPath = path.join(f.fixtures, "my-project-panel/manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (problem === "version mismatch") manifest.version = "1.0.0";
    if (problem === "wrong plugin ID") manifest.id = "wrong";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    if (problem === "missing runtime file") rmSync(path.join(f.fixtures, "my-project-panel/main.js"));
    f.repack();
    const result = f.run("stage_plugins\ninstall_plugins");
    assert.notEqual(result.status, 0);
    if (problem !== "missing runtime file") assert.match(result.stderr, /Unexpected plugin manifest/);
    for (const id of ids) assert.equal(f.read(`.obsidian/plugins/${id}/main.js`), `old ${id}\n`);
    assert.equal(f.read(".obsidian/community-plugins.json"), '[ "other-plugin" ]\n');
    assert.doesNotMatch(result.stdout, /Installed Terminal/);
  });
}

for (const problem of ["discovery failure", "missing asset", "draft", "prerelease", "asset download failure"]) {
  test(`latest-release ${problem} fails without fallback or replacement`, macOnly, (t) => {
    const f = fixture(t);
    f.seed();
    const release = f.release("v1.1.0");
    if (problem === "missing asset") release.assets = [];
    if (problem === "draft") release.draft = true;
    if (problem === "prerelease") release.prerelease = true;
    writeFileSync(path.join(f.fixtures, "release.json"), JSON.stringify(release));
    const result = f.run("stage_plugins\ninstall_plugins", {
      FAIL_DOWNLOAD: problem === "discovery failure" ? "/releases/latest" :
        problem === "asset download failure" ? "/my-project-panel.zip" : "",
    });
    assert.notEqual(result.status, 0);
    if (problem === "discovery failure") assert.match(result.stderr, /Cannot discover.*HTTP 403\/429/);
    if (problem === "missing asset") assert.match(result.stderr, /no uploaded my-project-panel.zip asset/);
    if (problem === "draft" || problem === "prerelease") assert.match(result.stderr, /not a valid published stable version/);
    if (problem === "asset download failure") assert.match(result.stderr, /Download failed/);
    for (const id of ids) assert.equal(f.read(`.obsidian/plugins/${id}/main.js`), `old ${id}\n`);
    assert.equal(f.read(".obsidian/community-plugins.json"), '[ "other-plugin" ]\n');
    assert.doesNotMatch(readFileSync(path.join(f.root, "download-urls"), "utf8"), /v1\.0\.0/);
    assert.doesNotMatch(result.stdout, /Installed Terminal/);
  });
}

test("late replacement failure rolls both plugin directories back", macOnly, (t) => {
  const f = fixture(t);
  f.seed();
  const result = f.run(`
stage_plugins
mv() {
  case "$1" in */new/plugins/my-project-panel) return 1 ;; esac
  command mv "$@"
}
install_plugins`);
  assert.notEqual(result.status, 0);
  for (const id of ids) {
    assert.equal(f.read(`.obsidian/plugins/${id}/main.js`), `old ${id}\n`);
    assert.equal(f.read(`.obsidian/plugins/${id}/data.json`), '{ "custom": "keep exactly" }\n');
  }
  assert.equal(f.read(".obsidian/community-plugins.json"), '[ "other-plugin" ]\n');
});

test("registry replacement failure restores plugins, activation settings, and the original registry", macOnly, (t) => {
  const f = fixture(t);
  f.seed();
  const registry = path.join(f.root, "home/Library/Application Support/obsidian/obsidian.json");
  const original = readFileSync(registry, "utf8");
  const result = f.run(`
stage_plugins
mv() {
  case "$1" in */.my-project-register.*/new.json) return 1 ;; esac
  command mv "$@"
}
install_plugins`);
  assert.notEqual(result.status, 0);
  for (const id of ids) assert.equal(f.read(`.obsidian/plugins/${id}/main.js`), `old ${id}\n`);
  assert.equal(f.read(".obsidian/community-plugins.json"), '[ "other-plugin" ]\n');
  assert.equal(readFileSync(registry, "utf8"), original);
});

test("failed rollback removal retains the original directory in backups", macOnly, (t) => {
  const f = fixture(t);
  f.seed();
  const result = f.run(`
stage_plugins
mv() {
  case "$1" in */new/plugins/my-project-panel) return 1 ;; esac
  command mv "$@"
}
rm() {
  if [ "\${3:-}" = "$vault/.obsidian/plugins/terminal" ]; then return 1; fi
  command rm "$@"
}
install_plugins`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /automatic restore failed/);
  const config = path.join(f.vault, ".obsidian");
  const retained = readdirSync(config).filter(name => name.startsWith(".my-project-install."));
  assert.equal(retained.length, 1);
  assert.equal(readFileSync(path.join(config, retained[0], "backup/plugins/terminal/main.js"), "utf8"), "old terminal\n");
  assert.equal(f.read(".obsidian/plugins/my-project-panel/main.js"), "old my-project-panel\n");
  assert.ok(!existsSync(path.join(config, "plugins/terminal/terminal")));
});

test("non-file runtime destinations fail before replacing either plugin", macOnly, (t) => {
  const f = fixture(t);
  f.seed();
  rmSync(path.join(f.vault, ".obsidian/plugins/terminal/main.js"));
  mkdirSync(path.join(f.vault, ".obsidian/plugins/terminal/main.js"));
  const result = f.run("stage_plugins\ninstall_plugins");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /runtime destination is not a regular file/);
  assert.equal(f.read(".obsidian/plugins/my-project-panel/main.js"), "old my-project-panel\n");
  assert.deepEqual(readdirSync(path.join(f.vault, ".obsidian/plugins/terminal/main.js")), []);
});

test("activation updates preserve existing file permissions", macOnly, (t) => {
  const f = fixture(t);
  f.seed();
  const activation = path.join(f.vault, ".obsidian/community-plugins.json");
  chmodSync(activation, 0o600);
  const result = f.run("stage_plugins\ninstall_plugins");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(statSync(activation).mode & 0o777, 0o600);
});

test("malformed activation settings fail without replacing plugins", macOnly, (t) => {
  const f = fixture(t);
  f.seed();
  writeFileSync(path.join(f.vault, ".obsidian/community-plugins.json"), '{"unexpected":true}');
  const invalid = f.run("stage_plugins\ninstall_plugins");
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /array of plugin IDs/);
  for (const id of ids) assert.equal(f.read(`.obsidian/plugins/${id}/main.js`), `old ${id}\n`);
});

test("unwritable vault configuration fails clearly and preserves the installation", {
  skip: process.platform !== "darwin" || process.getuid() === 0,
}, (t) => {
  const f = fixture(t);
  f.seed();
  const config = path.join(f.vault, ".obsidian");
  chmodSync(config, 0o555);
  try {
    const result = f.run("stage_plugins\ninstall_plugins");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Cannot lock/);
    for (const id of ids) assert.equal(f.read(`.obsidian/plugins/${id}/main.js`), `old ${id}\n`);
  } finally {
    chmodSync(config, 0o755);
  }
});

async function interactive(f, answers, extra = "") {
  const script = `${functions}
find_obsidian() { printf '%s\\n' "$FIXTURES/Obsidian.app"; }
prepare_python() { python="/example/python3"; }
pgrep() { return 1; }
${extra}
main
`;
  const child = spawn("/bin/bash", [
    "-c", 'cat | /usr/bin/script -q /dev/null /bin/bash -c "$1"', "installer-tty", script,
  ], { env: f.env });
  let output = "";
  let index = 0;
  let inputClosed = false;
  const timeout = setTimeout(() => {
    child.stdin.destroy();
    child.kill("SIGTERM");
  }, 30000);
  const receive = (chunk) => {
    output += chunk;
    if (index < answers.length && output.includes(answers[index][0])) {
      child.stdin.write(`${answers[index++][1]}\n`);
    }
    if (!inputClosed && (output.includes("Error:") || (index === answers.length && output.includes("Downloading ")))) {
      inputClosed = true;
      child.stdin.end();
    }
  };
  child.stdout.on("data", receive);
  child.stderr.on("data", receive);
  const status = await new Promise((resolve, reject) => {
    child.stdin.on("error", reject);
    child.on("error", reject);
    child.on("close", resolve);
  });
  clearTimeout(timeout);
  return { status, output };
}

test("bash -c prompts use the TTY, reuse Obsidian, and open an existing vault with spaces", macOnly, async (t) => {
  const f = fixture(t);
  f.seed();
  const result = await interactive(f, [
    ["Press Return once", ""], ["existing vault [1]", "1"],
    ["Vault folder path", f.vault], ["enabled plugins in this vault?", "y"],
  ]);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /Reusing Obsidian/);
  assert.match(result.output, /neither CLI was installed/);
  assert.ok(!existsSync(path.join(f.root, "home/Applications")));
  assert.match(readFileSync(path.join(f.root, "open-args"), "utf8"), /My%20Vault%20with%20spaces/);
});

for (const answer of ["", "y", "Y", "yes", "YES", "n", "N", "unexpected"]) {
  test(`activation answer ${JSON.stringify(answer)} uses the expected activation path`, macOnly, async (t) => {
    const f = fixture(t);
    f.seed();
    const before = f.read(".obsidian/community-plugins.json");
    const result = await interactive(f, [
      ["Press Return once", ""], ["existing vault [1]", "1"],
      ["Vault folder path", f.vault], ["enabled plugins in this vault? [Y/n]", answer],
    ]);
    assert.equal(result.status, 0, result.output);
    assert.ok(result.output.includes("Add Terminal and My Project Panel to the enabled plugins in this vault? [Y/n]"));
    assert.match(result.output, /Community plugins execute code with your account permissions/);
    if (["", "y", "Y", "yes", "YES"].includes(answer)) {
      assert.deepEqual(JSON.parse(f.read(".obsidian/community-plugins.json")), ["other-plugin", ...ids]);
      assert.match(result.output, /Both plugins are in the enabled list/);
    } else {
      assert.equal(f.read(".obsidian/community-plugins.json"), before);
      assert.match(result.output, /Activation settings were left unchanged/);
      assert.match(result.output, /enable Terminal and My Project Panel/);
    }
  });
}

test("an unreadable activation answer remains an error", macOnly, (t) => {
  const f = fixture(t);
  f.seed();
  const result = f.run(`
exec 3<>/dev/null
prompt "Add Terminal and My Project Panel to the enabled plugins in this vault? [Y/n] "
install_plugins`);
  assert.notEqual(result.status, 0, result.stderr);
  assert.match(result.stderr, /No answer received/);
  assert.equal(f.read(".obsidian/community-plugins.json"), '[ "other-plugin" ]\n');
  assert.equal(f.read(".obsidian/plugins/terminal/main.js"), "old terminal\n");
});

test("other confirmation prompts still default to No", macOnly, (t) => {
  const f = fixture(t);
  const result = f.run(`
prompt() { printf '%s\\n' "$1"; answer=""; }
if confirm "Install Python?"; then
  fail "Unexpected acceptance of an empty answer"
fi`);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Install Python\? \[y\/N\]/);
});

test("bash -c creates a new vault, installs an absent app, and respects declined activation", macOnly, async (t) => {
  const f = fixture(t);
  const newVault = path.join(f.root, "New Vault");
  const result = await interactive(f, [
    ["Press Return once", ""], ["existing vault [1]", "2"],
    ["Vault folder path", newVault], ["enabled plugins in this vault?", "n"],
  ], "find_obsidian() { :; }");
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /Activation settings were left unchanged/);
  assert.ok(existsSync(path.join(f.root, "home/Applications/Obsidian.app/Contents/runtime")));
  assert.ok(existsSync(path.join(newVault, ".obsidian/plugins/my-project-panel/main.js")));
  assert.ok(!existsSync(path.join(newVault, ".obsidian/community-plugins.json")));
  const registry = JSON.parse(readFileSync(path.join(f.root, "home/Library/Application Support/obsidian/obsidian.json"), "utf8"));
  assert.equal(Object.values(registry.vaults)[0].path, newVault);
});

test("new-vault selection accepts an existing empty directory with spaces", macOnly, async (t) => {
  const f = fixture(t);
  assert.deepEqual(readdirSync(f.vault), []);
  const result = await interactive(f, [
    ["Press Return once", ""], ["existing vault [1]", "2"],
    ["Vault folder path", f.vault], ["enabled plugins in this vault?", "n"],
  ]);
  assert.equal(result.status, 0, result.output);
  assert.doesNotMatch(result.output, /already exists/);
  assert.ok(existsSync(path.join(f.vault, ".obsidian/plugins/my-project-panel/main.js")));
});

for (const [label, entry, directory] of [
  ["regular file", "Keep.md", false],
  ["subdirectory", "Keep folder", true],
  ["hidden entry", ".DS_Store", false],
  ["newline-only filename", "\n", false],
]) {
  test(`new-vault selection rejects a directory containing a ${label} without changing it`, macOnly, async (t) => {
    const f = fixture(t);
    const target = path.join(f.vault, entry);
    if (directory) mkdirSync(target);
    else writeFileSync(target, "Keep exactly.\n");
    const result = await interactive(f, [
      ["Press Return once", ""], ["existing vault [1]", "2"], ["Vault folder path", f.vault],
    ]);
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.output, /directory is not empty/);
    assert.match(result.output, /existing vault \[1\]/);
    assert.deepEqual(readdirSync(f.vault), [entry]);
    if (directory) assert.deepEqual(readdirSync(target), []);
    else assert.equal(readFileSync(target, "utf8"), "Keep exactly.\n");
    assert.ok(!existsSync(path.join(f.vault, ".obsidian")));
    assert.doesNotMatch(result.output, /Downloading |Installed Terminal/);
  });
}

test("new-vault selection rejects an existing file without changing it", macOnly, async (t) => {
  const f = fixture(t);
  const target = path.join(f.root, "Existing File");
  writeFileSync(target, "Preserve this file.\n");
  const result = await interactive(f, [
    ["Press Return once", ""], ["existing vault [1]", "2"], ["Vault folder path", target],
  ]);
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /destination must be a directory/);
  assert.equal(readFileSync(target, "utf8"), "Preserve this file.\n");
  assert.doesNotMatch(result.output, /Downloading |Installed Terminal/);
});

test("new-vault selection reports unwritable empty directories and directory-creation failures", {
  skip: process.platform !== "darwin" || process.getuid() === 0,
}, async (t) => {
  const f = fixture(t);
  chmodSync(f.vault, 0o555);
  try {
    for (const [target, error] of [
      [f.vault, /Vault is not writable/],
      [path.join(f.vault, "Cannot Create"), /Cannot create vault/],
    ]) {
      const result = await interactive(f, [
        ["Press Return once", ""], ["existing vault [1]", "2"], ["Vault folder path", target],
      ]);
      assert.notEqual(result.status, 0, result.output);
      assert.match(result.output, error);
      assert.deepEqual(readdirSync(f.vault), []);
      assert.doesNotMatch(result.output, /Downloading |Installed Terminal/);
    }
  } finally {
    chmodSync(f.vault, 0o755);
  }
});
