# Running CI locally

Install [Act](https://nektosact.com/installation/index.html) and ensure Docker is running, then use:

```bash
pnpm ci:act:fast
pnpm ci:act:docker
pnpm ci:act:benchmark
pnpm ci:act:runtime-memory
pnpm ci:act:all
pnpm ci:act:cleanup
```

`fast` runs the aggregate quality gate. `docker` runs the preview-image/container path and E2E suite. `benchmark` runs the manual build profiling workflow locally. `runtime-memory` builds the production image and exercises the amd64 runtime benchmark locally; hosted CI additionally measures native arm64 and a no-embedded-services attribution variant. `all` runs the full pull-request path. `cleanup` validates the manual cleanup path without calling GitHub. The wrapper supports regular clones and Git worktrees, including non-default Docker contexts. Linux dependencies are kept in Docker volumes instead of overwriting host `node_modules`. The first run downloads the Act runner and Playwright browser dependencies.

Remote caching is optional locally. Copy `.github/act/.secrets.example` to `.github/act/.secrets`, populate it with rotated credentials, and run with:

```bash
ACT_SECRET_FILE=.github/act/.secrets pnpm ci:act:all
```

Act skips GHCR publication, PR comments, GitHub cache backends, and artifact uploads. The secret file is ignored by Git.

## PR preview images

Same-repository pull requests publish an amd64 image and comment its immutable digest as soon as that build completes:

```bash
docker pull ghcr.io/homarr-labs/homarr-test:pr-<number>
```

The native arm64 build runs independently and then replaces the PR tag with a multi-platform manifest. The workflow updates the comment with both exact digests, and Docker automatically pulls the native architecture. The tag is replaced when the pull request is updated and deleted when it closes. E2E continues against the exact amd64 digest that was published first, while fork PRs use a local image because secrets and package writes are unavailable. The `homarr-test` package must be configured as public in GHCR for unauthenticated testers.

## Build benchmarks

The hosted benchmark is manual and stores timings, cache signals, Turbo traces, Next.js profiles, Docker metadata, and Playwright/E2E logs in a `benchmark-results` artifact. Select `cold`, `warm`, `app-change`, `dependency-change`, or `typecheck` plus the Next.js, TypeScript, and optional CLI modes in the workflow dispatch form; point `ref` at representative commits for the change scenarios. Local Act runs use:

```bash
pnpm ci:act:benchmark
```

## Runtime memory benchmarks

Dispatch the `runtime-memory` operation to build native amd64 and arm64 images, exercise a populated dashboard through widget polling, WebSockets, settings routes, and a ten-minute idle window, then upload cgroup, Node heap/PSS, Redis, request-latency, and cache-size checkpoints. Select the 120-minute settle option for the soak test. The form can also A/B the workspace Next.js preview against Next 16.2.9, the production bundler, and the bounded server-cache size. The hosted workflow runs amd64 without embedded task/WebSocket services for attribution. Local Act runs only the main amd64 variant:

```bash
pnpm ci:act:runtime-memory
```

## Dokploy preview cache

Keep `needs-demo` as the Dokploy preview label. Under the application's **Preview Build-time Secrets**, configure `TURBO_API`, `TURBO_TEAM`, `TURBO_TOKEN`, and `TURBO_REMOTE_CACHE_SIGNATURE_KEY`. Dokploy passes these to the Dockerfile as BuildKit secrets. Do not configure the token or signature key as Docker build arguments.

Rotate any credentials that have appeared in chat, logs, or committed configuration before enabling the cache.
