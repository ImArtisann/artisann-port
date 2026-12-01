import { SiteContent } from "@artisann-port/portfolio-domain/content";
import { Query } from "@effect/ui";
import * as Effect from "effect/Effect";
import { ApiError, PortfolioHttp } from "../lib/api-client.ts";

/** The content API, read on mount and every minute; a failed read keeps the last content. */
export class GetSiteContent extends Query.Service<GetSiteContent>()("portfolio/GetSiteContent", {
    success: SiteContent,
    error: ApiError,
    staleTime: "60 seconds",
    refetchInterval: "60 seconds",
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const http = yield* PortfolioHttp;

            return () => http.content;
        }),
    );
}
