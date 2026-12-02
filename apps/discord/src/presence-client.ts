import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { PresenceSnapshot } from "@artisann-port/presence/schema";
import { BotPortfolioClient, boundedApiOperation } from "./portfolio-client.ts";
import { BotStorageError } from "./portfolio-client.ts";

export interface BotPresenceClientService {
    readonly loadPresence: Effect.Effect<PresenceSnapshot, BotStorageError>;
    readonly savePresence: (snapshot: PresenceSnapshot) => Effect.Effect<void, BotStorageError>;
}

/**
 * The presence worker's port to storage: it narrows the Portfolio client to the presence document
 * and bounds each call to 15 seconds with transport failures mapped to `BotStorageError`. A write
 * only reports whether storage accepted the snapshot; the echoed document is not the worker's
 * concern, because the worker's own state stays authoritative between flushes.
 */
export class BotPresenceClient extends Context.Service<
    BotPresenceClient,
    BotPresenceClientService
>()("Discord.BotPresenceClient") {
    static readonly make = Effect.gen(function* () {
        const clients = yield* BotPortfolioClient;

        const loadPresence = Effect.fn("BotPresenceClient.loadPresence")(function* () {
            return yield* boundedApiOperation("loadPresence", clients.presence);
        });

        const savePresence = Effect.fn("BotPresenceClient.savePresence")(function* (
            snapshot: PresenceSnapshot,
        ) {
            yield* boundedApiOperation("savePresence", clients.publishPresence(snapshot));
        });

        return BotPresenceClient.of({ loadPresence: loadPresence(), savePresence });
    });

    static readonly layer = Layer.effect(this, this.make);
}
