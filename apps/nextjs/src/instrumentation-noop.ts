// The normal dev server does not embed background services. The aliases in
// next.config.ts keep their production-only instrumentation imports out of
// Turbopack's development graph.
export const instrumentationNoop = true;
