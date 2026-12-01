import { SiteContent } from "@artisann-port/portfolio-domain/content";
import { keepNewestContent } from "#domain/Content";
import { Query } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { ApiError, PortfolioHttp } from "../lib/api-client.ts";

/**
 * The content API, read on mount and every minute; a failed read keeps the last content, and a
 * read older than one before it yields that newer one again.
 */
export class GetSiteContent extends Query.Service<GetSiteContent>()("portfolio/GetSiteContent", {
    success: SiteContent,
    error: ApiError,
    staleTime: "60 seconds",
    refetchInterval: "60 seconds",
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const http = yield* PortfolioHttp;
            const newest = yield* Ref.make(Option.none<SiteContent>());

            return () =>
                Effect.flatMap(http.content, (content) =>
                    Ref.modify(newest, (kept) => keepNewestContent(kept, content)),
                );
        }),
    );
}
