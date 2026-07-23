export type RuntimeMemoryCheckpoint = {
  name: string;
  capturedAt: string;
  container: {
    currentBytes: number;
    peakBytes: number | null;
    anonymousBytes: number;
    fileBytes: number;
  };
  processes: Array<{
    pid: number;
    parentPid: number;
    rssBytes: number;
    pssBytes: number;
    command: string;
  }>;
  node: {
    pid: number;
    rssBytes: number;
    pssBytes: number;
    anonymousBytes: number;
    privateDirtyBytes: number;
    heap: {
      totalBytes: number;
      usedBytes: number;
      externalBytes: number;
      arrayBuffersBytes: number;
    } | null;
  } | null;
  redis: {
    usedMemoryBytes: number;
    peakMemoryBytes: number;
    queryCacheKeys: number;
    queryCacheBytes: number;
  } | null;
};

const readNumericLine = (input: string, key: string) => {
  const match = input.match(new RegExp(`^${key}[=:]\\s*(\\d+)`, "m"));
  return match ? Number(match[1]) : null;
};

const kibToBytes = (value: number | null) => (value === null ? null : value * 1024);

export const parseRuntimeMemorySnapshot = (name: string, output: string): RuntimeMemoryCheckpoint => {
  const currentBytes = readNumericLine(output, "memory_current");
  const anonymousBytes = readNumericLine(output, "cgroup_anon");
  const fileBytes = readNumericLine(output, "cgroup_file");
  if (currentBytes === null || anonymousBytes === null || fileBytes === null) {
    throw new Error(`Incomplete cgroup memory snapshot for ${name}`);
  }

  const nodePid = readNumericLine(output, "node_pid");
  const nodeRssKb = readNumericLine(output, "node_rss_kb");
  const nodePssKb = readNumericLine(output, "node_pss_kb");
  const nodeAnonymousKb = readNumericLine(output, "node_anon_kb");
  const nodePrivateDirtyKb = readNumericLine(output, "node_private_dirty_kb");
  const nodeHeapTotal = readNumericLine(output, "node_heap_total");
  const nodeHeapUsed = readNumericLine(output, "node_heap_used");
  const nodeExternal = readNumericLine(output, "node_external");
  const nodeArrayBuffers = readNumericLine(output, "node_array_buffers");
  const redisUsed = readNumericLine(output, "redis_used_memory");
  const redisPeak = readNumericLine(output, "redis_used_memory_peak");
  const queryCacheKeys = readNumericLine(output, "redis_query_cache_keys");
  const queryCacheBytes = readNumericLine(output, "redis_query_cache_bytes");
  const processes = output
    .split("\n")
    .filter((line) => line.startsWith("process="))
    .flatMap((line) => {
      const [pid, parentPid, rssKb, command, pssKb] = line.slice("process=".length).split("|");
      if (!pid || !parentPid || !rssKb || !command || !pssKb) return [];
      return [
        {
          pid: Number(pid),
          parentPid: Number(parentPid),
          rssBytes: Number(rssKb) * 1024,
          pssBytes: Number(pssKb) * 1024,
          command,
        },
      ];
    });

  return {
    name,
    capturedAt: new Date().toISOString(),
    container: {
      currentBytes,
      peakBytes: readNumericLine(output, "memory_peak"),
      anonymousBytes,
      fileBytes,
    },
    processes,
    node:
      nodePid === null ||
      nodeRssKb === null ||
      nodePssKb === null ||
      nodeAnonymousKb === null ||
      nodePrivateDirtyKb === null
        ? null
        : {
            pid: nodePid,
            rssBytes: kibToBytes(nodeRssKb)!,
            pssBytes: kibToBytes(nodePssKb)!,
            anonymousBytes: kibToBytes(nodeAnonymousKb)!,
            privateDirtyBytes: kibToBytes(nodePrivateDirtyKb)!,
            heap:
              nodeHeapTotal === null || nodeHeapUsed === null || nodeExternal === null || nodeArrayBuffers === null
                ? null
                : {
                    totalBytes: nodeHeapTotal,
                    usedBytes: nodeHeapUsed,
                    externalBytes: nodeExternal,
                    arrayBuffersBytes: nodeArrayBuffers,
                  },
          },
    redis:
      redisUsed === null || redisPeak === null || queryCacheKeys === null || queryCacheBytes === null
        ? null
        : {
            usedMemoryBytes: redisUsed,
            peakMemoryBytes: redisPeak,
            queryCacheKeys,
            queryCacheBytes,
          },
  };
};

export const summarizeRuntimeMemory = (checkpoints: RuntimeMemoryCheckpoint[]) => {
  const startup = checkpoints.find((checkpoint) => checkpoint.name === "startup");
  const workload = checkpoints.find((checkpoint) => checkpoint.name === "route-sweep");
  const settled = checkpoints.find((checkpoint) => checkpoint.name === "settled");
  const peakBytes = Math.max(...checkpoints.map((checkpoint) => checkpoint.container.peakBytes ?? 0));
  const growthBytes = workload && settled ? settled.container.currentBytes - workload.container.currentBytes : null;
  const growthPercent =
    workload && growthBytes !== null && workload.container.currentBytes > 0
      ? (growthBytes / workload.container.currentBytes) * 100
      : null;

  return {
    startupBytes: startup?.container.currentBytes ?? null,
    workloadBytes: workload?.container.currentBytes ?? null,
    settledBytes: settled?.container.currentBytes ?? null,
    peakBytes,
    growthBytes,
    growthPercent,
  };
};
