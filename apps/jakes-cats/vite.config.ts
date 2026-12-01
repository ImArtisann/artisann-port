import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { plugin as htmlServer } from "@effect/ui/html/HtmlServerVite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));

const CLIENT_OUT_DIR = "dist/client";

/**
 * Effect UI's server rendering, which fills `index.html` from `src/entry.server.ts`. Under Alchemy
 * the Worker answers every page in dev, so the plugin keeps the document template but leaves the
 * requests to the Worker.
 */
const pages = () => {
    const plugin = htmlServer({ entry: "/src/entry.server.ts" });

    if (process.env.ALCHEMY_CLOUDFLARE_VITE_INJECTED !== "1") return plugin;

    return {
        ...plugin,
        configureServer: (server: Parameters<typeof plugin.configureServer>[0]) => {
            plugin.configureServer(server);
        },
    };
};

export default defineConfig({
    builder: {
        // The plugin builds the client and its own server bundle first; the Worker bundles the same
        // page router with the built `index.html`.
        buildApp: async (builder) => {
            const { worker } = builder.environments;

            if (worker === undefined)
                throw new Error("vite.config.ts defines no worker environment");

            await builder.build(worker);
            // The Worker renders `/` per request; a static `index.html` would answer it instead.
            rmSync(resolve(root, CLIENT_OUT_DIR, "index.html"));
        },
    },
    environments: {
        client: { build: { outDir: CLIENT_OUT_DIR } },
        // Alchemy deploys this environment (`viteEnvironments.entry` in alchemy.run.ts).
        worker: {
            consumer: "server",
            resolve: { noExternal: true },
            build: {
                ssr: true,
                outDir: "dist/worker",
                rolldownOptions: { input: { index: resolve(root, "src/worker.ts") } },
            },
        },
    },
    plugins: [tailwindcss(), pages()],
});
