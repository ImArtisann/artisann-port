import {
    plugin as htmlServer,
    type Plugin as HtmlServerPlugin,
} from "@effect/ui/html/HtmlServerVite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { fillDocumentHead, type DocumentHeadSettings } from "./src/document-head.ts";
import { styles as noteStyles } from "./src/notes/components/Notes.ts";

/** The Worker wraps the server entry, so it is the server build's input. */
const WORKER_INPUT = { index: "/src/worker.ts" };

/** Runs after Vite's own HTML processing, so the notes' styles stay as written. */
const documentHead = (settings: DocumentHeadSettings): Plugin => ({
    name: "portfolio:document-head",
    transformIndexHtml: { order: "post", handler: (html) => fillDocumentHead(html, settings) },
});

/** Runs after `HtmlServerVite`'s `config`, which names its own server module as the input. */
const workerInput = (): Plugin => ({
    name: "portfolio:worker-input",
    config: () => ({
        environments: { ssr: { build: { rolldownOptions: { input: WORKER_INPUT } } } },
    }),
});

/**
 * Under `alchemy dev`, Alchemy's Cloudflare plugin runs the Worker in workerd and answers pages
 * itself, so `HtmlServerVite` keeps its virtual modules but serves no pages.
 */
const pagesOutsideAlchemy = (plugin: HtmlServerPlugin): Plugin =>
    process.env.ALCHEMY_CLOUDFLARE_VITE_INJECTED === "1"
        ? {
              ...plugin,
              configureServer: (server) => {
                  plugin.configureServer(server);
              },
          }
        : plugin;

export default defineConfig(({ command, mode }) => {
    const env = loadEnv(mode, process.cwd(), "");
    const apiOrigin = env.PUBLIC_PORTFOLIO_API_URL || "https://presence.artisann.dev";

    return {
        plugins: [
            tailwindcss(),
            documentHead({
                traksSiteKey: (env.TRAKS_SITE_KEY ?? "").trim(),
                assetsHost: env.PUBLIC_ASSETS_HOST ?? "",
                noteStyles,
            }),
            // The prerendered page is requested at the site's origin, its canonical URL.
            pagesOutsideAlchemy(
                htmlServer({
                    entry: "/src/entry.server.ts",
                    origin: "https://www.artisann.dev",
                    serverOutDir: "dist/server",
                }),
            ),
            workerInput(),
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
