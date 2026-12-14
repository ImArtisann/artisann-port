import { Query } from "effect/ui";
import * as Effect from "effect/Effect";
import { PortfolioApi, PortfolioTag, SiteReading } from "../studio/content.ts";

/**
 * The site's content: read on open and every minute, and updated by each published revision. A
 * failed read keeps the newest content as `saved`. Browser-only, so a server render sees
 * `Initial` and shows the content it was given.
 */
export class GetSiteContent extends Query.StreamService<GetSiteContent>()(
    "portfolio/GetSiteContent",
    { success: SiteReading, tags: [PortfolioTag], server: false },
) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const api = yield* PortfolioApi;

            return () => api.contentUpdates;
        }),
    );
}
