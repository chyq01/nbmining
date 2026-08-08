import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { VpsConfig } from "./types.js";

export const DEFAULT_VPS_CONFIG_PATH = path.resolve("vps/accounts.json");

const defaultConfig: VpsConfig = {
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
  accounts: []
};

export async function loadVpsConfig(filePath: string): Promise<VpsConfig> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const initialConfig = JSON.parse(JSON.stringify(defaultConfig)) as VpsConfig;
    await saveVpsConfig(filePath, initialConfig);
    return initialConfig;
  }

  let parsed: Partial<VpsConfig>;
  try {
    parsed = JSON.parse(raw) as Partial<VpsConfig>;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`配置文件不是有效 JSON：${filePath}\n${message}`);
  }

  const mergedSettings = { ...defaultConfig.settings, ...(parsed.settings ?? {}) };
  const migratedAccountInterval = mergedSettings.accountIntervalSeconds === 20 ? 2 : mergedSettings.accountIntervalSeconds;
  const settings = {
    ...mergedSettings,
    pollIntervalSeconds: boundedInteger(mergedSettings.pollIntervalSeconds, 2, 1, 30),
    maxStartWaitMinutes: boundedInteger(mergedSettings.maxStartWaitMinutes, 10, 1, 60),
    accountIntervalSeconds: boundedInteger(migratedAccountInterval, 2, 0, 300),
    maxRetryAttempts: boundedInteger(mergedSettings.maxRetryAttempts, 2, 0, 10),
    failureRetryMinutes: boundedInteger(mergedSettings.failureRetryMinutes, 30, 1, 1440),
    maxScreenshots: boundedInteger(mergedSettings.maxScreenshots, 30, 0, 500),
    screenshotRetentionDays: boundedInteger(mergedSettings.screenshotRetentionDays, 14, 1, 365),
    maxLogLines: boundedInteger(mergedSettings.maxLogLines, 3000, 200, 100000),
    minimumFreeDiskMb: boundedInteger(mergedSettings.minimumFreeDiskMb, 2048, 100, 102400),
    monitorPort: boundedInteger(mergedSettings.monitorPort, 8787, 1, 65535)
  };

  return {
    settings,
    accounts: (parsed.accounts ?? []).map((account, index) => {
      if (!account.id || !account.username) {
        throw new Error(`第 ${index + 1} 个账号缺少 id 或 username。`);
      }
      return {
        id: account.id,
        label: account.label || account.username,
        username: account.username,
        passwordEnv: account.passwordEnv,
        password: account.password,
        enabled: account.enabled !== false,
        nextRunAt: account.nextRunAt ?? null,
        lastStatus: account.lastStatus ?? "loggedOut",
        lastMessage: account.lastMessage ?? null,
        lastScreenshotPath: account.lastScreenshotPath ?? null,
        updatedAt: account.updatedAt ?? new Date().toISOString()
      };
    })
  };
}

export async function saveVpsConfig(filePath: string, config: VpsConfig): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(temporaryPath, 0o600);
  await rename(temporaryPath, filePath);
}

export function resolveDataPath(configPath: string, dataDir: string): string {
  return path.isAbsolute(dataDir) ? dataDir : path.resolve(path.dirname(configPath), dataDir);
}

function boundedInteger(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.trunc(Math.min(max, Math.max(min, number)));
}
