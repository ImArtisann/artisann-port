import { readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import {
    defineConfig,
    loadEnv,
    type Manifest,
    type Plugin,
    type ResolvedConfig,
    type Rolldown,
} from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));
/** The client manifest the Worker build reads; it isn't deployed. */
const manifestOf = (outDir: string) => resolve(root, outDir, ".vite/manifest.json");
const CLIENT_ENTRY = "src/entry.ts";
const WORKER_ENTRY = "src/worker.ts";
const CLIENT_ASSETS = "virtual:portfolio/client-assets";
const RESOLVED_CLIENT_ASSETS = `\0${CLIENT_ASSETS}`;
/** The origin the build prerenders `/` at; the page's canonical URL. */
const PRERENDER_URL = "https://www.artisann.dev/";

interface WorkerModule {
    readonly default: {
        readonly fetch: (
            request: Request,
            env: { readonly PORTFOLIO: { fetch(request: Request): Promise<Response> } },
        ) => Promise<Response>;
    };
}

/** The prerender and the dev server read no backend path: Vite proxies those in dev. */
const noBackend = {
    PORTFOLIO: {
        fetch: (request: Request) =>
            Promise.reject(new Error(`No backend serves ${new URL(request.url).pathname} here`)),
    },
};

/**
 * Gives the Worker the client entry's built file names: read from the client manifest in a
 * build, which therefore builds the client first, and the source files plus the Vite client in
 * dev.
 */
const clientAssets = (): Plugin => {
    let config: ResolvedConfig;
    return {
        name: "portfolio:client-assets",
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

const workerEntryFile = (
    output:
        | Rolldown.RolldownOutput
        | ReadonlyArray<Rolldown.RolldownOutput>
        | Rolldown.RolldownWatcher,
) => {
    const bundles = Array.isArray(output) ? output : [output];
    const entries = bundles.flatMap((bundle: Rolldown.RolldownOutput | Rolldown.RolldownWatcher) =>
        "output" in bundle
            ? bundle.output.filter(
                  (file): file is Rolldown.OutputChunk => file.type === "chunk" && file.isEntry,
              )
            : [],
    );
    const [entry, ...others] = entries;
    if (entry === undefined || others.length > 0)
        throw new Error(`The Worker build emitted ${entries.length} entry chunks, not one`);
    return entry.fileName;
};

/**
 * Answers a standalone dev request with the Worker's own handler, loaded through Vite. Under
 * `alchemy dev` the injected Cloudflare plugin runs the Worker in workerd instead.
 */
const devPages = (): Plugin => ({
    name: "portfolio:dev-pages",
    configureServer: (server) => () => {
        server.middlewares.use((incoming: IncomingMessage, outgoing: ServerResponse, next) => {
            const headers = new Headers();
            for (const [name, value] of Object.entries(incoming.headers))
                if (value !== undefined)
                    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
            const request = new Request(
                new URL(incoming.url ?? "/", `http://${incoming.headers.host ?? "localhost"}`),
                { method: incoming.method ?? "GET", headers },
            );
            // SAFETY: `src/worker.ts` default-exports the Worker's fetch handler.
            const worker = server.ssrLoadModule(`/${WORKER_ENTRY}`) as Promise<WorkerModule>;
            worker
                .then((module) => module.default.fetch(request, noBackend))
                .then(async (response) => {
                    outgoing.statusCode = response.status;
                    response.headers.forEach((value, name) => outgoing.setHeader(name, value));
                    outgoing.end(Buffer.from(await response.arrayBuffer()));
                })
                .catch(next);
        });
    },
});

/**
 * With `appType: "custom"`, `vite preview` serves `dist/client` without an HTML fallback, so `/`
 * would 404. Send it to the prerendered page, as Cloudflare's assets do; other paths keep theirs.
 */
const previewHome = (): Plugin => ({
    name: "portfolio:preview-home",
    configurePreviewServer: (server) => {
        server.middlewares.use((incoming: IncomingMessage, _outgoing, next) => {
            const url = incoming.url ?? "/";
            if (url === "/" || url.startsWith("/?")) incoming.url = `/index.html${url.slice(1)}`;
            next();
        });
    },
});

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, process.cwd(), "");
    const apiOrigin = env.PUBLIC_PORTFOLIO_API_URL || "https://presence.artisann.dev";
    return {
        appType: "custom",
        // Alchemy's Cloudflare plugin keeps this order and reads the Worker entry from the ssr input.
        builder: {
            buildApp: async (builder) => {
                const client = builder.environments.client!;
                const worker = builder.environments.ssr!;
                await builder.build(client);
                const output = await builder.build(worker);
                const clientDir = resolve(client.config.root, client.config.build.outDir);
                rmSync(resolve(manifestOf(client.config.build.outDir), ".."), { recursive: true });
                // The static asset serves `/`: render it once through the built Worker.
                const workerFile = resolve(
                    worker.config.root,
                    worker.config.build.outDir,
                    workerEntryFile(output),
                );
                // SAFETY: the Worker build's entry is `src/worker.ts`.
                const built = (await import(pathToFileURL(workerFile).href)) as WorkerModule;
                const response = await built.default.fetch(new Request(PRERENDER_URL), noBackend);
                if (response.status !== 200)
                    throw new Error(`Prerendering / answered ${response.status}`);
                writeFileSync(resolve(clientDir, "index.html"), await response.text());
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
                    copyPublicDir: false,
                    outDir: "dist/server",
                    rolldownOptions: { input: { index: resolve(root, WORKER_ENTRY) } },
                },
            },
        },
        plugins: [
            tailwindcss(),
            clientAssets(),
            process.env.ALCHEMY_CLOUDFLARE_VITE_INJECTED === "1" ? null : devPages(),
            previewHome(),
        ],
        envPrefix: ["VITE_", "PUBLIC_"],
        define: { "import.meta.env.TRAKS_SITE_KEY": JSON.stringify(env.TRAKS_SITE_KEY ?? "") },
        server: {
            proxy: {
                "/api": { target: apiOrigin, changeOrigin: true, ws: true },
                "/presence": { target: apiOrigin, changeOrigin: true, ws: true },
                "/projects": { target: apiOrigin, changeOrigin: true },
            },
        },
    };
});
