import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import {
    portfolioDomain,
    portfolioOrigin,
    portfolioRedirect,
    portfolioWebsite,
} from "./stacks/portfolio.ts";

export default Alchemy.Stack(
    "JakesStudio",
    { providers: Cloudflare.providers(), state: Cloudflare.state() },
    Effect.gen(function* () {
        const stage = yield* Alchemy.Stage;
        const websiteProps = yield* portfolioWebsite;

        if (stage !== "prod") {
            const website = yield* Cloudflare.Website.Vite("Site", websiteProps);

            return { url: website.url };
        }

        const zone = Cloudflare.Zone.Zone.lookup({ name: portfolioDomain });
        const www = `www.${portfolioDomain}`;

        yield* Cloudflare.Turnstile.Widget("VisitorNotes", {
            name: "Portfolio visitor notes",
            domains: ["127.0.0.1", "artisann.dev", portfolioDomain, "localhost"],
            mode: "managed",
        }).pipe(Alchemy.RemovalPolicy.retain());

        // The apex already routes to Site. Only www is a Worker custom domain.
        const site = yield* Cloudflare.Website.Vite("Site", {
            ...websiteProps,
            domain: www,
            routes: [{ pattern: `${portfolioDomain}/*` }],
            workersDev: false,
        });

        yield* Cloudflare.DNS.Record("ApexDns", {
            zoneId: zone.zoneId,
            name: portfolioDomain,
            type: "CNAME",
            content: www,
            ttl: "1",
            proxied: true,
        }).pipe(Alchemy.RemovalPolicy.retain());

        yield* Cloudflare.Ruleset.Ruleset("CanonicalDomain", {
            zone,
            phase: "http_request_dynamic_redirect",
            rules: [
                {
                    ...portfolioRedirect,
                    description: `Redirect HTTP and ${www} to ${portfolioOrigin}`,
                    expression: `http.host eq "${www}" or (http.host eq "${portfolioDomain}" and not ssl)`,
                },
            ],
        });

        return { url: portfolioOrigin, worker: site.workerName };
    }),
);
