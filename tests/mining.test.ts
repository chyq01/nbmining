import test from "node:test";
import assert from "node:assert/strict";
import {
  isCountdownFinished,
  isMiningText,
  isStartText,
  nextRunFromCountdown,
  parseCountdownToMs
} from "../src/shared/mining.js";
import { formatStatusMessage } from "../src/vps/status.js";
import { decideMiningSnapshot } from "../src/vps/miningDecision.js";
import { findNextWakeAccount, selectDueAccounts } from "../src/vps/schedule.js";
import { MiningSnapshot } from "../src/shared/types.js";
import { VpsAccountConfig } from "../src/vps/types.js";

test("parses basic countdown values", () => {
  assert.equal(parseCountdownToMs("01:06:46"), 4_006_000);
  assert.equal(parseCountdownToMs("00:00:00"), 0);
  assert.equal(parseCountdownToMs("1d 02:03:04"), 93_784_000);
  assert.equal(parseCountdownToMs("1天 02:03:04"), 93_784_000);
});

test("rejects invalid countdown values", () => {
  assert.equal(parseCountdownToMs("hello"), null);
  assert.equal(parseCountdownToMs("01:99:00"), null);
  assert.equal(parseCountdownToMs("24:00:00"), null);
});

test("computes next run time", () => {
  assert.equal(nextRunFromCountdown("00:00:10", new Date("2026-05-22T08:00:00.000Z")), "2026-05-22T08:00:10.000Z");
});

test("classifies button text", () => {
  assert.equal(isStartText("Start"), true);
  assert.equal(isStartText("Mining..."), false);
  assert.equal(isMiningText("Mining..."), true);
  assert.equal(isMiningText("Start"), false);
});

test("detects finished countdown", () => {
  assert.equal(isCountdownFinished("00:00:00"), true);
  assert.equal(isCountdownFinished("00:00:01"), false);
});

test("uses the current countdown instead of completed text from mining history", () => {
  const decision = decideMiningSnapshot(snapshot({
    countdownText: "07:30:54",
    hasMiningButton: true,
    hasCompletedReward: true
  }), new Date("2026-05-23T01:00:00.000Z"));

  assert.deepEqual(decision, {
    kind: "waitingCountdown",
    countdownText: "07:30:54",
    nextRunAt: "2026-05-23T08:30:54.000Z"
  });
});

test("waits for Start at zero and clicks only a real Start control", () => {
  assert.deepEqual(decideMiningSnapshot(snapshot({ countdownText: "00:00:00", hasMiningButton: true })), { kind: "waitingStart" });
  assert.deepEqual(decideMiningSnapshot(snapshot({ countdownText: "00:00:00", hasStartButton: true })), { kind: "clickStart" });
});

test("selects due accounts and the nearest future wake", () => {
  const now = new Date("2026-05-23T01:00:00.000Z").getTime();
  const accounts = [
    account("due", "2026-05-23T00:59:59.000Z"),
    account("next", "2026-05-23T01:00:30.000Z"),
    account("later", "2026-05-23T02:00:00.000Z")
  ];

  assert.deepEqual(selectDueAccounts(accounts, now).map((item) => item.id), ["due"]);
  assert.equal(findNextWakeAccount(accounts, now)?.account.id, "next");
});

test("formats VPS status messages for Telegram", () => {
  const message = formatStatusMessage({
    settings: {
      dataDir: "vps-data",
      headless: true,
      pollIntervalSeconds: 2,
      maxStartWaitMinutes: 10,
      accountIntervalSeconds: 2,
      autoRefreshOnStart: true,
      maxRetryAttempts: 2,
      failureRetryMinutes: 30,
      maxScreenshots: 30,
      screenshotRetentionDays: 14,
      maxLogLines: 3000,
      minimumFreeDiskMb: 2048,
      monitorEnabled: true,
      monitorHost: "0.0.0.0",
      monitorPort: 8787,
      monitorPasswordEnv: "NBCOIN_MONITOR_PASSWORD"
    },
    accounts: [
      {
        id: "a1",
        label: "测试账号",
        username: "test@example.com",
        passwordEnv: "NBCOIN_PASSWORD_1",
        enabled: true,
        nextRunAt: "2026-05-23T09:28:55.000Z",
        lastStatus: "waitingCountdown",
        lastMessage: "等待倒计时结束",
        lastScreenshotPath: null,
        updatedAt: "2026-05-23T01:00:00.000Z"
      }
    ]
  });

  assert.match(message, /NBCOIN VPS 状态/);
  assert.match(message, /测试账号/);
  assert.match(message, /等待倒计时/);
});

function snapshot(overrides: Partial<MiningSnapshot>): MiningSnapshot {
  return {
    pageKind: "mining",
    urlText: "https://nbposer.com/#/mining",
    countdownText: null,
    buttonText: null,
    hasStartButton: false,
    hasMiningButton: false,
    hasPasswordInput: false,
    hasCaptchaHint: false,
    hasCompletedReward: false,
    textSample: null,
    ...overrides
  };
}

function account(id: string, nextRunAt: string | null): VpsAccountConfig {
  return {
    id,
    label: id,
    username: `${id}@example.com`,
    enabled: true,
    nextRunAt,
    lastStatus: "waitingCountdown",
    lastMessage: null,
    updatedAt: "2026-05-23T00:00:00.000Z"
  };
}
