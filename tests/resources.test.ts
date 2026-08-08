import test from "node:test";
import assert from "node:assert/strict";
import { formatMb } from "../src/vps/resources.js";

test("formats resource sizes", () => {
  assert.equal(formatMb(512), "512MB");
  assert.equal(formatMb(1536), "1.5GB");
  assert.equal(formatMb(Number.NaN), "未知");
});
