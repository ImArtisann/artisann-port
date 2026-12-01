# anti-slop provenance

## Source

- Repository: https://github.com/K-Mistele/anti-slop
- Commit: `13b020367525e8c6efe6cede8f387697b2a8d907`
- Path: `skills/install-anti-slop/assets/anti-slop/`
- Installed through the `install-anti-slop` skill (`skills-lock.json`).
- Verified on 2026-12-01: all 99 copied files matched the upstream tree at that
  commit by git blob hash before the deviations below.

This directory holds the pristine upstream bytes (tabs, upstream formatting).
`tools/oxlint/**` is excluded from `vp fmt` and `vp lint`. Do not reformat it:
pristine bytes keep the next update a three-way merge.

## Base for the next update

The base for the next update is commit `13b0203` plus the deviations below.

The installation replaced here had no provenance record. It was an older
upstream snapshot, reformatted to the repository style, with no local rule
changes found in a whitespace-insensitive review. Its upstream commit is
unknown.

## Local deviations

- `plugins/landmines.ts` imports `@interfere/landmines` instead of
  `@interfere/landmines/testing`. No published version (0.4.0 is the latest)
  exports a `./testing` subpath. The root export holds the four rules this
  repository enables.

## Registered entry points (`vite.config.ts`)

| Plugin name                  | Specifier                    |
| ---------------------------- | ---------------------------- |
| `anti-slop`                  | `index.ts`                   |
| `effect` (cevr)              | `plugins/effect.ts`          |
| `anti-slop-effect`           | `effect/index.ts`            |
| `landmines`                  | `plugins/landmines.ts`       |
| `ai-guard`                   | `plugins/ai-guard.ts`        |
| `enfect`                     | `plugins/enfect.ts`          |
| `anti-slop-effect-jev`       | `jev/plugin.ts`              |
| `anti-slop-martinfowler-jev` | `martinfowler/jev-plugin.ts` |

Present but not registered: `xstate/` (no direct `xstate` dependency),
`martinfowler/index.ts` (free AST smells), and `diff-rules/` (not opted in).

## Repository policy

- `anti-slop/no-conditional-empty-object-spread` was renamed upstream to the
  broader `anti-slop/no-conditional-spread`. The configuration uses the new
  name.
- `anti-slop-effect/no-static-effect-service-forwarders` and
  `anti-slop-effect/prefer-effect-match` replace the same-named rules in the
  repository's own `tools/oxlint/effect` plugin. Those local rules stay in the
  plugin but are no longer enabled.
- The repository's own plugin (`tools/oxlint/effect`) is registered as
  `local-effect`, because `effect` is the cevr plugin's name.
- The cevr `effect/*` rules are the ten the skill lists for Effect 4.1 or later.
  `effect/noUnboundedConcurrency` is off in tests.
- Every rule is enabled without `mode: "changed"`. Existing findings were left
  for a separate cleanup.

## oxlint-plugin-jev

- Vendored build: `tools/oxlint/oxlint-plugin-jev/`.
- Fork: https://github.com/K-Mistele/oxlint-plugin-jev at commit
  `fac16262dfcf13f5733a7b391d34d2f6e4b626fb`. This matches the
  `vendor/oxlint-plugin-jev` submodule of anti-slop at `13b0203`.
- Installed as `"oxlint-plugin-jev": "file:tools/oxlint/oxlint-plugin-jev"`.

## Dependencies

All are exact-pinned root development dependencies:

- `@oxlint/plugins` 1.88.0 (unchanged; matches the `oxlint` that vite-plus
  1.3.0 pins)
- `@interfere/landmines` 0.4.0
- `eslint-plugin-ai-guard` 1.4.7
- `@typescript-eslint/parser` 8.74.0
- `eslint` 10.16.0 (peer of `eslint-plugin-ai-guard`; Bun did not install it)
- `@enfect/oxlint` 0.10.1
- `oxlint-plugin-effect` 0.32.4. It depends on `@oxlint/plugins` ^1.94, but it
  loads and reports under the `oxlint` 1.88.0 that vite-plus 1.3.0 runs.

## Known limitations

- `bun run integrity` runs two halves. The anti-slop half works: it reported a
  suppression without a reason in a probe. Its config-weakening check reads
  only `.oxlintrc*` and `oxlint.config.*`, so it does not inspect the `lint`
  block in `vite.config.ts`.
- The `ai-guard integrity` half cannot parse TypeScript here.
  `@typescript-eslint/parser` 8.74.0 throws on load under the root TypeScript
  7.0.2, and ai-guard then skips `.ts`/`.tsx` files. In a probe, a newly
  skipped test passed unreported. A fix needs the parser to resolve
  TypeScript 6, for example from a workspace package that pins it (as
  `apps/web` does), or typescript-eslint support for TypeScript 7.
