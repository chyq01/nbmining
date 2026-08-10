export type TelegramCommand =
  | { kind: "status" }
  | { kind: "help" }
  | { kind: "refresh"; target: string }
  | { kind: "refreshAll" }
  | { kind: "check"; target: string }
  | { kind: "run"; target: string }
  | { kind: "runAll" }
  | { kind: "relogin"; target: string }
  | { kind: "pause"; target: string }
  | { kind: "resume"; target: string }
  | { kind: "pauseAll" }
  | { kind: "resumeAll" }
  | { kind: "logs" }
  | { kind: "confirm"; action: string; target?: string }
  | { kind: "unknown"; name: string };

export const TELEGRAM_HELP = [
  "NBCOIN VPS 可用命令",
  "/status - 查看三个账号状态",
  "/refresh account-1 - 刷新指定账号时间",
  "/refreshall - 依次刷新全部账号",
  "/check account-1 - 检测页面与登录状态",
  "/run account-1 - 立即检查并尝试签到",
  "/runall - 依次立即执行全部账号",
  "/relogin account-1 - 清除登录缓存并重新登录",
  "/pause account-1 - 暂停指定账号",
  "/resume account-1 - 恢复指定账号",
  "/pauseall - 暂停全部账号",
  "/resumeall - 恢复全部账号",
  "/logs - 查看最近日志",
  "/help - 查看本说明",
  "",
  "账号可使用 account-1、account-2、account-3、备注名或邮箱。"
].join("\n");

export function parseTelegramCommand(text: string): TelegramCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;
  const parts = trimmed.split(/\s+/);
  const name = parts[0].replace(/^\//, "").replace(/@[^\s]+$/, "").toLowerCase();
  const target = parts.slice(1).join(" ").trim();

  switch (name) {
    case "start":
    case "help":
      return { kind: "help" };
    case "status":
      return { kind: "status" };
    case "refresh":
      return { kind: "refresh", target };
    case "refreshall":
      return { kind: "refreshAll" };
    case "check":
      return { kind: "check", target };
    case "run":
      return { kind: "run", target };
    case "runall":
      return { kind: "runAll" };
    case "relogin":
      return { kind: "relogin", target };
    case "pause":
      return { kind: "pause", target };
    case "resume":
      return { kind: "resume", target };
    case "pauseall":
      return { kind: "pauseAll" };
    case "resumeall":
      return { kind: "resumeAll" };
    case "logs":
      return { kind: "logs" };
    case "confirm":
      return { kind: "confirm", action: (parts[1] ?? "").toLowerCase(), target: parts.slice(2).join(" ").trim() || undefined };
    default:
      return { kind: "unknown", name };
  }
}
