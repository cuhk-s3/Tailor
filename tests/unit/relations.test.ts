import assert from "node:assert/strict";
import test from "node:test";
import type {Decision, FunctionEvidence} from "../../agent/analysis.ts";
import {relateFunctions} from "../../agent/relations.ts";

const location = "source.c:10:3";
function remark(pass: string, name: string, at?: string): Decision {
  return {pass, name, location: at, kind: "Passed", args: []};
}
function evidence(decisions: Decision[], machine: Decision[]): FunctionEvidence {
  return {symbol: "scan", decisions, machine, metrics: {}, opcodes: {}};
}

test("a free-text hit brings in other stages and builds at the same location", () => {
  const partial = remark("loop-unroll", "Partial", location);
  partial.args = [{UnrollCount: "4"}];
  const current = evidence([partial, partial], [remark("isel", "Fold", location)]);
  const reference = evidence(
      [remark("loop-unroll", "Full", location)], [remark("isel", "Fold", "source.c:11:1")]);
  current.metrics = {spills: 4, instructions: 126};
  reference.metrics = {spills: 35, reloads: 34};
  const joint = relateFunctions(current, reference, {query: "UNROLLCOUNT"});
  assert.deepEqual(joint.functionMetrics.delta, {spills: -31});
  assert.deepEqual(
      joint.remarks.items.map(r => [r.name, r.stage, r.current, r.reference]),
      [["Partial", "middleEnd", 2, 0], ["Fold", "backEnd", 1, 0], ["Full", "middleEnd", 0, 1]]);
  const selected = relateFunctions(current, reference, {location: "source.c:11:1"});
  assert.equal(selected.remarks.total, 1);
  assert.equal(selected.functionMetrics.current?.instructions, 126);
});

test("absent positions, functions and metrics stay unassociated", () => {
  const reference = evidence([remark("inline", "Inlined")], [remark("regalloc", "Spill")]);
  const result = relateFunctions(undefined, reference, {query: "inline"});
  assert.equal(result.remarks.total, 1);
  assert.equal(result.remarks.items[0].current, undefined);
  assert.equal(result.functionMetrics.current, undefined);
  assert.deepEqual(result.functionMetrics.delta, {});
});
