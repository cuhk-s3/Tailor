import assert from "node:assert/strict";
import test from "node:test";
import {verificationPair, verdict} from "../../agent/compiler/llvm/verify.ts";

const reference = `entry:
  %1 = load i16, ptr %p
  %10 = add nuw nsw i16 %1, -1
  %11 = icmp eq i16 %10, %1`;
const current = `  %x = zext i16 %a to i32
  %y = icmp eq i32 %x, 0`;
const input = {
  source: "%1",
  target: "%a"
};
const request = {
  diff: "diff-test",
  source: "%11",
  target: "%y",
  inputs: [input]
};

test("Alive2 pairs preserve flags, types and explicit boundaries", () => {
  const pair = verificationPair(reference, current, request);
  assert.match(pair, /define i1 @src\(i16 %in0\)/);
  assert.match(pair, /add nuw nsw i16 %in0, -1/);
  assert.match(pair, /icmp eq i16 %v1, %in0/);
  assert.match(pair, /define i1 @tgt\(i16 %in0\)/);
  assert.match(pair, /zext i16 %in0 to i32/);
  assert.doesNotMatch(pair, /load|noundef/);
});

test("Alive2 rejects ambiguous boundaries and unsupported dependencies", () => {
  const check = (ir = reference, inputs = [input]) =>
      verificationPair(ir, current, {...request, inputs});
  assert.throws(() => check(reference, []), /Unsupported/);
  assert.throws(() => check(reference, [input, input]), /distinct/);
  assert.throws(() => check(reference, [input, {source: "%unused", target: "%b"}]), /Unused/);
  assert.throws(() => check(reference, [{source: "%11", target: "%a"}]), /distinct/);
  assert.throws(() => check(reference.replace("  %11", "next:\n  %11")), /external/);
  assert.throws(() => check(reference.replaceAll("i16", "i8")), /types must match/);
  assert.throws(() => check(reference.replace("-1", "-1, !unknown !0")), /Unsupported/);
  assert.throws(() => check(""), /Missing/);
  const chain = Array
                    .from(
                        {length: 65},
                        (_, i) => "  %n" + i + " = add i16 " + (i ? "%n" + (i - 1) : "%1") + ", 1")
                    .join("\n");
  assert.throws(() => check(chain + "\n  %11 = icmp eq i16 %n64, 0"), /at most 64/);
});

test("Alive2 requires explicit bidirectional success and concrete counterexamples", () => {
  const forward = "Transformation seems to be correct!\n";
  assert.equal(verdict(forward), "unknown");
  assert.equal(verdict(forward + "These functions seem to be equivalent!\n"), "verified");
  assert.equal(
      verdict(forward + "Reverse transformation doesn't verify!\nExample:\ni16 %in0 = 1"),
      "counterexample");
  assert.equal(verdict("Transformation doesn't verify!\nERROR: Timeout"), "timeout");
  assert.equal(
      verdict("Transformation doesn't verify!\nERROR: program doesn't type check!"), "unknown");
});
