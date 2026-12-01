import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ApiUnavailable } from "./api-errors.ts";
import { PresenceSnapshot } from "./schema.ts";
import type { DurableObjectIdLike } from "./content-writer.ts";

export const PRESENCE_OBJECT_NAME = "presence";

export interface PresenceNamespace {
    idFromName(name: string): DurableObjectIdLike;
    get(id: DurableObjectIdLike): PresenceRpc & { fetch(request: Request): Promise<Response> };
}

export interface PresenceRpc {
    getSnapshot(): Promise<PresenceSnapshot>;
    publishSnapshot(snapshot: PresenceSnapshot): Promise<PresenceSnapshot>;
}

export class PresenceBinding extends Context.Service<PresenceBinding, PresenceRpc>()(
    "Presence.Binding",
) {}

export class PresenceService extends Context.Service<
    PresenceService,
    {
        readonly get: Effect.Effect<PresenceSnapshot, ApiUnavailable>;
        readonly publish: (
            snapshot: PresenceSnapshot,
        ) => Effect.Effect<PresenceSnapshot, ApiUnavailable>;
    }
>()("Presence.Service", {
    make: Effect.gen(function* () {
        const binding = yield* PresenceBinding;
        const decode = Schema.decodeUnknownEffect(PresenceSnapshot);

        const get = Effect.tryPromise({
            try: () => binding.getSnapshot(),
            catch: () => new ApiUnavailable({ operation: "presence.get" }),
        }).pipe(
            Effect.flatMap(decode),
            Effect.tapError((error) => Effect.logWarning("Presence.get failed", error._tag)),
            Effect.mapError(() => new ApiUnavailable({ operation: "presence.get" })),
            Effect.withSpan("Presence.get"),
        );

        const publish = Effect.fn("Presence.publish")(
            function* (snapshot: PresenceSnapshot) {
                const value = yield* decode(snapshot);

                return yield* Effect.tryPromise({
                    try: () => binding.publishSnapshot(value),
                    catch: () => new ApiUnavailable({ operation: "presence.publish" }),
                }).pipe(Effect.flatMap(decode));
            },
            Effect.tapError((error) => Effect.logWarning("Presence.publish failed", error._tag)),
            Effect.mapError(() => new ApiUnavailable({ operation: "presence.publish" })),
        );

        return { get, publish };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}

export const PresenceLive = PresenceService.layer;
