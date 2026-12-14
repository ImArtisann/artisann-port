import { fileURLToPath } from "node:url";
import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { DEFAULT_ASSETS_BUCKET_NAME } from "@artisann-port/assets/config";
import { Likes } from "./src/server/database.ts";
import CatsBackend from "./src/server/worker.ts";

export default Alchemy.Stack(
    "JakesCats",
    {
        providers: Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers()),
        state: Cloudflare.state(),
    },
    Effect.gen(function* () {
        const stage = yield* Alchemy.Stage;
        const likes = yield* Likes;
        const backend = yield* CatsBackend;

        const bucketName = yield* Config.NonEmptyString("ASSETS_BUCKET_NAME").pipe(
            Config.withDefault(DEFAULT_ASSETS_BUCKET_NAME),
        );

        yield* backend.bind("photos:r2", {
            bindings: [{ type: "r2_bucket", name: "PHOTOS", bucketName }],
        });
        yield* backend.bind("visitor:ratelimit", {
            bindings: [
                {
                    type: "ratelimit",
                    name: "VISITOR_RATE_LIMIT",
                    namespaceId: "1003",
                    simple: { limit: 60, period: 60 },
                },
            ],
        });

        const websiteProps = {
            rootDir: fileURLToPath(new URL(".", import.meta.url)),
            env: { CATS: backend },
            // In dev the Vite asset handler would answer `/` with the unfilled `index.html`
            // template; the Worker renders it instead. The build ships no `index.html`.
            assets: { runWorkerFirst: ["/", "/index.html", "/api/*"] },
            // vite.config.ts builds the Worker in its own environment, beside the page renderer.
            viteEnvironments: { entry: "worker" },
        };

        const website = yield* Cloudflare.Website.Vite(
            "Website",
            stage === "prod"
                ? { ...websiteProps, domain: { name: "jakes.cat", aliases: ["www.jakes.cat"] } }
                : websiteProps,
        );

        return {
            url: website.url,
            backendUrl: backend.url,
            databaseId: likes.databaseId.as<string>(),
        };
    }),
);
