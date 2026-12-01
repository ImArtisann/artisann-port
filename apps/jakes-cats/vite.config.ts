import { readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Manifest, type Plugin, type ResolvedConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));
/** The client manifest the Worker build reads; it isn't deployed. */
const manifestOf = (outDir: string) => resolve(root, outDir, ".vite/manifest.json");
const CLIENT_ENTRY = "src/entry.ts";
const CLIENT_ASSETS = "virtual:cats/client-assets";
const RESOLVED_CLIENT_ASSETS = `\0${CLIENT_ASSETS}`;

/**
 * Gives the Worker the client entry's built file names: read from the client manifest in a
 * build, which therefore builds the client first, and the source files plus the Vite client in
 * dev.
 */
const clientAssets = (): Plugin => {
    let config: ResolvedConfig;
    return {
        name: "cats:client-assets",
        configResolved: (resolved) => {
            config = resolved;
        },
        resolveId: (id) => (id === CLIENT_ASSETS ? RESOLVED_CLIENT_ASSETS : undefined),
        load(id) {
            if (id !== RESOLVED_CLIENT_ASSETS) return;
            if (config.command === "serve")
                return `export default ${JSON.stringify({
                    entryScript: `/${CLIENT_ENTRY}`,
                    stylesheets: ["/src/styles.css"],
                    modulePreloads: [],
                    headScripts: ["/@vite/client"],
                })};`;
            const manifestPath = manifestOf(config.environments.client!.build.outDir);
            this.addWatchFile(manifestPath);
            // SAFETY: Vite writes this file in the Manifest format it exports.
            const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
            const entry = manifest[CLIENT_ENTRY];
            if (entry === undefined)
                throw new Error(`${CLIENT_ENTRY} is missing from ${manifestPath}`);
            const imported = (entry.imports ?? []).flatMap((key) => {
                const chunk = manifest[key];
                return chunk === undefined ? [] : [chunk];
            });
            return `export default ${JSON.stringify({
                entryScript: `${config.base}${entry.file}`,
                stylesheets: [entry, ...imported].flatMap((chunk) =>
                    (chunk.css ?? []).map((file) => `${config.base}${file}`),
                ),
                modulePreloads: imported.map((chunk) => `${config.base}${chunk.file}`),
                headScripts: [],
            })};`;
        },
    };
};

export default defineConfig({
    // Alchemy's Cloudflare plugin keeps this order and reads the Worker entry from the ssr input.
    builder: {
        buildApp: async (builder) => {
            const client = builder.environments.client!;
            await builder.build(client);
            await builder.build(builder.environments.ssr!);
            rmSync(resolve(manifestOf(client.config.build.outDir), ".."), { recursive: true });
        },
    },
    environments: {
        client: {
            build: {
                outDir: "dist/client",
                manifest: true,
                rolldownOptions: { input: { app: CLIENT_ENTRY } },
            },
        },
        ssr: {
            resolve: { noExternal: true },
            build: {
                ssr: true,
                outDir: "dist/server",
                rolldownOptions: { input: { index: resolve(root, "src/worker.ts") } },
            },
        },
    },
    plugins: [tailwindcss(), clientAssets()],
});
