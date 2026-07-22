import { execFile } from "node:child_process";

export interface ProcessMemoryRow {
  pid: number;
  ppid: number;
  rssKb: number;
}

export interface ProcessTreeMemory {
  currentRssKb: number;
  peakProcessCount: number;
  peakRssKb: number;
  processCount: number;
  samples: number;
}

export const parseProcessMemoryRows = (output: string): ProcessMemoryRow[] =>
  output
    .split("\n")
    .map((line) => line.trim().split(/\s+/, 3).map(Number))
    .filter(
      (values): values is [number, number, number] =>
        values.length === 3 && values.every((value) => Number.isFinite(value) && value >= 0),
    )
    .map(([pid, ppid, rssKb]) => ({ pid, ppid, rssKb }));

export const measureProcessTree = (rows: ProcessMemoryRow[], rootPid: number) => {
  const descendants = new Set([rootPid]);
  let changed = true;

  while (changed) {
    changed = false;
    for (const row of rows) {
      if (!descendants.has(row.pid) && descendants.has(row.ppid)) {
        descendants.add(row.pid);
        changed = true;
      }
    }
  }

  const processes = rows.filter((row) => descendants.has(row.pid));
  return {
    processCount: processes.length,
    rssKb: processes.reduce((total, row) => total + row.rssKb, 0),
  };
};

const readProcessMemoryRows = () =>
  new Promise<ProcessMemoryRow[]>((resolveRows) => {
    if (process.platform === "win32") {
      resolveRows([]);
      return;
    }

    try {
      execFile("ps", ["-axo", "pid=,ppid=,rss="], { maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
        resolveRows(error ? [] : parseProcessMemoryRows(stdout));
      });
    } catch {
      resolveRows([]);
    }
  });

export const createProcessTreeMemorySampler = (rootPid: number, intervalMs = 100) => {
  let currentRssKb = 0;
  let peakProcessCount = 0;
  let peakRssKb = 0;
  let processCount = 0;
  let samples = 0;
  let pending: Promise<void> | null = null;

  const sample = () => {
    if (pending !== null) return pending;

    pending = readProcessMemoryRows()
      .then((rows) => {
        const measurement = measureProcessTree(rows, rootPid);
        if (measurement.processCount === 0) return;

        currentRssKb = measurement.rssKb;
        processCount = measurement.processCount;
        peakRssKb = Math.max(peakRssKb, measurement.rssKb);
        peakProcessCount = Math.max(peakProcessCount, measurement.processCount);
        samples += 1;
      })
      .finally(() => {
        pending = null;
      });

    return pending;
  };

  const result = (): ProcessTreeMemory | null =>
    samples === 0 ? null : { currentRssKb, peakProcessCount, peakRssKb, processCount, samples };

  const timer = setInterval(() => void sample(), intervalMs);
  timer.unref();
  void sample();

  return {
    async snapshot() {
      await sample();
      return result();
    },
    async stop() {
      clearInterval(timer);
      await pending;
      return result();
    },
  };
};
