import test from "node:test";
import assert from "node:assert/strict";
import { parseTelegramCommand, TELEGRAM_HELP } from "../src/vps/telegramCommands.js";

test("parses Telegram account commands and bot suffixes", () => {
  assert.deepEqual(parseTelegramCommand("/status@nbcoin_bot"), { kind: "status" });
  assert.deepEqual(parseTelegramCommand("/refresh account-2"), { kind: "refresh", target: "account-2" });
  assert.deepEqual(parseTelegramCommand("/check 李燕华"), { kind: "check", target: "李燕华" });
  assert.deepEqual(parseTelegramCommand("/runall"), { kind: "runAll" });
  assert.deepEqual(parseTelegramCommand("/relogin 3"), { kind: "relogin", target: "3" });
});

test("parses confirmation and pause commands", () => {
  assert.deepEqual(parseTelegramCommand("/pauseall"), { kind: "pauseAll" });
  assert.deepEqual(parseTelegramCommand("/confirm pauseall"), { kind: "confirm", action: "pauseall", target: undefined });
  assert.deepEqual(parseTelegramCommand("/confirm relogin account-1"), {
    kind: "confirm",
    action: "relogin",
    target: "account-1"
  });
});

test("ignores ordinary chat and documents supported commands", () => {
  assert.equal(parseTelegramCommand("今天签到了吗"), null);
  assert.match(TELEGRAM_HELP, /\/refreshall/);
  assert.match(TELEGRAM_HELP, /\/relogin account-1/);
  assert.match(TELEGRAM_HELP, /\/logs/);
});
