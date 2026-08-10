import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { VpsAccountConfig, VpsConfig } from "./types.js";
import { formatStatusMessage } from "./status.js";
import { formatBeijingTime } from "./time.js";
import { TELEGRAM_HELP, parseTelegramCommand } from "./telegramCommands.js";
import type { VpsAutomationService } from "./automation.js";
import type { RunResult } from "../shared/types.js";

type TelegramUpdate = {
  update_id: number;
  message?: {
    text?: string;
    chat?: {
      id?: number | string;
    };
  };
};

export class TelegramNotifier {
  private readonly token = process.env.NBCOIN_TELEGRAM_BOT_TOKEN;
  private readonly chatId = process.env.NBCOIN_TELEGRAM_CHAT_ID;
  private commandLoopStarted = false;
  private pendingConfirmation: { action: "relogin" | "pauseall"; accountId?: string; expiresAt: number } | null = null;

  isConfigured(): boolean {
    return Boolean(this.token && this.chatId);
  }

  async sendSuccess(account: VpsAccountConfig, countdownText: string, nextRunAt: string | null, screenshotPath?: string | null): Promise<void> {
    const text = [
      "NBCOIN 签到成功",
      `账号：${account.label}`,
      `时间：${formatBeijingTime(new Date().toISOString())}`,
      `新倒计时：${countdownText}`,
      `下次执行：${formatBeijingTime(nextRunAt)}`
    ].join("\n");

    if (screenshotPath && (await this.sendPhoto(text, screenshotPath))) return;
    await this.send(text);
  }

  async sendFailure(account: VpsAccountConfig, message: string, screenshotPath?: string | null): Promise<void> {
    const text = [
      "NBCOIN 需要处理",
      `账号：${account.label}`,
      `时间：${formatBeijingTime(new Date().toISOString())}`,
      `原因：${message}`,
      screenshotPath ? `截图：${screenshotPath}` : null
    ]
      .filter(Boolean)
      .join("\n");

    if (screenshotPath) {
      const sentPhoto = await this.sendPhoto(text, screenshotPath);
      if (sentPhoto) return;
    }

    await this.send(text);
  }

  async sendTest(): Promise<boolean> {
    const sent = await this.send(
      [
        "NBCOIN Telegram 测试",
        `时间：${formatBeijingTime(new Date().toISOString())}`,
        "如果你收到这条消息，说明 VPS 推送配置正常。"
      ].join("\n")
    );
    console.log(sent ? "Telegram 测试消息已发送。" : "Telegram 测试消息发送失败，请检查 Token、Chat ID 和网络。");
    return sent;
  }

  startCommandLoop(config: VpsConfig, service: VpsAutomationService, onScheduleChanged: () => void, dataDir: string): void {
    if (!this.token || !this.chatId || this.commandLoopStarted) return;
    this.commandLoopStarted = true;
    void this.registerCommands();
    void this.commandLoop(config, service, onScheduleChanged, dataDir);
  }

  private async commandLoop(config: VpsConfig, service: VpsAutomationService, onScheduleChanged: () => void, dataDir: string): Promise<void> {
    const offsetPath = path.join(dataDir, "telegram-offset.json");
    let offset = await this.loadOffset(offsetPath);
    while (true) {
      try {
        const updates = await this.getUpdates(offset);
        for (const update of updates) {
          offset = Math.max(offset, update.update_id + 1);
          await this.saveOffset(offsetPath, offset);
          const text = update.message?.text?.trim() ?? "";
          const chatId = String(update.message?.chat?.id ?? "");
          if (chatId !== this.chatId) continue;

          const command = parseTelegramCommand(text);
          if (command) await this.handleCommand(command, config, service, onScheduleChanged);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`Telegram 命令轮询失败：${message}`);
        await new Promise((resolve) => setTimeout(resolve, 10000));
      }
    }
  }

