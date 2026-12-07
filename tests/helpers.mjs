import { createRequire } from "node:module";
import vm from "node:vm";
import { build } from "esbuild";
import { EventEmitter } from "node:events";
import { PassThrough, Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";

export function fakeAcpProcess(agent) {
  const child = new EventEmitter();
  Object.assign(child, {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, signalCode: null, killed: false,
  });
  const connection = agent.connect(acp.ndJsonStream(
    Writable.toWeb(child.stdout), Readable.toWeb(child.stdin),
  ));
  child.kill = (signal = "SIGTERM") => {
    child.killed = true;
    child.signalCode = signal;
    connection.close();
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    queueMicrotask(() => child.emit("exit", null, signal));
    return true;
  };
  return child;
}

export async function load(entry, mocks = {}, globals = {}) {
  const { outputFiles } = await build({
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    format: "cjs",
    packages: "external",
    write: false,
  });
  const module = { exports: {} };
  const require = createRequire(import.meta.url);
  vm.runInNewContext(outputFiles[0].text, {
    module, exports: module.exports,
    require: (id) => {
      if (id in mocks) return mocks[id];
      return id === "@agentclientprotocol/sdk" ? acp : require(id);
    },
    process, console, AbortController, setTimeout, clearTimeout,
    ...globals,
  });
  return module.exports;
}
