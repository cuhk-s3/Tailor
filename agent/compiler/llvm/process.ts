// Shared with the standalone compiler bundle. No Pi or third-party dependencies.
import {spawn} from "node:child_process";
import {createWriteStream} from "node:fs";
import {finished} from "node:stream/promises";

export interface Invocation {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeout?: number;
  captureLimit?: number;
  input?: string|Buffer;
  log?: string;
  group?: boolean;
}
export class CommandError extends Error {
  readonly code: number|null;
  constructor(message: string, code: number|null) {
    super(message);
    this.code = code;
  }
}
// Ninja reports compiler errors on stdout. Clang crash reports usually go to stderr.
function diagnostics(out: string, err: string) {
  const text = [err, out].filter(Boolean).join("\n");
  if (text.length <= 6000) return text;
  const head = text.slice(0, 1200), tail = text.slice(-1000);
  const middle = text.slice(head.length, -tail.length);
  const important = /error:|LLVM ERROR|assertion .*failed|Running pass .* on function|^\s*#\d\s/i;
  const excerpts = [];
  let remaining = 3600;
  for (const line of middle.split("\n")) {
    if (!important.test(line)) continue;
    const excerpt = line.slice(0, Math.min(remaining, 450));
    excerpts.push(excerpt);
    remaining -= excerpt.length + 1;
    if (remaining <= 0) break;
  }
  return [head, excerpts.join("\n"), tail].filter(Boolean).join("\n...\n");
}

export async function command(argv: string[], options: Invocation = {}) {
  const {code, out, err} = await invoke(argv, options);
  if (code !== 0)
    throw new CommandError(`${argv[0]} exited ${code}: ${diagnostics(out, err)}`, code);
  return {out, err};
}
export async function invoke(argv: string[], options: Invocation, stdout?: (data: Buffer) => void) {
  options.signal?.throwIfAborted();
  const log = options.log ? createWriteStream(options.log) : undefined;
  const flushed = log ? finished(log) : Promise.resolve();
  flushed.catch(() => {});
  let out = "", err = "", expired = false;
  const child = spawn(argv[0], argv.slice(1), {
    cwd: options.cwd,
    env: options.env,
    detached: options.group ?? false,
    stdio: ["pipe", "pipe", "pipe"]
  });
  if (log) {
    child.stdout.pipe(log, {end: false});
    child.stderr.pipe(log, {end: false});
  }
  // Keep full transcripts on disk and a bounded diagnostic tail in memory.
  if (stdout)
    child.stdout.on("data", stdout);
  else
    child.stdout.setEncoding("utf8").on("data", data => {
      out = (out + data).slice(-(options.captureLimit ?? 2_000_000));
    });
  child.stderr.setEncoding("utf8").on("data", data => {
    err = (err + data).slice(-(options.captureLimit ?? 2_000_000));
  });
  function kill() {
    if (!child.pid) return;
    try {
      process.kill(options.group ? -child.pid : child.pid, "SIGKILL");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    }
  }
  options.signal?.addEventListener("abort", kill, {once: true});
  const timer = setTimeout(() => {
    expired = true;
    kill();
  }, options.timeout ?? 300_000);
  try {
    const exit = new Promise<number|null>((done, fail) => {
      child.once("error", fail);
      child.once("close", done);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(options.input);
    const code = await exit;
    options.signal?.throwIfAborted();
    if (expired) throw new Error("Timed out: " + argv[0]);
    return {code, out, err};
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", kill);
    log?.end();
    await flushed;
  }
}
