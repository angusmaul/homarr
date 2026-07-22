import { describe, expect, it } from "vitest";

import { measureProcessTree, parseProcessMemoryRows } from "./process-memory.mts";

describe("process memory sampling", () => {
  it("parses the portable ps output", () => {
    expect(parseProcessMemoryRows(" 10  1  200\n11 10 300\ninvalid\n")).toEqual([
      { pid: 10, ppid: 1, rssKb: 200 },
      { pid: 11, ppid: 10, rssKb: 300 },
    ]);
  });

  it("sums the complete descendant process tree", () => {
    const rows = parseProcessMemoryRows("10 1 200\n11 10 300\n12 11 400\n13 1 900\n");

    expect(measureProcessTree(rows, 10)).toEqual({ processCount: 3, rssKb: 900 });
  });

  it("keeps descendants visible until they exit", () => {
    expect(measureProcessTree([{ pid: 11, ppid: 10, rssKb: 300 }], 10)).toEqual({ processCount: 1, rssKb: 300 });
    expect(measureProcessTree([], 10)).toEqual({ processCount: 0, rssKb: 0 });
  });
});
