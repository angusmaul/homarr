const benchmarkTokenHeader = "x-homarr-runtime-memory-token";

export function GET(request: Request) {
  const token = process.env.HOMARR_RUNTIME_MEMORY_BENCHMARK_TOKEN;
  if (!token || request.headers.get(benchmarkTokenHeader) !== token) {
    return new Response(undefined, { status: 404 });
  }

  return Response.json(process.memoryUsage());
}
