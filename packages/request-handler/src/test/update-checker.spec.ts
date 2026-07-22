// @vitest-environment node

import type { RestEndpointMethodTypes } from "@octokit/plugin-rest-endpoint-methods";
import { Octokit } from "octokit";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { getAvailableUpdatesAsync, updateCheckerRequestHandler } from "../update-checker";

const mockEnv = vi.hoisted(() => ({
  NO_EXTERNAL_CONNECTION: false,
}));

vi.mock("@homarr/common/env", () => ({
  env: mockEnv,
}));

vi.mock("octokit", () => {
  const mockOctokit = {
    rest: {
      repos: {
        listReleases: vi.fn(),
      },
    },
  };
  return {
    Octokit: class {
      rest = mockOctokit.rest;
    },
  };
});

describe("getAvailableUpdatesAsync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnv.NO_EXTERNAL_CONNECTION = false;
    updateCheckerRequestHandler.invalidateCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("should not cache an initial provider failure", async () => {
    const listReleasesSpy = vi.spyOn(new Octokit().rest.repos, "listReleases");
    listReleasesSpy.mockRejectedValue(new Error("API rate limit exceeded"));
    const handler = updateCheckerRequestHandler.handler({});

    await expect(handler.getDataAsync()).rejects.toThrow("API rate limit exceeded");
    await expect(handler.getDataAsync()).rejects.toThrow("API rate limit exceeded");

    expect(listReleasesSpy).toHaveBeenCalledTimes(2);
  });

  test("should serve stale updates without extending their cache lifetime", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const listReleasesSpy = vi.spyOn(new Octokit().rest.repos, "listReleases");
    listReleasesSpy
      .mockResolvedValueOnce({
        data: fakeReleases(["v99.0.0", false]),
        status: 200,
        headers: {},
        url: "",
      })
      .mockRejectedValue(new Error("API rate limit exceeded"));
    const handler = updateCheckerRequestHandler.handler({});

    const fresh = await handler.getDataAsync();
    nowSpy.mockReturnValue(60 * 60 * 1_000 + 1_001);
    const firstStaleFallback = await handler.getDataAsync();
    const secondStaleFallback = await handler.getDataAsync();

    expect(firstStaleFallback).toEqual(fresh);
    expect(secondStaleFallback).toEqual(fresh);
    expect(listReleasesSpy).toHaveBeenCalledTimes(3);
  });

  test("should return available non pre-release updates", async () => {
    // Arrange
    const currentVersion = "v1.2.3";
    const releases = fakeReleasesWithPrereleases();
    const listReleasesSpy = vi.spyOn(new Octokit().rest.repos, "listReleases");
    listReleasesSpy.mockReturnValue(Promise.resolve({ data: releases, status: 200, headers: {}, url: "" }));

    // Act
    const result = await getAvailableUpdatesAsync(currentVersion);

    // Assert
    expect(result.map((update) => update.tagName)).toEqual(["v1.3.0", "v1.2.4"]);
    expect(listReleasesSpy).toHaveBeenCalledWith({
      owner: "homarr-labs",
      repo: "homarr",
    });
  });

  test("should return all available updates", async () => {
    // Arrange
    const currentVersion = "v1.2.4-beta.2";
    const releases = fakeReleasesWithPrereleases();
    const listReleasesSpy = vi.spyOn(new Octokit().rest.repos, "listReleases");
    listReleasesSpy.mockReturnValue(Promise.resolve({ data: releases, status: 200, headers: {}, url: "" }));

    // Act
    const result = await getAvailableUpdatesAsync(currentVersion);

    // Assert
    expect(result.map((update) => update.tagName)).toEqual([
      "v1.3.1-beta.1",
      "v1.3.0",
      "v1.3.0-beta.1",
      "v1.2.4",
      "v1.2.4-beta.3",
    ]);
    expect(listReleasesSpy).toHaveBeenCalledWith({
      owner: "homarr-labs",
      repo: "homarr",
      query: undefined,
    });
  });

  test("should skip releases with invalid semver tags", async () => {
    // Arrange
    const currentVersion = "v1.2.3";
    const releases = fakeReleases(["v1.2.4", false], ["invalid-tag", false], ["v1.3.0", false]);
    const listReleasesSpy = vi.spyOn(new Octokit().rest.repos, "listReleases");
    listReleasesSpy.mockReturnValue(Promise.resolve({ data: releases, status: 200, headers: {}, url: "" }));

    // Act
    const result = await getAvailableUpdatesAsync(currentVersion);

    // Assert
    expect(result.map((update) => update.tagName)).toEqual(["v1.3.0", "v1.2.4"]);
  });

  test("should throw error for invalid current version", async () => {
    // Arrange
    const currentVersion = "invalid-version";

    // Act
    const act = () => getAvailableUpdatesAsync(currentVersion);

    // Assert
    await expect(act()).rejects.toThrow("non semantic current version");
  });

  test("should return empty array when NO_EXTERNAL_CONNECTION=true", async () => {
    // Arrange
    mockEnv.NO_EXTERNAL_CONNECTION = true;
    const currentVersion = "v1.0.0";

    // Act
    const result = await getAvailableUpdatesAsync(currentVersion);

    // Assert
    expect(result).toEqual([]);
  });

  test("should propagate GitHub API auth errors without blocking callers", async () => {
    const currentVersion = "v1.2.3";
    const listReleasesSpy = vi.spyOn(new Octokit().rest.repos, "listReleases");
    listReleasesSpy.mockRejectedValue(new Error("Bad credentials"));

    await expect(getAvailableUpdatesAsync(currentVersion)).rejects.toThrow("Bad credentials");
  });

  test("should propagate GitHub API quota exhausted errors without blocking callers", async () => {
    const currentVersion = "v1.2.3";
    const listReleasesSpy = vi.spyOn(new Octokit().rest.repos, "listReleases");
    listReleasesSpy.mockRejectedValue(
      new Error("Request quota exhausted for request GET /repos/{owner}/{repo}/releases"),
    );

    await expect(getAvailableUpdatesAsync(currentVersion)).rejects.toThrow("quota exhausted");
  });
});

const fakeReleases = (...inputs: [string, boolean][]) => inputs.map(fakeRelease);
const fakeRelease = ([tagName, isPrerelease]: [string, boolean]) =>
  ({
    tag_name: tagName,
    html_url: `https://github.com/homarr-labs/homarr/releases/tag/${tagName}`,
    name: tagName,
    body_html: undefined,
    prerelease: isPrerelease,
  }) as RestEndpointMethodTypes["repos"]["listReleases"]["response"]["data"][number];

const fakeReleasesWithPrereleases = () =>
  fakeReleases(
    ["v1.1.0", false],
    ["v1.2.2", false],
    ["v1.2.3", false],
    ["v1.2.4-beta.1", true],
    ["v1.2.4-beta.2", true],
    ["v1.2.4-beta.3", true],
    ["v1.2.4", false],
    ["v1.3.0-beta.1", true],
    ["v1.3.0", false],
    ["v1.3.1-beta.1", true],
  );
