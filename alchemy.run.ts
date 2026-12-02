import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Only the production stage owns the public domain and the apex redirect. */
const isProductionStage = Schema.is(Schema.Literal("prod"));

export default Alchemy.Stack(
    "ArtisannPortfolio",
    { providers: Cloudflare.providers(), state: Cloudflare.state() },
    Effect.gen(function* () {
        const stage = yield* Alchemy.Stage;

        const backend = yield* Cloudflare.Worker.ref("PortfolioBackend", {
            stack: "ArtisannPortfolioPresence",
            stage,
        });

        // Under `alchemy dev` the asset layer would answer the home document with the source
        // `index.html` template, so the Worker renders it. Deployed, it's the prerendered asset.
        const { dev } = yield* Alchemy.AlchemyContext;
        const homeWorkerFirst = dev ? ["/", "/index.html"] : [];

        const websiteProps = {
            rootDir: "apps/web",
            memo: {
                workspaces: [
                    { cwd: "../../packages/assets" },
                    { cwd: "../../packages/presence" },
                    { cwd: "../../packages/portfolio-domain" },
                ],
            },
            env: { PORTFOLIO: backend },
            assets: {
                runWorkerFirst: [...homeWorkerFirst, "/api/*", "/presence", "/projects/*"],
            },
        };

        if (!isProductionStage(stage)) {
            const website = yield* Cloudflare.Website.Vite("Website", websiteProps);

            return { url: website.url };
        }

        const { accountId } = yield* yield* Cloudflare.CloudflareEnvironment;

        const zone = yield* Cloudflare.Zone.findZoneByName({
            accountId,
            name: "artisann.dev",
        }).pipe(Effect.orDie);

        if (!zone) {
            return yield* Effect.die(new Error('Cloudflare zone "artisann.dev" was not found'));
        }

        const website = yield* Cloudflare.Website.Vite("Website", {
            ...websiteProps,
            domain: "www.artisann.dev",
        });

        yield* Cloudflare.DNS.Record("ApexRedirectDns", {
            zoneId: zone.id,
            name: "artisann.dev",
            type: "CNAME",
            content: "www.artisann.dev",
            ttl: "1",
            proxied: true,
            comment: "Routes apex traffic through Cloudflare for the www redirect",
        });

        const zoneRef: Pick<Cloudflare.Zone.Zone, "zoneId"> = {
            zoneId: Output.literal(zone.id),
        };

        yield* Cloudflare.Ruleset.Ruleset("ApexToWww", {
            // SAFETY: Ruleset reads only zoneId; do not own the existing zone.
            zone: zoneRef as Cloudflare.Zone.Zone,
            phase: "http_request_dynamic_redirect",
            description: "Canonical apex-to-www redirect",
            rules: [
                {
                    action: "redirect",
                    actionParameters: {
                        fromValue: {
                            targetUrl: {
                                expression:
                                    'concat("https://www.artisann.dev", http.request.uri.path)',
                            },
                            preserveQueryString: true,
                            statusCode: 301,
                        },
                    },
                    description: "Redirect artisann.dev to www.artisann.dev",
                    enabled: true,
                    expression: 'http.host eq "artisann.dev"',
                },
            ],
        });

        return { url: website.url };
    }),
);
