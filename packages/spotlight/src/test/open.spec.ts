import { beforeEach, describe, expect, it } from "vitest";

import { consumePendingMediaRequestSearch, openMediaRequestSearch } from "../open";

describe("media request Spotlight opening", () => {
  beforeEach(() => {
    consumePendingMediaRequestSearch();
  });

  it("keeps the latest request until the lazy Spotlight consumes it", () => {
    const options = { integrationIds: ["integration-1"], query: "dune" };

    openMediaRequestSearch({ query: "first" });
    openMediaRequestSearch(options);

    expect(consumePendingMediaRequestSearch()).toEqual(options);
    expect(consumePendingMediaRequestSearch()).toBeNull();
  });
});
