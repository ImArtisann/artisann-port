import { CatsApiFailure } from "#domain/ApiFailure";
import { LeaderboardPayload } from "#domain/Contracts";
import { Query } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CatsApi } from "../photos/services/CatsApi.ts";

/** The leaderboard for one visit of the top page; each navigation is a new `visit`. */
export class GetLeaderboard extends Query.Service<GetLeaderboard>()("cats/GetLeaderboard", {
    args: { visit: Schema.Finite },
    success: LeaderboardPayload,
    error: CatsApiFailure,
    staleTime: "Infinity",
    idleTimeToLive: 0,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const api = yield* CatsApi;

            return () => api.top;
        }),
    );
}
