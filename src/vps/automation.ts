import { mkdir, appendFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { nextRunFromCountdown, parseCountdownToMs } from "../shared/mining.js";
import { MINING_URL, MiningSnapshot, NBCOIN_HOST, RunResult } from "../shared/types.js";
import { decideMiningSnapshot } from "./miningDecision.js";
import { selectDueAccounts } from "./schedule.js";
import { VpsAccountConfig, VpsConfig } from "./types.js";
import { TelegramNotifier } from "./telegram.js";
import { formatBeijingTime } from "./time.js";
import { runDataMaintenance } from "./maintenance.js";

type BrowserContextLike = {
  newPage(): Promise<PageLike>;
  close(): Promise<void>;
};

type PageLike = {
  goto(url: string, options?: Record<string, unknown>): Promise<unknown>;
  reload(options?: Record<string, unknown>): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  evaluate<T>(pageFunction: string | (() => T | Promise<T>), arg?: unknown): Promise<T>;
  screenshot(options: Record<string, unknown>): Promise<Buffer>;
  close(): Promise<void>;
  isClosed(): boolean;
};

type ChromiumLike = {
  launchPersistentContext(userDataDir: string, options: Record<string, unknown>): Promise<BrowserContextLike>;
};

const dynamicImport = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<unknown>;

export class VpsAutomationService {
  private readonly dataDir: string;
  private readonly logFile: string;
  private readonly telegram = new TelegramNotifier();
  private lastMaintenanceAt = 0;
  private taskTail: Promise<void> = Promise.resolve();
  private pendingTaskCount = 0;

  constructor(
    private readonly config: VpsConfig,
    private readonly saveConfig: () => Promise<void>,
    dataDir: string
  ) {
    this.dataDir = dataDir;
    this.logFile = path.join(dataDir, "logs", "nbcoin-vps.log");
  }

  async runDueAccounts(includeUnscheduled = false): Promise<void> {
    const dueAccounts = selectDueAccounts(this.config.accounts, Date.now(), includeUnscheduled);
    if (dueAccounts.length === 0) return;
    await this.enqueue(() => this.runAccountsInternal(dueAccounts, "execute"));
  }

  async runAccount(account: VpsAccountConfig): Promise<RunResult> {
    return await this.enqueue(() => this.runAccountInternal(account));
  }

  async runAllAccounts(): Promise<RunResult[]> {
    return await this.enqueue(() => this.runAccountsInternal(this.config.accounts.filter((account) => account.enabled), "execute"));
  }

  async refreshAccount(account: VpsAccountConfig): Promise<RunResult> {
    return await this.enqueue(() => this.runSingleAttempt(account, "inspect"));
  }

  async refreshAllAccounts(): Promise<RunResult[]> {
    return await this.enqueue(() => this.runAccountsInternal(this.config.accounts.filter((account) => account.enabled), "inspect"));
  }

  async reloginAccount(account: VpsAccountConfig): Promise<RunResult> {
    return await this.enqueue(async () => {
      const sessionDir = path.join(this.dataDir, "sessions", account.id);
      await rm(sessionDir, { recursive: true, force: true });
      account.nextRunAt = null;
      account.lastStatus = "loggedOut";
      account.lastMessage = "Telegram 指令已清除登录缓存，正在重新登录。";
      account.lastScreenshotPath = null;
      account.updatedAt = new Date().toISOString();
      await this.saveConfig();
      return await this.runAccountInternal(account);
    });
  }

  async setAccountEnabled(account: VpsAccountConfig, enabled: boolean): Promise<void> {
    await this.enqueue(async () => {
      account.enabled = enabled;
      account.lastMessage = enabled ? "已通过 Telegram 恢复账号。" : "已通过 Telegram 暂停账号。";
      account.updatedAt = new Date().toISOString();
      await this.saveConfig();
    });
  }

  async setAllAccountsEnabled(enabled: boolean): Promise<void> {
    await this.enqueue(async () => {
      for (const account of this.config.accounts) {
        account.enabled = enabled;
        account.lastMessage = enabled ? "已通过 Telegram 恢复账号。" : "已通过 Telegram 暂停账号。";
        account.updatedAt = new Date().toISOString();
      }
      await this.saveConfig();
    });
  }

  async readRecentLogs(maxLines = 20): Promise<string> {
    try {
      const content = await readFile(this.logFile, "utf8");
      const lines = content.trim().split("\n").filter(Boolean).slice(-maxLines);
      return lines.length ? lines.join("\n") : "暂无日志。";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "暂无日志。";
      throw error;
    }
  }

  isBusy(): boolean {
    return this.pendingTaskCount > 0;
  }

  private async enqueue<T>(task: () => Promise<T>): Promise<T> {
    this.pendingTaskCount += 1;
    const result = this.taskTail.then(task, task);
    this.taskTail = result.then(() => undefined, () => undefined);
    try {
      return await result;
    } finally {
      this.pendingTaskCount -= 1;
    }
  }

  private async runAccountsInternal(accounts: VpsAccountConfig[], mode: "execute" | "inspect"): Promise<RunResult[]> {
    const results: RunResult[] = [];
    for (let index = 0; index < accounts.length; index += 1) {
      const account = accounts[index];
      results.push(mode === "execute" ? await this.runAccountInternal(account) : await this.runSingleAttempt(account, "inspect"));
      if (index < accounts.length - 1 && this.config.settings.accountIntervalSeconds > 0) {
        await delay(this.config.settings.accountIntervalSeconds * 1000);
      }
    }
    return results;
  }

  private async runAccountInternal(account: VpsAccountConfig): Promise<RunResult> {
    const attempts = Math.max(1, this.config.settings.maxRetryAttempts + 1);
    let result: RunResult | null = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (attempt > 1) {
        await this.log(account, "warn", `第 ${attempt}/${attempts} 次重试`);
        await delay(2500);
      }
      result = await this.runSingleAttempt(account, "execute");
      if (result.status !== "failed") return result;
    }

    const finalResult = result ?? this.result(account, "failed", null, null, "未知执行失败");
    const retryAt = new Date(Date.now() + this.config.settings.failureRetryMinutes * 60 * 1000).toISOString();
    const message = `${finalResult.message}；将在北京时间 ${formatBeijingTime(retryAt)} 重试。`;
    await this.updateAccount(account, "failed", message, retryAt);
    await this.telegram.sendFailure(account, message, account.lastScreenshotPath);
    return this.result(account, "failed", finalResult.countdownText, retryAt, message);
  }

  private async runSingleAttempt(account: VpsAccountConfig, mode: "execute" | "inspect"): Promise<RunResult> {
    await this.updateAccount(account, "readingCountdown", "正在打开挖矿页并读取状态。");
    await this.log(account, "info", "开始执行账号");

    let context: BrowserContextLike | null = null;
    let page: PageLike | null = null;
    try {
      const opened = await this.openAccountPage(account);
      context = opened.context;
      page = opened.page;
      let snapshot = await this.readSnapshot(page);
      if (!this.isAllowedSiteUrl(snapshot.urlText)) {
        return await this.needsManual(account, `页面跳转到了非白名单地址：${snapshot.urlText ?? "未知"}`, page);
      }
      if (snapshot.pageKind === "login" || snapshot.hasPasswordInput) {
        const password = this.resolvePassword(account);
        if (!password) {
          return await this.needsManual(account, "没有找到密码。请设置 passwordEnv 对应的环境变量。", page);
        }
        await this.updateAccount(account, "loggingIn", "检测到登录页，正在自动登录。");
        const didLogin = await this.performLogin(page, account.username, password);
        if (!didLogin) {
          return await this.needsManual(account, "自动填写或点击登录失败。", page);
        }
        await page.goto(MINING_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
        await page.waitForTimeout(2500);
        snapshot = await this.readSnapshot(page);
        if (!this.isAllowedSiteUrl(snapshot.urlText)) {
          return await this.needsManual(account, `登录后跳转到了非白名单地址：${snapshot.urlText ?? "未知"}`, page);
        }
        if (snapshot.pageKind === "login" || snapshot.hasPasswordInput) {
          return await this.needsManual(account, "自动登录后仍停留在登录页，请检查账号、密码或验证码。", page);
        }
      }

      if (snapshot.hasCaptchaHint) {
        return await this.needsManual(account, "检测到验证码或人机验证。", page);
      }

      const decision = decideMiningSnapshot(snapshot);
      if (decision.kind === "waitingCountdown") {
        await this.updateAccount(account, "waitingCountdown", `等待倒计时结束：${decision.countdownText}`, decision.nextRunAt);
        await this.log(account, "info", `倒计时 ${decision.countdownText}，已安排北京时间 ${formatBeijingTime(decision.nextRunAt)}`);
        return this.result(account, "waitingCountdown", decision.countdownText, decision.nextRunAt, "等待倒计时结束");
      }
      if (decision.kind === "clickStart") {
        if (mode === "inspect") {
          await this.updateAccount(account, "waitingStartButton", "页面已显示 Start，等待立即执行或自动签到。", null);
          return this.result(account, "waitingStartButton", snapshot.countdownText, null, "页面已显示 Start");
        }
        return await this.clickStartAndConfirm(account, page);
      }
      if (decision.kind === "unrecognized") {
        return await this.needsManual(account, `没有读到当前倒计时或挖矿按钮。页面片段：${snapshot.textSample ?? "未知"}`, page);
      }

      if (mode === "inspect") {
        await this.updateAccount(account, "waitingStartButton", "倒计时已结束，当前按钮仍为 Mining...。", null);
        return this.result(account, "waitingStartButton", snapshot.countdownText, null, "倒计时已结束，当前按钮仍为 Mining...");
      }
      return await this.waitForStartButton(account, page, snapshot);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const screenshotPath = page ? await this.captureScreenshot(account, page, "failed") : null;
      await this.updateAccount(account, "failed", message, null);
      await this.log(account, "error", message);
      account.lastScreenshotPath = screenshotPath;
      return this.result(account, "failed", null, null, message);
    } finally {
      if (page && !page.isClosed()) await page.close();
      if (context) await context.close();
    }
  }

  private async openAccountPage(account: VpsAccountConfig): Promise<{ context: BrowserContextLike; page: PageLike }> {
    const playwright = (await dynamicImport("playwright")) as { chromium: ChromiumLike };
    const sessionDir = path.join(this.dataDir, "sessions", account.id);
    await mkdir(sessionDir, { recursive: true });
    const chromiumArgs = [
      "--disable-dev-shm-usage",
      "--disable-background-networking",
      "--disable-default-apps",
      "--disable-extensions",
      "--disable-sync",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-renderer-backgrounding",
      "--disable-features=Translate,BackForwardCache,AcceptCHFrame,MediaRouter"
    ];
    if (typeof process.getuid === "function" && process.getuid() === 0) chromiumArgs.push("--no-sandbox");
    const context = await playwright.chromium.launchPersistentContext(sessionDir, {
      headless: this.config.settings.headless,
      ignoreHTTPSErrors: true,
      viewport: { width: 430, height: 780 },
      locale: "en-US",
      args: chromiumArgs
    });
    try {
      const page = await context.newPage();
      await page.goto(MINING_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
      await page.waitForTimeout(2500);
      return { context, page };
    } catch (error) {
      await context.close();
      throw error;
    }
  }

  private resolvePassword(account: VpsAccountConfig): string | null {
    if (account.passwordEnv && process.env[account.passwordEnv]) return process.env[account.passwordEnv] as string;
    return account.password ?? null;
  }

  private isAllowedSiteUrl(value: string | null): boolean {
    if (!value) return false;
    try {
      return new URL(value).hostname === NBCOIN_HOST;
    } catch {
      return false;
    }
  }

  private async performLogin(page: PageLike, username: string, password: string): Promise<boolean> {
    const didSubmit = await page.evaluate<boolean>(
      `
      (() => {
        const visible = (el) => {
          const style = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
        };
        const inputs = Array.from(document.querySelectorAll('input')).filter(visible);
        const userInput = inputs.find((input) => /text|email|tel|number/.test(input.type || 'text')) || inputs[0];
        const passInput = inputs.find((input) => input.type === 'password');
        const setValue = (input, value) => {
          input.focus();
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
          if (setter) setter.call(input, value);
          else input.value = value;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          input.dispatchEvent(new Event('blur', { bubbles: true }));
        };
        if (userInput) setValue(userInput, ${JSON.stringify(username)});
        if (passInput) setValue(passInput, ${JSON.stringify(password)});
        const buttons = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"]')).filter(visible);
        const loginButton = buttons.find((button) => /login|sign in|登录/i.test(button.innerText || button.value || ''))
          || passInput?.closest('form')?.querySelector('button, input[type="submit"]')
          || null;
        if (loginButton) loginButton.click();
        return Boolean(userInput && passInput && loginButton);
      })()
      `
    );
    await page.waitForTimeout(5000);
    return didSubmit;
  }

  private async waitForStartButton(account: VpsAccountConfig, page: PageLike, initialSnapshot: MiningSnapshot): Promise<RunResult> {
    if (!initialSnapshot.hasMiningButton && !initialSnapshot.hasStartButton && !initialSnapshot.countdownText) {
      return await this.needsManual(account, `没有读到倒计时或按钮。页面片段：${initialSnapshot.textSample ?? "未知"}`, page);
    }

    await this.updateAccount(account, "waitingStartButton", "倒计时已结束，等待 Start 按钮出现。", null);
    const deadline = Date.now() + this.config.settings.maxStartWaitMinutes * 60 * 1000;
    let pollCount = 0;

    while (Date.now() < deadline) {
      const snapshot = await this.readSnapshot(page);
      if (snapshot.pageKind === "login" || snapshot.hasPasswordInput) {
        return await this.needsManual(account, "等待 Start 时登录状态失效。", page);
      }
      if (snapshot.hasCaptchaHint) {
        return await this.needsManual(account, "等待 Start 时出现验证码或人机验证。", page);
      }

      const decision = decideMiningSnapshot(snapshot);
      if (decision.kind === "waitingCountdown") {
        await this.updateAccount(account, "waitingCountdown", `等待倒计时结束：${decision.countdownText}`, decision.nextRunAt);
        await this.log(account, "info", `重新读到倒计时 ${decision.countdownText}，已安排北京时间 ${formatBeijingTime(decision.nextRunAt)}`);
        return this.result(account, "waitingCountdown", decision.countdownText, decision.nextRunAt, "等待倒计时结束");
      }
      if (decision.kind === "clickStart") return await this.clickStartAndConfirm(account, page);

      if (pollCount > 0 && pollCount % 5 === 0) {
        await this.log(account, "info", "仍未看到 Start，正在强刷挖矿页。");
        await page.reload({ waitUntil: "domcontentloaded", timeout: 45000 });
        await page.waitForTimeout(2500);
        const refreshed = await this.readSnapshot(page);
        await this.log(
          account,
          "info",
          `强刷后状态：倒计时 ${refreshed.countdownText ?? "未识别"}，按钮 ${refreshed.buttonText ?? "未识别"}。`
        );
      }

      pollCount += 1;
      await delay(this.config.settings.pollIntervalSeconds * 1000);
    }

    return await this.needsManual(account, `${this.config.settings.maxStartWaitMinutes} 分钟内没有等到 Start 按钮。`, page);
  }

  private async clickStartAndConfirm(account: VpsAccountConfig, page: PageLike): Promise<RunResult> {
    const clicked = await page.evaluate<boolean>(
      `
      (() => {
        const visible = (el) => {
          const style = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
        };
        const clickable = (el) => {
          const tag = el.tagName.toLowerCase();
          const role = (el.getAttribute('role') || '').toLowerCase();
          const className = String(el.className || '');
          const style = window.getComputedStyle(el);
          return tag === 'button' || tag === 'a' || role === 'button' || style.cursor === 'pointer' || /\\b(btn|button|van-button|adm-button)\\b/i.test(className) || typeof el.onclick === 'function';
        };
        const candidates = Array.from(document.querySelectorAll('button, [role="button"], a, div, span'))
          .filter(visible)
          .filter((el) => (el.innerText || el.textContent || '').trim().toLowerCase() === 'start')
          .sort((a, b) => {
            const ar = a.getBoundingClientRect();
            const br = b.getBoundingClientRect();
            return (ar.width * ar.height) - (br.width * br.height);
          });
        const textNode = candidates[0];
        if (!textNode) return false;
        const target = textNode.closest('button, [role="button"], a') || textNode;
        target.scrollIntoView({ block: 'center', inline: 'center' });
        const rect = target.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
          target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y }));
        }
        return true;
      })()
      `
    );

    if (!clicked) {
      return await this.needsManual(account, "找到 Start 状态后点击失败。", page);
    }

    let snapshot = await this.readSnapshot(page);
    for (let attempt = 0; attempt < 15; attempt += 1) {
      await delay(2000);
      if (attempt === 7) {
        await this.log(account, "info", "已点击 Start，刷新页面确认新的倒计时。");
        await page.reload({ waitUntil: "domcontentloaded", timeout: 45000 });
        await page.waitForTimeout(2500);
      }
      snapshot = await this.readSnapshot(page);
      const countdownText = snapshot.countdownText;
      const countdownMs = parseCountdownToMs(countdownText);
      if (countdownMs !== null && countdownMs > 0) {
        const nextRunAt = nextRunFromCountdown(countdownText);
        await this.updateAccount(account, "miningStarted", `签到成功，新的剩余时间：${countdownText}`, nextRunAt);
        await this.log(account, "info", `签到成功，下一次北京时间 ${formatBeijingTime(nextRunAt)}`);
        const screenshotPath = await this.captureScreenshot(account, page, "success");
        await this.telegram.sendSuccess(account, countdownText as string, nextRunAt, screenshotPath);
        return this.result(account, "miningStarted", countdownText, nextRunAt, "签到成功");
      }
    }

    return await this.needsManual(account, "已点击 Start，但 30 秒内没有读取到新的正数倒计时，未确认签到成功。", page);
  }

  private async readSnapshot(page: PageLike): Promise<MiningSnapshot> {
    let latest = await this.readSnapshotOnce(page);
    for (let attempt = 0; attempt < 12; attempt += 1) {
      if (
        latest.pageKind === "login" ||
        latest.hasPasswordInput ||
        latest.hasStartButton ||
        latest.hasMiningButton ||
        parseCountdownToMs(latest.countdownText) !== null
      ) {
        return latest;
      }
      await delay(1000);
      latest = await this.readSnapshotOnce(page);
    }
    return latest;
  }

  private async readSnapshotOnce(page: PageLike): Promise<MiningSnapshot> {
    return await page.evaluate<MiningSnapshot>(
      `
      (() => {
        const url = location.href;
        const host = location.hostname;
        const text = document.body ? document.body.innerText : '';
        const inputs = Array.from(document.querySelectorAll('input'));
        const hasPasswordInput = inputs.some((input) => input.type === 'password');
        const isVisible = (el) => {
          const style = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
        };
        const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        const isClickable = (el) => {
          const tag = el.tagName.toLowerCase();
          const role = normalize(el.getAttribute('role'));
          const className = String(el.className || '');
          const style = window.getComputedStyle(el);
          return tag === 'button' || tag === 'a' || tag === 'input' || role === 'button' || style.cursor === 'pointer' || /\\b(btn|button|van-button|adm-button)\\b/i.test(className) || typeof el.onclick === 'function';
        };
        const toSeconds = (value) => {
          const match = value.match(/\\b(\\d{1,2}):(\\d{2}):(\\d{2})\\b/);
          if (!match) return null;
          const hours = Number(match[1]);
          const minutes = Number(match[2]);
          const seconds = Number(match[3]);
          if (minutes > 59 || seconds > 59 || hours > 23) return null;
          return hours * 3600 + minutes * 60 + seconds;
        };
        const elements = Array.from(document.querySelectorAll('button, [role="button"], a, input[type="button"], input[type="submit"], div, span'))
          .filter(isVisible);
        const controls = elements
          .filter(isClickable)
          .map((el) => ({ el, text: (el.innerText || el.value || '').trim(), normalized: normalize(el.innerText || el.value || '') }))
          .filter((item) => item.text && item.text.length <= 60);
        const startControl = controls.find((item) => item.normalized === 'start') || null;
        const miningControls = controls
          .filter((item) => /^mining(?:\\.{3}|…)?$/i.test(item.normalized))
          .sort((a, b) => a.el.getBoundingClientRect().top - b.el.getBoundingClientRect().top);
        const currentControl = startControl || miningControls[0] || null;
        const countdownCandidates = Array.from(document.querySelectorAll('body *'))
          .filter(isVisible)
          .flatMap((el) => {
            const raw = (el.innerText || el.textContent || '').trim();
            if (!raw || raw.length > 80) return [];
            return Array.from(raw.matchAll(/\\b\\d{1,2}:\\d{2}:\\d{2}\\b/g)).map((match) => {
              const value = match[0];
              const rect = el.getBoundingClientRect();
              const controlRect = currentControl ? currentControl.el.getBoundingClientRect() : null;
              const distance = controlRect
                ? Math.hypot(
                    rect.left + rect.width / 2 - (controlRect.left + controlRect.width / 2),
                    rect.top + rect.height / 2 - (controlRect.top + controlRect.height / 2)
                  )
                : 0;
              return { value, seconds: toSeconds(value), score: distance + (raw === value ? 0 : 10000) };
            });
          })
          .filter((item) => item.seconds !== null);
        const selectedCountdown = currentControl
          ? countdownCandidates.sort((a, b) => a.score - b.score)[0]?.value || null
          : countdownCandidates.sort((a, b) => (a.score - b.score) || (b.seconds - a.seconds))[0]?.value || null;
        const hasStartButton = Boolean(startControl);
        const miningButton = miningControls[0]?.text || null;
        const hasCompletedReward = controls.some((item) => /^(mining\\s+reward\\s+completed|挖矿奖励\\s*已完成)$/i.test(item.normalized));
        const hasCaptchaHint = /captcha|verify|verification|human|滑块|验证码|人机/i.test(text);
        const looksLogin = hasPasswordInput || /login|sign in|登录/i.test(text);
        const looksMining = host === ${JSON.stringify(NBCOIN_HOST)} && (url.includes('#/mining') || /\\bMining\\b/i.test(text) || selectedCountdown || hasStartButton || miningButton);
        let pageKind = 'unknown';
        if (looksLogin) pageKind = 'login';
        else if (looksMining) pageKind = 'mining';
        else if (/NBCOIN/i.test(text)) pageKind = 'home';
        return {
          pageKind,
          urlText: url,
          countdownText: selectedCountdown,
          buttonText: hasStartButton ? 'Start' : miningButton,
          hasStartButton,
          hasMiningButton: Boolean(miningButton),
          hasPasswordInput,
          hasCaptchaHint,
          hasCompletedReward,
          textSample: text.replace(/\\s+/g, ' ').trim().slice(0, 260)
        };
      })()
      `
    );
  }

  private async needsManual(account: VpsAccountConfig, message: string, page?: PageLike): Promise<RunResult> {
    const screenshotPath = page ? await this.captureScreenshot(account, page, "needs-manual") : null;
    await this.updateAccount(account, "needsManual", message, null);
    await this.log(account, "warn", message);
    await this.telegram.sendFailure(account, message, screenshotPath);
    return this.result(account, "needsManual", null, null, message);
  }

  private async captureScreenshot(account: VpsAccountConfig, page: PageLike, reason: string): Promise<string | null> {
    try {
      const safeReason = reason.replace(/[^a-z0-9-]/gi, "-").toLowerCase();
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const screenshotsDir = path.join(this.dataDir, "screenshots");
      await mkdir(screenshotsDir, { recursive: true });
      const screenshotPath = path.join(screenshotsDir, `${account.id}-${safeReason}-${stamp}.png`);
      await page.screenshot({ path: screenshotPath, fullPage: true });
      account.lastScreenshotPath = screenshotPath;
      await this.saveConfig();
      await this.maybeRunMaintenance();
      return screenshotPath;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.log(account, "warn", `保存异常截图失败：${message}`);
      return null;
    }
  }

  private async updateAccount(account: VpsAccountConfig, status: VpsAccountConfig["lastStatus"], message: string, nextRunAt = account.nextRunAt): Promise<void> {
    account.lastStatus = status;
    account.lastMessage = message;
    account.nextRunAt = nextRunAt;
    account.updatedAt = new Date().toISOString();
    await this.saveConfig();
  }

  private async log(account: VpsAccountConfig | null, level: "info" | "warn" | "error", message: string): Promise<void> {
    const line = `${formatBeijingTime(new Date().toISOString())} ${level} ${account ? `[${account.label}] ` : ""}${message}`;
    console.log(line);
    await mkdir(path.dirname(this.logFile), { recursive: true });
    await appendFile(this.logFile, `${line}\n`);
    await this.maybeRunMaintenance();
  }

  private async maybeRunMaintenance(): Promise<void> {
    const now = Date.now();
    if (now - this.lastMaintenanceAt < 60 * 60 * 1000) return;
    this.lastMaintenanceAt = now;
    try {
      await runDataMaintenance(this.dataDir, this.config.settings);
    } catch (error) {
      console.warn(`数据清理失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private result(account: VpsAccountConfig, status: RunResult["status"], countdownText: string | null, nextRunAt: string | null, message: string): RunResult {
    return {
      accountId: account.id,
      status,
      countdownText,
      nextRunAt,
      message,
      timestamp: new Date().toISOString()
    };
  }
}
