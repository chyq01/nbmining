import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { VpsSettings } from "./types.js";

export async function runDataMaintenance(dataDir: string, settings: VpsSettings): Promise<void> {
  await Promise.all([
    pruneScreenshots(path.join(dataDir, "screenshots"), settings.maxScreenshots, settings.screenshotRetentionDays),
    truncateLog(path.join(dataDir, "logs", "nbcoin-vps.log"), settings.maxLogLines)
  ]);
}

async function pruneScreenshots(screenshotsDir: string, maxScreenshots: number, retentionDays: number): Promise<void> {
  if (maxScreenshots <= 0) return;
  let entries: Array<{ filePath: string; mtimeMs: number }> = [];
  try {
    const names = await readdir(screenshotsDir);
    entries = await Promise.all(
      names
        .filter((name) => name.endsWith(".png"))
        .map(async (name) => {
          const filePath = path.join(screenshotsDir, name);
          const stats = await stat(filePath);
          return { filePath, mtimeMs: stats.mtimeMs };
        })
    );
  } catch {
    return;
  }

  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const byAge = entries.filter((entry) => entry.mtimeMs < cutoff);
  const byCount = entries.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(maxScreenshots);
  const targets = new Set([...byAge, ...byCount].map((entry) => entry.filePath));
  await Promise.all([...targets].map((filePath) => unlink(filePath).catch(() => undefined)));
}

async function truncateLog(logFile: string, maxLines: number): Promise<void> {
  try {
    const raw = await readFile(logFile, "utf8");
    const lines = raw.trimEnd().split("\n");
    if (lines.length <= maxLines) return;
    await mkdir(path.dirname(logFile), { recursive: true });
    await writeFile(logFile, `${lines.slice(-maxLines).join("\n")}\n`, { mode: 0o600 });
  } catch {
    return;
  }
}
