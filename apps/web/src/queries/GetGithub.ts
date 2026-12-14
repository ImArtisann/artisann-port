import { Query } from "effect/ui";
import * as Effect from "effect/Effect";
import { GithubReading, GithubUnavailable, PortfolioApi, PortfolioTag } from "../studio/content.ts";

/** GitHub activity, or this browser's saved copy when the API fails. Browser-only. */
export class GetGithub extends Query.Service<GetGithub>()("portfolio/GetGithub", {
    success: GithubReading,
    error: GithubUnavailable,
    staleTime: "15 minutes",
    refetchInterval: "15 minutes",
    tags: [PortfolioTag],
    server: false,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const api = yield* PortfolioApi;

            return () => api.github;
        }),
    );
}
