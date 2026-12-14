import assert from "node:assert/strict";
import test from "node:test";

import {perfSymbols, textSymbols} from "../../agent/compiler/llvm/profile.ts";
import {parseProfile} from "../../agent/profile.ts";

test("baseline profiles retain image identity and unresolved samples", () => {
  assert.deepEqual(
      perfSymbols("# Samples: 4\n75.00% | 3 | lib.so |[.] worker\n25.00% | 1 | [unknown] |[.] 0xbeef"),
      [
        {image: "lib.so", symbol: "worker", value: 3}, {image: "[unknown]", symbol: "0xbeef", value: 1}
      ]);
  assert.deepEqual(
      textSymbols("/a.a[f.o]: worker t 0 20\n/a.a[x.o]: worker t 0 4\n/a.a[x.o]: data D 0 8", "/a.a"), [
        {image: "a.a[f.o]", symbol: "worker", value: 20},
        {image: "a.a[x.o]", symbol: "worker", value: 4}
      ]);
  assert.throws(() => parseProfile("{\"metric\":\"cpu-samples\",\"source\":[\"run\"],\"rows\":[]}"));
});
