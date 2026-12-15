# Jake's portfolio

Explore my pixel-art studio at [jak.es](https://jak.es/). Select the ultrawide
monitor to browse my projects or the bookshelf to see photos of Milo and Luna.

## Requirements

Use Node.js 22.18 or later and pnpm 10.22.0.

## Install

1. Export `HUGE_ICONS_TOKEN` and `MOTION_TOKEN` for the private registries in
   `.npmrc`.
2. In the repository root, run `pnpm install --frozen-lockfile`.

## Run the site locally

```sh
pnpm run dev:web
```

Open the **Local** URL that Vite prints. Choose **Explore** to navigate the
room. The site reads live data by default. Use an isolated backend before
posting notes.

## Documentation

- [Update the studio artwork](docs/operations.md#update-studio-art)
- [Discord, deployment, and data migration](docs/operations.md)
- [Workspace reference](docs/workspace.md)
