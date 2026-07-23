import { describe, expect, test } from "vitest";

import { parseRuntimeMemorySnapshot, summarizeRuntimeMemory } from "./runtime-memory-lib.mts";

const snapshot = (current: number, peak: number) => `memory_current=${current}
memory_peak=${peak}
cgroup_anon=100
cgroup_file=20
node_pid=42
node_rss_kb=200
node_pss_kb=180
node_anon_kb=150
node_private_dirty_kb=140
node_heap_total=120
node_heap_used=100
node_external=30
node_array_buffers=20
process=42|1|200|next-server|180
process=7|1|10|redis-server|8
redis_used_memory=30
redis_used_memory_peak=40
redis_query_cache_keys=2
redis_query_cache_bytes=12`;

describe("runtime memory benchmark parsing", () => {
  test("normalizes cgroup, smaps, and Redis values to bytes", () => {
    expect(parseRuntimeMemorySnapshot("startup", snapshot(1_000, 2_000))).toMatchObject({
      name: "startup",
      container: {
        currentBytes: 1_000,
        peakBytes: 2_000,
      },
      node: {
        pid: 42,
        rssBytes: 200 * 1024,
        pssBytes: 180 * 1024,
        heap: {
          totalBytes: 120,
          usedBytes: 100,
          externalBytes: 30,
          arrayBuffersBytes: 20,
        },
      },
      processes: [
        { pid: 42, parentPid: 1, rssBytes: 200 * 1024, pssBytes: 180 * 1024, command: "next-server" },
        { pid: 7, parentPid: 1, rssBytes: 10 * 1024, pssBytes: 8 * 1024, command: "redis-server" },
      ],
      redis: {
        usedMemoryBytes: 30,
        queryCacheKeys: 2,
        queryCacheBytes: 12,
      },
    });
  });

  test("computes settled growth from named checkpoints", () => {
    const startup = parseRuntimeMemorySnapshot("startup", snapshot(1_000, 2_000));
    const workload = parseRuntimeMemorySnapshot("route-sweep", snapshot(1_100, 2_500));
    const settled = parseRuntimeMemorySnapshot("settled", snapshot(1_200, 2_500));

    expect(summarizeRuntimeMemory([startup, workload, settled])).toEqual({
      startupBytes: 1_000,
      workloadBytes: 1_100,
      settledBytes: 1_200,
      peakBytes: 2_500,
      growthBytes: 100,
      growthPercent: 100 / 11,
    });
  });
});
