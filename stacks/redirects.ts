import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { portfolioRedirect, portfolioWebsite } from "./portfolio.ts";

export default Alchemy.Stack(
    "ArtisannPortfolio",
    { providers: Cloudflare.providers(), state: Cloudflare.state() },
    Effect.gen(function* () {
        if ((yield* Alchemy.Stage) !== "prod") {
            return yield* Effect.die(
                new Error("The legacy portfolio redirects are production-only"),
            );
        }

        const zone = Cloudflare.Zone.Zone.lookup({ name: "artisann.dev" });

        // The existing Worker supplies www's DNS and certificate. The redirect runs before it.
        const website = yield* Cloudflare.Website.Vite("Website", {
            ...(yield* portfolioWebsite),
            domain: "www.artisann.dev",
        });

        yield* Cloudflare.DNS.Record("ApexRedirectDns", {
            zoneId: zone.zoneId,
            name: "artisann.dev",
            type: "CNAME",
            content: "www.artisann.dev",
            ttl: "1",
            proxied: true,
            comment: "Routes apex traffic through Cloudflare for the portfolio redirect",
        });

        yield* Cloudflare.Ruleset.Ruleset("ApexToWww", {
            // SAFETY: the provider reads only zoneId. Preserve the deployed input shape so
            // changes to unrelated zone metadata never rewrite the shared redirect phase.
            zone: { zoneId: zone.zoneId } as Cloudflare.Zone.Zone,
            phase: "http_request_dynamic_redirect",
            description: "Redirect the former portfolio hostnames to jak.es",
            rules: [
                {
                    ...portfolioRedirect,
                    description: "Redirect artisann.dev and www.artisann.dev to jak.es",
                    expression: 'http.host in {"artisann.dev" "www.artisann.dev"}',
                },
            ],
        });

        return { url: website.url };
    }),
);
