#!/usr/bin/env node
import { DEFAULT_VPS_CONFIG_PATH, loadVpsConfig, resolveDataPath, saveVpsConfig } from "./config.js";
import { VpsAutomationService } from "./automation.js";
import { VpsRunOptions } from "./types.js";
import { startMonitorServer } from "./monitor.js";
import { TelegramNotifier } from "./telegram.js";
import { runDoctor } from "./doctor.js";
import { formatBeijingTime } from "./time.js";
import { findNextWakeAccount } from "./schedule.js";
import { APP_VERSION } from "../shared/version.js";

const args = process.argv.slice(2);

function readOption(name: string): string | undefined {
  const index = args.indexOf(name);
  if (index >= 0) return args[index + 1];
  return undefined;
}

function parseOptions(): { configPath: string; options: VpsRunOptions } {
  return {
    configPath: readOption("--config") ?? process.env.NBCOIN_CONFIG ?? DEFAULT_VPS_CONFIG_PATH,
    options: {
      once: args.includes("--once"),
      testTelegram: args.includes("--test-telegram"),
      doctor: args.includes("--doctor"),
      accountId: readOption("--account")
    }
  };
}

async function main(): Promise<void> {
  if (args.includes("--version")) {
    console.log(APP_VERSION);
    return;
  }

  const { configPath, options } = parseOptions();
  const config = await loadVpsConfig(configPath);
  const dataDir = resolveDataPath(configPath, config.settings.dataDir);
  const service = new VpsAutomationService(config, () => saveVpsConfig(configPath, config), dataDir);

  if (options.testTelegram) {
    const sent = await new TelegramNotifier().sendTest();
    if (!sent) process.exitCode = 1;
    return;
  }

  if (options.doctor) {
    const ok = await runDoctor(configPath, config, dataDir);
    if (!ok) process.exitCode = 1;
    return;
  }

  if (options.accountId) {
    const account = config.accounts.find((item) => item.id === options.accountId || item.label === options.accountId || item.username === options.accountId);
    if (!account) throw new Error(`找不到账号：${options.accountId}`);
    await service.runAccount(account);
    return;
  }

  if (options.once) {
    await service.runDueAccounts(true);
    return;
  }

  console.log(`NBCOIN VPS 自动签到 v${APP_VERSION} 已启动。配置：${configPath}`);
  startMonitorServer(config, dataDir);
  const reschedule = createScheduler(config, service);
  new TelegramNotifier().startCommandLoop(config, service, reschedule, dataDir);
  await service.runDueAccounts(config.settings.autoRefreshOnStart);
  reschedule();
}

function createScheduler(config: Awaited<ReturnType<typeof loadVpsConfig>>, service: VpsAutomationService): () => void {
  let timer: NodeJS.Timeout | null = null;

  const schedule = (): void => {
    if (timer) clearTimeout(timer);
    if (service.isBusy()) {
      timer = setTimeout(schedule, 2000);
      return;
    }
    const hasWaitingStart = config.accounts.some((account) => account.enabled && account.lastStatus === "waitingStartButton");
    if (hasWaitingStart) {
      console.log("有账号正在等待 Start，2 秒后继续检查。");
      timer = setTimeout(() => void runAndReschedule(), 2000);
      return;
    }

    const next = findNextWakeAccount(config.accounts);
    if (!next) {
      console.log("没有可安排的下次执行时间。10 分钟后重新检查本地状态，不访问 NBCOIN。");
      timer = setTimeout(schedule, 10 * 60 * 1000);
      return;
    }

    const delayMs = Math.max(0, next.time - Date.now());
    console.log(`已安排下次唤醒：北京时间 ${formatBeijingTime(next.account.nextRunAt)}（${next.account.label}）`);
    timer = setTimeout(() => void runAndReschedule(), delayMs);
  };

  const runAndReschedule = async (): Promise<void> => {
    try {
      await service.runDueAccounts(false);
    } catch (error) {
      console.error(`自动唤醒执行失败：${error instanceof Error ? error.stack ?? error.message : error}`);
    } finally {
      schedule();
    }
  };

  return schedule;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
