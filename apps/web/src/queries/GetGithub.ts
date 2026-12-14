import { GithubSnapshot } from "@artisann-port/presence/github-schema";
import { Query } from "effect/ui";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
    GithubReading,
    GithubUnavailable,
    PortfolioApi,
    PortfolioTag,
    savedCopy,
} from "../studio/content.ts";

const savedGithub = savedCopy("artisann:studio:github", GithubSnapshot);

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

            return () =>
                api.readGithub.pipe(
                    Effect.tap(savedGithub.write),
                    Effect.map((snapshot): GithubReading => ({ snapshot, saved: false })),
                    Effect.tapError((error) =>
                        Effect.logWarning("Live GitHub activity is unavailable", error.cause),
                    ),
                    Effect.catch(() =>
                        Effect.flatMap(
                            savedGithub.read,
                            Option.match({
                                onNone: () => Effect.fail(new GithubUnavailable()),
                                onSome: (snapshot) =>
                                    Effect.succeed<GithubReading>({ snapshot, saved: true }),
                            }),
                        ),
                    ),
                    Effect.withSpan("GetGithub"),
                );
        }),
    );
}
