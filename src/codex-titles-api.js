import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { localizedError, message } from "./i18n.js";

const unavailable = () => localizedError(message("codex.unavailable"));
const missingExecutable = () => localizedError(message("codex.executableMissing"));
const runFile = promisify(execFile);

async function startCodex(executable, workspace) {
  const child = spawn(executable, ["app-server", "--listen", "stdio://"], {
    cwd: workspace, stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  await once(child, "spawn");
  return { child, closed };
}

async function openCodex(workspace) {
  try {
    return await startCodex("codex", workspace);
  } catch (error) {
    if (error.code !== "ENOENT") throw unavailable();
    if (process.platform !== "win32") throw missingExecutable();
  }
  // A Windows desktop install may register the app without putting its CLI on PATH.
  try {
    const { stdout } = await runFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); "
      + "Get-AppxPackage -Name 'OpenAI.Codex' | "
      + "Where-Object PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' | "
      + "Select-Object -First 1 -ExpandProperty InstallLocation",
    ], { timeout: 5000, windowsHide: true });
    const installDir = stdout.trim();
    if (isAbsolute(installDir)) return await startCodex(join(installDir, "app", "resources", "codex.exe"), workspace);
  } catch { /* Report discovery failure without including system paths or PowerShell output. */ }
  throw missingExecutable();
}

// The official Codex CLI owns its thread store. No sessions are started or resumed.
export async function withCodexTitlesApi(workspace, task) {
  const { child, closed } = await openCodex(workspace);
  const lines = createInterface({ input: child.stdout });
  let nextId = 0;
  let pending;
  const stop = () => {
    pending?.reject(unavailable());
    child.kill();
  };
  child.on("error", stop);
  child.stdin.on("error", stop);
  child.once("exit", () => pending?.reject(unavailable()));
  lines.on("line", (line) => {
    let reply;
    try { reply = JSON.parse(line); } catch { stop(); return; }
    if (!pending || reply.id !== pending.id) return;
    if (reply.error?.code === -32600 && pending.method === "thread/read"
      && reply.error.message === `thread not loaded: ${pending.threadId}`) pending.resolve({ thread: null });
    else if (reply.error || !Object.hasOwn(reply, "result")) pending.reject(unavailable());
    else pending.resolve(reply.result);
  });
  async function call(method, params) {
    const id = ++nextId;
    const timeout = setTimeout(stop, 15000);
    try {
      return await new Promise((resolve, reject) => {
        pending = { id, method, threadId: params.threadId, resolve, reject };
        child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      });
    } finally {
      clearTimeout(timeout);
      pending = null;
    }
  }
  try {
    await call("initialize", { clientInfo: { name: "chatgpt_conversation_maintenance", version: "1.0.0" } });
    child.stdin.write('{"method":"initialized"}\n');
    return await task({
      list: (params) => call("thread/list", {
        archived: false, sortKey: "updated_at", sourceKinds: ["cli", "vscode", "appServer"], modelProviders: [], useStateDbOnly: true, ...params,
      }),
      read: async (threadId) => (await call("thread/read", { threadId, includeTurns: false })).thread,
      rename: (threadId, name) => call("thread/name/set", { threadId, name }),
    });
  } finally {
    lines.close();
    child.stdin.destroy();
    child.kill();
    await closed;
  }
}
