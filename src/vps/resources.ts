import { readFile, statfs } from "node:fs/promises";
import os from "node:os";

export interface ResourceSnapshot {
  memoryTotalMb: number;
  memoryFreeMb: number;
  memoryUsedMb: number;
  swapTotalMb: number;
  swapFreeMb: number;
  swapUsedMb: number;
  diskTotalMb: number;
  diskFreeMb: number;
  diskUsedMb: number;
  diskPath: string;
}

export async function getResourceSnapshot(diskPath: string): Promise<ResourceSnapshot> {
  const memory = await readLinuxMemoryInfo();
  const disk = await readDiskInfo(diskPath);
  const memoryTotalMb = memory.memTotalMb || bytesToMb(os.totalmem());
  const memoryFreeMb = memory.memAvailableMb || bytesToMb(os.freemem());
  return {
    memoryTotalMb,
    memoryFreeMb,
    memoryUsedMb: Math.max(0, memoryTotalMb - memoryFreeMb),
    swapTotalMb: memory.swapTotalMb,
    swapFreeMb: memory.swapFreeMb,
    swapUsedMb: Math.max(0, memory.swapTotalMb - memory.swapFreeMb),
    diskTotalMb: disk.totalMb,
    diskFreeMb: disk.freeMb,
    diskUsedMb: Math.max(0, disk.totalMb - disk.freeMb),
    diskPath
  };
}

export function formatMb(value: number): string {
  if (!Number.isFinite(value)) return "未知";
  if (value >= 1024) return `${(value / 1024).toFixed(value >= 10240 ? 0 : 1)}GB`;
  return `${Math.round(value)}MB`;
}

async function readLinuxMemoryInfo(): Promise<{
  memTotalMb: number;
  memAvailableMb: number;
  swapTotalMb: number;
  swapFreeMb: number;
}> {
  try {
    const raw = await readFile("/proc/meminfo", "utf8");
    const values = new Map<string, number>();
    for (const line of raw.split("\n")) {
      const match = line.match(/^([A-Za-z_()]+):\s+(\d+)\s+kB$/);
      if (match) values.set(match[1], Math.round(Number(match[2]) / 1024));
    }
    return {
      memTotalMb: values.get("MemTotal") ?? 0,
      memAvailableMb: values.get("MemAvailable") ?? 0,
      swapTotalMb: values.get("SwapTotal") ?? 0,
      swapFreeMb: values.get("SwapFree") ?? 0
    };
  } catch {
    return {
      memTotalMb: bytesToMb(os.totalmem()),
      memAvailableMb: bytesToMb(os.freemem()),
      swapTotalMb: 0,
      swapFreeMb: 0
    };
  }
}

async function readDiskInfo(diskPath: string): Promise<{ totalMb: number; freeMb: number }> {
  const stats = await statfs(diskPath);
  const blockSize = Number(stats.bsize);
  const blocks = Number(stats.blocks);
  const availableBlocks = Number(stats.bavail);
  return {
    totalMb: bytesToMb(blocks * blockSize),
    freeMb: bytesToMb(availableBlocks * blockSize)
  };
}

function bytesToMb(value: number): number {
  return Math.round(value / 1024 / 1024);
}
