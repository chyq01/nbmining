import { VpsAccountConfig } from "./types.js";

export function selectDueAccounts(
  accounts: VpsAccountConfig[],
  now = Date.now(),
  includeUnscheduled = false
): VpsAccountConfig[] {
  return accounts.filter((account) => {
    if (!account.enabled) return false;
    if (account.lastStatus === "waitingStartButton") return true;
    if (!account.nextRunAt) return includeUnscheduled;
    const time = new Date(account.nextRunAt).getTime();
    return Number.isFinite(time) && time <= now;
  });
}

export function findNextWakeAccount(
  accounts: VpsAccountConfig[],
  now = Date.now()
): { account: VpsAccountConfig; time: number } | null {
  return (
    accounts
      .filter((account) => account.enabled && account.nextRunAt)
      .map((account) => ({ account, time: new Date(account.nextRunAt as string).getTime() }))
      .filter((item) => Number.isFinite(item.time) && item.time > now)
      .sort((a, b) => a.time - b.time)[0] ?? null
  );
}
