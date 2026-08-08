import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadVpsConfig } from "../src/vps/config.js";

test("creates a secure VPS config with two-second account spacing", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nbcoin-config-"));
  const configPath = path.join(directory, "accounts.json");
  try {
    const config = await loadVpsConfig(configPath);
    assert.equal(config.settings.accountIntervalSeconds, 2);
    assert.equal(config.settings.failureRetryMinutes, 30);
    assert.equal(config.settings.maxScreenshots, 30);
    assert.equal(config.settings.screenshotRetentionDays, 14);
    assert.equal(config.settings.maxLogLines, 3000);
    assert.equal(config.settings.minimumFreeDiskMb, 2048);
    assert.deepEqual(config.accounts, []);
    const saved = await readFile(configPath, "utf8");
    assert.doesNotThrow(() => JSON.parse(saved));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("bounds VPS cleanup and resource settings", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nbcoin-config-"));
  const configPath = path.join(directory, "accounts.json");
  try {
    await writeFile(configPath, JSON.stringify({
      settings: {
        maxScreenshots: -1,
        screenshotRetentionDays: 0,
        maxLogLines: 50,
        minimumFreeDiskMb: 1
      },
      accounts: []
    }));
    const config = await loadVpsConfig(configPath);
    assert.equal(config.settings.maxScreenshots, 0);
    assert.equal(config.settings.screenshotRetentionDays, 1);
    assert.equal(config.settings.maxLogLines, 200);
    assert.equal(config.settings.minimumFreeDiskMb, 100);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("does not overwrite a malformed account config", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nbcoin-config-"));
  const configPath = path.join(directory, "accounts.json");
  const malformed = "{ this is not valid json";
  try {
    await writeFile(configPath, malformed);
    await assert.rejects(() => loadVpsConfig(configPath), /配置文件不是有效 JSON/);
    assert.equal(await readFile(configPath, "utf8"), malformed);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("migrates the old twenty-second account interval to two seconds", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nbcoin-config-"));
  const configPath = path.join(directory, "accounts.json");
  try {
    await writeFile(configPath, JSON.stringify({ settings: { accountIntervalSeconds: 20 }, accounts: [] }));
    const config = await loadVpsConfig(configPath);
    assert.equal(config.settings.accountIntervalSeconds, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
