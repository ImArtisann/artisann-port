import { GithubSnapshot } from "@artisann-port/presence/github-schema";
import { Query } from "@effect/ui";
import * as Effect from "effect/Effect";
import { ApiError, PortfolioHttp } from "../lib/api-client.ts";

export class GetGithubActivity extends Query.Service<GetGithubActivity>()(
    "portfolio/GetGithubActivity",
    {
        success: GithubSnapshot,
        error: ApiError,
        staleTime: "15 minutes",
        refetchInterval: "15 minutes",
    },
) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const http = yield* PortfolioHttp;

            return () => http.github;
        }),
    );
}
