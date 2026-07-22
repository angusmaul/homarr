export type NumericSummary = {
  count: number;
  medianMs: number | null;
  p95Ms: number | null;
  standardDeviationMs: number | null;
  outliersMs: number[];
};

export type RequestTiming = {
  totalMs: number | null;
  proxyMs: number | null;
  frameworkMs: number | null;
  applicationMs: number | null;
};

export type RouteValidationOptions = {
  label: string;
  requireCompileEvidence?: boolean;
  expectedStatus?: number;
};

export type BrowserValidationOptions = {
  label: string;
  measureBoard: boolean;
  requireInteraction?: boolean;
};

export const processTerminationTarget = (pid: number, platform = process.platform) =>
  platform === "win32" ? pid : -pid;

export const describeError = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  const cause = "cause" in error ? error.cause : undefined;
  return cause === undefined ? error.message : `${error.message}; cause: ${describeError(cause)}`;
};

export const parseCookiePair = (entry: string): [string, string] | null => {
  const separatorIndex = entry.indexOf("=");
  if (separatorIndex <= 0) return null;
  return [entry.slice(0, separatorIndex), entry.slice(separatorIndex + 1)];
};

export const parseDuration = (value: string, unit: string | undefined) =>
  Math.round(Number(value) * (unit?.toLowerCase() === "s" ? 1_000 : 1));

export const compileDuration = (output: string, target: string) => {
  const lines = output.split(/\r?\n/).filter((line) => {
    if (target === "/") return /\bGET\s+\/\s/.test(line);
    return line.toLowerCase().includes(target.toLowerCase());
  });
  for (const line of lines.toReversed()) {
    const match = line.match(/(?:compiled|compiling).*?in\s+(\d+(?:\.\d+)?)\s*(ms|s)?/i);
    if (match) return parseDuration(match[1] ?? "0", match[2]);
  }
  return null;
};

export const requestTiming = (output: string, targetUrl: string): RequestTiming | null => {
  const target = new URL(targetUrl).pathname || "/";
  const escapedTarget = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const requestLine = output
    .split(/\r?\n/)
    .toReversed()
    .find((line) => new RegExp(`\\bGET\\s+${escapedTarget}\\s`).test(line));
  if (!requestLine) return null;

  const totalMatch = requestLine.match(/\bin\s+(\d+(?:\.\d+)?)\s*(ms|s)\b/i);
  const proxyMatch = requestLine.match(/proxy\.ts:\s*(\d+(?:\.\d+)?)\s*(ms|s)/i);
  const frameworkMatch = requestLine.match(/next\.js:\s*(\d+(?:\.\d+)?)\s*(ms|s)/i);
  const applicationMatch = requestLine.match(/application-code:\s*(\d+(?:\.\d+)?)\s*(ms|s)/i);
  return {
    totalMs: totalMatch ? parseDuration(totalMatch[1] ?? "0", totalMatch[2]) : null,
    proxyMs: proxyMatch ? parseDuration(proxyMatch[1] ?? "0", proxyMatch[2]) : null,
    frameworkMs: frameworkMatch ? parseDuration(frameworkMatch[1] ?? "0", frameworkMatch[2]) : null,
    applicationMs: applicationMatch ? parseDuration(applicationMatch[1] ?? "0", applicationMatch[2]) : null,
  };
};

export const normalizeTrpcPath = (requestUrl: string) => {
  try {
    const url = new URL(requestUrl, "http://benchmark.invalid");
    url.searchParams.delete("input");
    return url.pathname + url.search;
  } catch {
    return requestUrl;
  }
};

export const countDuplicateTrpcPaths = (requestUrls: string[]) => {
  const paths = requestUrls.map(normalizeTrpcPath);
  return Math.max(0, paths.length - new Set(paths).size);
};

export const values = (numbers: Array<number | null | undefined>) =>
  numbers.filter((value): value is number => typeof value === "number" && value >= 0).toSorted((a, b) => a - b);

export const summarize = (numbers: Array<number | null | undefined>): NumericSummary => {
  const sorted = values(numbers);
  if (sorted.length === 0) {
    return { count: 0, medianMs: null, p95Ms: null, standardDeviationMs: null, outliersMs: [] };
  }

  const medianIndex = Math.floor(sorted.length / 2);
  const p95Index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  const mean = sorted.reduce((total, value) => total + value, 0) / sorted.length;
  const variance = sorted.reduce((total, value) => total + (value - mean) ** 2, 0) / sorted.length;
  const firstQuartile = sorted[Math.floor((sorted.length - 1) * 0.25)] ?? 0;
  const thirdQuartile = sorted[Math.floor((sorted.length - 1) * 0.75)] ?? 0;
  const iqr = thirdQuartile - firstQuartile;
  const outlierLimit = thirdQuartile + Math.max(1, iqr * 1.5);

  return {
    count: sorted.length,
    medianMs: sorted[medianIndex] ?? 0,
    p95Ms: sorted[p95Index] ?? 0,
    standardDeviationMs: Math.round(Math.sqrt(variance)),
    outliersMs: sorted.filter((value) => value > outlierLimit),
  };
};

export const validateRouteMeasurement = (
  measurement: {
    status: number;
    durationMs: number;
    serverRequestMs: number | null;
    frameworkMs: number | null;
    routeCompileMs: number | null;
    proxyCompileMs: number | null;
  },
  options: RouteValidationOptions,
) => {
  const errors: string[] = [];
  const expectedStatus = options.expectedStatus ?? 200;
  if (measurement.status !== expectedStatus) {
    errors.push(`expected HTTP ${expectedStatus}, received ${measurement.status}`);
  }
  if (measurement.durationMs < 0) errors.push("client request duration is negative");
  if (measurement.serverRequestMs === null) errors.push("Next did not emit a matching request timing line");
  if (
    options.requireCompileEvidence !== false &&
    measurement.routeCompileMs === null &&
    measurement.proxyCompileMs === null &&
    measurement.frameworkMs === null
  ) {
    errors.push("no proxy or route compilation line was observed");
  }
  return errors.map((error) => `${options.label}: ${error}`);
};

export const validateBrowserMeasurement = (
  measurement: {
    responseStatus: number | null;
    responseMs: number;
    domContentLoadedMs: number;
    boardHydratedMs: number | null;
    firstInteractionMs: number | null;
    error?: string;
  },
  options: BrowserValidationOptions,
) => {
  const errors: string[] = [];
  if (measurement.error) errors.push(measurement.error);
  if (measurement.responseStatus === null) errors.push("browser navigation returned no response");
  else if (measurement.responseStatus < 200 || measurement.responseStatus >= 300)
    errors.push(`browser navigation returned HTTP ${measurement.responseStatus}`);
  if (measurement.responseMs < 0) errors.push("browser response timing is missing");
  if (measurement.domContentLoadedMs < 0) errors.push("DOMContentLoaded timing is missing");
  if (options.measureBoard && measurement.boardHydratedMs === null) errors.push("board hydration marker is missing");
  if (options.measureBoard && options.requireInteraction !== false && measurement.firstInteractionMs === null)
    errors.push("first interaction timing is missing");
  return errors.map((error) => `${options.label}: ${error}`);
};

export const validateHmrMeasurement = (
  measurement: { editToReadyMs: number | null; error?: string },
  label: string,
) => {
  const errors: string[] = [];
  if (measurement.error) errors.push(measurement.error);
  if (measurement.editToReadyMs === null) errors.push("HMR completion timing is missing");
  return errors.map((error) => `${label}: ${error}`);
};
