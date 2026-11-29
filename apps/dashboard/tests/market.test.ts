import assert from "node:assert/strict";
import test from "node:test";
import { newest, number, seconds, type Market } from "../lib/market.ts";

test("retains the newer snapshot when an older response arrives for the same run", () => {
  const snapshot = (runId: string, revision: string) => ({ run: { runId, revision } }) as Market;
  const current = snapshot("first", "9007199254740993");
  assert.equal(newest(current, snapshot("first", "9007199254740992")), current);
  const replacement = snapshot("second", "1");
  assert.equal(newest(current, replacement), replacement);
  assert.equal(newest(current, null), null);
});

test("renders large balances and virtual time without rounding through a JavaScript number", () => {
  assert.equal(number("9223372036854775807"), "9,223,372,036,854,775,807");
  assert.equal(seconds("9223372036854775807"), "9223372036.854");
});
