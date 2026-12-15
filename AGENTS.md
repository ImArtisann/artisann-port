# Repository Guidelines

## Project overview

This workspace runs Jake's pixel-art portfolio at [jak.es](https://jak.es/),
[jakes.cat](https://jakes.cat/), and an owner-only Discord bot. Follow the
[workspace reference](docs/workspace.md) for the area you change. Read
[Portfolio operations](docs/operations.md) before changing a backend or the bot.

## Architecture and data flow

- `apps/web` prerenders the studio with published content. The browser hydrates
  it, watches `PublishedContent` at `/api/domain`, and listens to `/presence`. A
  stale connection clears live playback but retains the last song.
- PortfolioBackend owns content, moderation decisions, and shared photo writes.
  The Discord bot uses authenticated HTTP. Keep writer credentials and pending
  note text out of public responses. Never edit the KV projection directly.
- Cats renders each request with the `jc_visitor` cookie. Keep visitor IDs
  private. Both sites use the same photo owner. Preserve the existing storage
  identities and migration fences.

## Key directories

- `apps/web/src/studio/`: destinations in `scene.ts`, camera and focus in
  `renderer.ts`, close-ups in `CloseUp.ts`, and the portfolio in `Zen.ts`.
- `packages/assets/`: editable artwork, runtime sprite links, and WebP files.
  Start sprite changes in `Pencil/set-up-sprites.pen` using Pencil MCP. Check
  the document URI before editing. Never read or grep `.pen` files directly.
  Follow [Update studio art](docs/operations.md#update-studio-art).
- `packages/portfolio-domain/` and `packages/cats-domain/`: pure models. Keep
  authorization and I/O in `packages/presence/` and
  `apps/jakes-cats/src/server/`.
- `apps/discord/src/`: owner commands, moderation, photo uploads, and presence.

## Development commands

Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm run dev:web
pnpm run check
pnpm run lint
pnpm run integrity
pnpm run test --run apps/web/__tests__/worker.test.ts
pnpm --dir packages/assets run verify
node apps/web/scripts/with-seed-content.ts pnpm run build
```

`dev:web` reads production by default. `pnpm run dev` also starts Discord. Never
start a second bot for the same application. Use isolated bindings for mutation
tests. Deployment, uploads, and migrations require separate approval.

## Code conventions and common patterns

- Use strict TypeScript and `.ts` extensions on relative imports. Match the
  existing Effect UI component names and use kebab-case for backend modules.
- In `Studio.ts`, handle messages in `update` and render from `activity`,
  `view`, and `detail`. Keep browser subscriptions out of server rendering.
- Validate external data with Effect `Schema`. Use `Schema.TaggedError` for
  expected failures and `Effect.catchTag` for recovery. Provide services with
  `Layer` at the application boundary. Scope subscriptions and finalizers.
- Supervise long fibers: log the cause, retry on a bounded cadence. Redact
  credentials and private data. Do not suppress lint or type errors.

## Important files

For site changes, check `apps/web/index.html`, `apps/web/vite.config.ts`, and
`apps/web/src/{main,entry.server,worker}.ts`. Keep HTTP contracts and their
clients in sync. Do not restore the removed `/rpc` routes. The root
`alchemy.run.ts` deploys `JakesStudio/Site` for `jak.es`. `stacks/redirects.ts`
keeps the legacy `ArtisannPortfolio` Worker and `artisann.dev` redirects.

## Runtime and tooling preferences

Use Node.js 22.18 or later and pnpm 10.22.0. Pin shared versions in
`pnpm-workspace.yaml`. Use `effect/ui` from Effect 4, not `@effect/ui`. Vite+
reads the root `vite.config.ts`. Do not edit generated manifests or vendored
lint plugins by hand. Keep registry tokens and `.env` files private.

## Testing and QA

Use `vite-plus/test` in the owning module's `__tests__/` directory. Run affected
files from the root and check the reported file count. Use isolated bindings,
`TestClock`, and `Deferred` instead of module mocks or sleeps. No coverage
threshold is configured. Check changed studio interactions in the browser,
including keyboard navigation, Escape, and focus after closing a view.
