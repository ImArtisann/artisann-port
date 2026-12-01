import { latestValue } from "#domain/LatestResult";
import { Query } from "@effect/ui";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Stream from "effect/Stream";
import { INITIAL_PRESENCE, PresenceState, presenceStream } from "../lib/presence-client.ts";

/** The native presence socket at the page's `/presence`; it reconnects on its own. */
export class LivePresence extends Query.StreamService<LivePresence>()("portfolio/LivePresence", {
    success: PresenceState,
}) {
    static readonly layer = this.toLayer(() =>
        Stream.suspend(() => {
            const endpoint = new URL("/presence", location.origin);
            endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";

            return presenceStream(endpoint.href);
        }),
    );
}

/** The presence the widgets show: the stream's state, or a failed one if the stream died. */
export const presenceOf = (result: AsyncResult.AsyncResult<PresenceState>): PresenceState => {
    if (AsyncResult.isSuccess(result)) return result.value;

    if (!AsyncResult.isFailure(result)) return INITIAL_PRESENCE;
    const snapshot = Option.flatMapNullishOr(latestValue(result), (state) => state.snapshot);

    return { snapshot: Option.getOrNull(snapshot), settled: true, failed: true };
};
