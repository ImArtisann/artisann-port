import { plugin as htmlServer } from "effect/ui/html/HtmlServerVite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ASSET_MANIFEST } from "@artisann-port/assets/manifest";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { fillDocumentHead } from "./src/document-head.ts";

/** The Worker wraps the server entry, so it is the server build's input. */
const WORKER_INPUT = { index: "/src/worker.ts" };

// Canvas pixel reads require same-origin images. Keep the same immutable keys as R2.
const studioSprites = (): Plugin => {
    const images = new Map<string, string>();

    for (const { key, path } of Object.values(ASSET_MANIFEST)) {
        if (path.startsWith("sprites/")) {
            images.set(
                `/${key}`,
                fileURLToPath(new URL(`../../packages/assets/images/${path}`, import.meta.url)),
            );
        }
    }

    return {
        name: "portfolio:studio-sprites",
        configureServer(server) {
            server.middlewares.use((request, _response, next) => {
                const file = images.get(request.url ?? "");

                if (file !== undefined) request.url = `/@fs/${file}`;
                next();
            });
        },
        applyToEnvironment: (environment) => environment.name === "client",
        buildStart() {
            if (this.environment.mode !== "build") return;

            for (const [url, file] of images) {
                this.emitFile({
                    type: "asset",
                    fileName: url.slice(1),
                    source: readFileSync(file),
                });
            }
        },
    };
};

/**
 * Under `alchemy dev`, Alchemy's Cloudflare plugin runs the Worker in workerd and answers pages
 * itself, so `HtmlServerVite` keeps its virtual modules but serves no pages.
 */
const pages = (): Plugin => {
    const plugin = htmlServer({
        entry: "/src/entry.server.ts",
        origin: "https://jak.es",
        serverOutDir: "dist/server",
    });

    if (process.env.ALCHEMY_CLOUDFLARE_VITE_INJECTED !== "1") return plugin;

    return {
        ...plugin,
        configureServer(server) {
            plugin.configureServer(server);
        },
    };
};

export default defineConfig(({ command, mode }) => {
    const env = loadEnv(mode, process.cwd(), "");
    const apiOrigin = env.PUBLIC_PORTFOLIO_API_URL || "https://presence.artisann.dev";

    const head = {
        traksSiteKey: (env.TRAKS_SITE_KEY ?? "").trim(),
        assetsHost: env.PUBLIC_ASSETS_HOST ?? "",
    };

    return {
        plugins: [
            studioSprites(),
            {
                name: "portfolio:document-head",
                transformIndexHtml: {
                    order: "post",
                    handler: (html) => fillDocumentHead(html, head),
                },
            },
            pages(),
            // Override HtmlServerVite's server input after its config hook runs.
            {
                name: "portfolio:worker-input",
                config: () => ({
                    environments: {
                        ssr: { build: { rolldownOptions: { input: WORKER_INPUT } } },
                    },
                }),
            },
        ],
        envPrefix: ["VITE_", "PUBLIC_"],
        environments: {
            client: { build: { outDir: "dist/client" } },
            ssr: {
                // The Worker bundle carries its dependencies; dev loads them from node_modules.
                resolve: command === "build" ? { noExternal: true } : {},
                build: { rolldownOptions: { input: WORKER_INPUT } },
            },
        },
        server: {
            proxy: {
                "/api": { target: apiOrigin, changeOrigin: true, ws: true },
                "/presence": { target: apiOrigin, changeOrigin: true, ws: true },
                "/projects": { target: apiOrigin, changeOrigin: true },
            },
        },
    };
});
