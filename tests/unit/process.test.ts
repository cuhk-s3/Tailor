import assert from "node:assert/strict";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";

import {command, CommandError} from "../../agent/compiler/llvm/process.ts";

test("failed builds retain diagnostics from both streams and a complete log", async t => {
  const root = await mkdtemp(join(tmpdir(), "compiler-log-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  const log = join(root, "build.log");
  const script = `
    console.error("Stack dump:", "x".repeat(8000));
    console.error('4. Running pass "mergeicmps" on function "deflate_fast"');
    console.error(" #4 0x1234 llvm::PHINode::removeIncomingValue");
    console.log("y".repeat(8000));
    console.log("file.cpp:42: error: missing symbol");
    console.log("z".repeat(8000), "build failed");
    process.exitCode = 2;
  `;
  await assert.rejects(command([process.execPath, "-e", script], {log}), error => {
    assert.ok(error instanceof CommandError);
    assert.equal(error.code, 2);
    assert.match(error.message, /Stack dump/);
    assert.match(error.message, /deflate_fast/);
    assert.match(error.message, /removeIncomingValue/);
    assert.match(error.message, /missing symbol/);
    assert.match(error.message, /build failed/);
    assert.ok(error.message.length < 6100 + process.execPath.length);
    return true;
  });
  const transcript = await readFile(log, "utf8");
  for (const c of "xyz") assert.ok(transcript.includes(c.repeat(8000)));
});