  private async loadOffset(offsetPath: string): Promise<number> {
    try {
      const parsed = JSON.parse(await readFile(offsetPath, "utf8")) as { offset?: unknown };
      const offset = Number(parsed.offset);
      return Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn(`Telegram 轮询位置读取失败：${this.errorMessage(error)}`);
      }
      return 0;
    }
  }

  private async saveOffset(offsetPath: string, offset: number): Promise<void> {
    await mkdir(path.dirname(offsetPath), { recursive: true });
    await writeFile(offsetPath, `${JSON.stringify({ offset })}\n`, { mode: 0o600 });
  }

  private async handleCommand(
    command: NonNullable<ReturnType<typeof parseTelegramCommand>>,
    config: VpsConfig,
    service: VpsAutomationService,
    onScheduleChanged: () => void
  ): Promise<void> {
    if (command.kind === "status") {
      await this.send(formatStatusMessage(config));
      return;
    }
    if (command.kind === "help") {
      await this.send(TELEGRAM_HELP);
      return;
    }
    if (command.kind === "logs") {
      const logs = await service.readRecentLogs(20);
      await this.send(`NBCOIN 最近日志\n${logs}`.slice(-3900));
      return;
    }
    if (command.kind === "unknown") {
      await this.send(`未知命令：/${command.name}\n请输入 /help 查看可用命令。`);
      return;
    }
    if (command.kind === "confirm") {
      await this.handleConfirmation(command.action, command.target, config, service, onScheduleChanged);
      return;
    }
    if (command.kind === "pauseAll") {
      this.pendingConfirmation = { action: "pauseall", expiresAt: Date.now() + 2 * 60 * 1000 };
      await this.send("请在 2 分钟内发送 /confirm pauseall 确认暂停全部账号。");
      return;
    }
    if (command.kind === "resumeAll") {
      await this.send("恢复全部账号已加入队列。");
      void service
        .setAllAccountsEnabled(true)
        .then(async () => {
          onScheduleChanged();
          await this.send("已恢复全部账号，并重新安排下次唤醒。");
        })
        .catch((error) => void this.send(`恢复全部账号失败：${this.errorMessage(error)}`));
      return;
    }
    if (command.kind === "refreshAll" || command.kind === "runAll") {
      const actionName = command.kind === "refreshAll" ? "刷新全部账号时间" : "立即执行全部账号";
      await this.send(`${actionName}已加入队列。`);
      const task = command.kind === "refreshAll" ? service.refreshAllAccounts() : service.runAllAccounts();
      void task
        .then(async (results) => {
          onScheduleChanged();
          await this.send(`${actionName}完成。\n${this.formatResults(config, results)}`);
        })
        .catch((error) => void this.send(`${actionName}失败：${this.errorMessage(error)}`));
      return;
    }

    const target = "target" in command ? command.target : "";
    const account = this.resolveAccount(config, target);
    if (!account) {
      await this.send(`找不到账号：${target || "未提供"}\n可使用 account-1、account-2、account-3、备注名或邮箱。`);
      return;
    }

    if (command.kind === "pause" || command.kind === "resume") {
      const enabled = command.kind === "resume";
      await this.send(`${enabled ? "恢复" : "暂停"}账号已加入队列：${account.label}`);
      void service
        .setAccountEnabled(account, enabled)
        .then(async () => {
          onScheduleChanged();
          await this.send(`已${enabled ? "恢复" : "暂停"}账号：${account.label}`);
        })
        .catch((error) => void this.send(`${enabled ? "恢复" : "暂停"}账号失败：${this.errorMessage(error)}`));
      return;
    }
    if (command.kind === "relogin") {
      this.pendingConfirmation = { action: "relogin", accountId: account.id, expiresAt: Date.now() + 2 * 60 * 1000 };
      await this.send(`重新登录会删除 ${account.label} 的 Cookie。\n请在 2 分钟内发送 /confirm relogin ${account.id}`);
      return;
    }

    const actionName = command.kind === "run" ? "立即执行" : command.kind === "check" ? "检测页面" : "刷新时间";
    await this.send(`${actionName}已加入队列：${account.label}`);
    const task = command.kind === "run" ? service.runAccount(account) : service.refreshAccount(account);
    void task
      .then(async (result) => {
        onScheduleChanged();
        await this.send(`${actionName}完成：${this.formatResult(account, result)}`);
      })
      .catch((error) => void this.send(`${actionName}失败：${account.label}\n${this.errorMessage(error)}`));
  }

  private async handleConfirmation(
    action: string,
    target: string | undefined,
    config: VpsConfig,
    service: VpsAutomationService,
    onScheduleChanged: () => void
  ): Promise<void> {
    const pending = this.pendingConfirmation;
    if (!pending || pending.expiresAt < Date.now() || pending.action !== action) {
      this.pendingConfirmation = null;
      await this.send("没有可确认的操作，或确认已过期。");
      return;
    }
    if (pending.action === "pauseall") {
      this.pendingConfirmation = null;
      await this.send("已确认，暂停全部账号正在排队。");
      void service
        .setAllAccountsEnabled(false)
        .then(async () => {
          onScheduleChanged();
          await this.send("已暂停全部账号。");
        })
        .catch((error) => void this.send(`暂停全部账号失败：${this.errorMessage(error)}`));
      return;
    }
    if (!pending.accountId || target !== pending.accountId) {
      await this.send(`确认参数不匹配，请发送 /confirm relogin ${pending.accountId ?? "account-1"}`);
      return;
    }
    const account = config.accounts.find((item) => item.id === pending.accountId);
    this.pendingConfirmation = null;
    if (!account) {
      await this.send("需要重新登录的账号已不存在。");
      return;
    }
    await this.send(`已确认，正在清除 Cookie 并重新登录：${account.label}`);
    void service
      .reloginAccount(account)
      .then(async (result) => {
        onScheduleChanged();
        await this.send(`重新登录完成：${this.formatResult(account, result)}`);
      })
      .catch((error) => void this.send(`重新登录失败：${account.label}\n${this.errorMessage(error)}`));
  }

  private resolveAccount(config: VpsConfig, target: string): VpsAccountConfig | null {
    const normalized = target.trim().toLowerCase();
    if (!normalized) return null;
    const numericId = /^\d+$/.test(normalized) ? `account-${normalized}` : normalized;
    return (
      config.accounts.find(
        (account) =>
          account.id.toLowerCase() === numericId ||
          account.label.toLowerCase() === normalized ||
          account.username.toLowerCase() === normalized
      ) ?? null
    );
  }

  private formatResults(config: VpsConfig, results: RunResult[]): string {
    return results
      .map((result) => {
        const account = config.accounts.find((item) => item.id === result.accountId);
        return this.formatResult(account, result);
      })
      .join("\n");
  }

  private formatResult(account: VpsAccountConfig | undefined, result: RunResult): string {
    return `${account?.label ?? result.accountId}：${result.message}${result.countdownText ? `，倒计时 ${result.countdownText}` : ""}${
      result.nextRunAt ? `，下次 ${formatBeijingTime(result.nextRunAt)}` : ""
    }`;
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private async getUpdates(offset: number): Promise<TelegramUpdate[]> {
    if (!this.token) return [];
    const params = new URLSearchParams({
      offset: String(offset),
      timeout: "25",
      allowed_updates: JSON.stringify(["message"])
    });
    const response = await fetch(`https://api.telegram.org/bot${this.token}/getUpdates?${params.toString()}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = (await response.json()) as { ok?: boolean; result?: TelegramUpdate[]; description?: string };
    if (!payload.ok) throw new Error(payload.description || "Telegram getUpdates 失败");
    return payload.result ?? [];
  }

  private async registerCommands(): Promise<void> {
    if (!this.token) return;
    const commands = [
      { command: "status", description: "查看三个账号状态" },
      { command: "refresh", description: "刷新指定账号时间" },
      { command: "refreshall", description: "刷新全部账号时间" },
      { command: "check", description: "检测指定账号页面" },
      { command: "run", description: "立即执行指定账号" },
      { command: "runall", description: "立即执行全部账号" },
      { command: "relogin", description: "重新登录指定账号" },
      { command: "pause", description: "暂停指定账号" },
      { command: "resume", description: "恢复指定账号" },
      { command: "pauseall", description: "暂停全部账号" },
      { command: "resumeall", description: "恢复全部账号" },
      { command: "logs", description: "查看最近日志" },
      { command: "help", description: "查看命令说明" }
    ];
    try {
      const response = await fetch(`https://api.telegram.org/bot${this.token}/setMyCommands`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ commands })
      });
      if (!response.ok) console.warn(`Telegram 命令菜单设置失败：HTTP ${response.status}`);
    } catch (error) {
      console.warn(`Telegram 命令菜单设置失败：${this.errorMessage(error)}`);
    }
  }

  private async sendPhoto(text: string, screenshotPath: string): Promise<boolean> {
    if (!this.token || !this.chatId) return false;
    try {
      const bytes = await readFile(screenshotPath);
      const form = new FormData();
      form.append("chat_id", this.chatId);
      form.append("caption", text);
      form.append("photo", new Blob([new Uint8Array(bytes)], { type: "image/png" }), path.basename(screenshotPath));
      const response = await fetch(`https://api.telegram.org/bot${this.token}/sendPhoto`, {
        method: "POST",
        body: form
      });
      if (!response.ok) {
        console.warn(`Telegram 截图推送失败：HTTP ${response.status}`);
        return false;
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`Telegram 截图推送失败：${message}`);
      return false;
    }
  }

  private async send(text: string): Promise<boolean> {
    if (!this.token || !this.chatId) return false;
    try {
      const response = await fetch(`https://api.telegram.org/bot${this.token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: this.chatId,
          text,
          disable_web_page_preview: true
        })
      });
      if (!response.ok) {
        console.warn(`Telegram 推送失败：HTTP ${response.status}`);
        return false;
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`Telegram 推送失败：${message}`);
      return false;
    }
  }
}
