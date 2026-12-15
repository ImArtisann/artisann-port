import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";

export const portfolioDomain = "jak.es";

export const portfolioOrigin = `https://${portfolioDomain}`;

export const portfolioWebsite = Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;

    const backend = yield* Cloudflare.Worker.ref("PortfolioBackend", {
        stack: "ArtisannPortfolioPresence",
        stage,
    });

    // Dev serves the source template as an asset. Production serves the prerendered home page.
    const { dev } = yield* Alchemy.AlchemyContext;
    const homeWorkerFirst = dev ? ["/", "/index.html"] : [];

    return {
        rootDir: "apps/web",
        memo: {
            workspaces: [
                { cwd: "../../packages/assets" },
                { cwd: "../../packages/presence" },
                { cwd: "../../packages/portfolio-domain" },
            ],
        },
        env: { PORTFOLIO: backend },
        assets: { runWorkerFirst: [...homeWorkerFirst, "/api/*", "/presence", "/projects/*"] },
    };
});

export const portfolioRedirect = {
    action: "redirect",
    enabled: true,
    actionParameters: {
        fromValue: {
            targetUrl: { expression: `concat("${portfolioOrigin}", http.request.uri.path)` },
            preserveQueryString: true,
            statusCode: 301,
        },
    },
} as const;
