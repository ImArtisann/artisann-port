import {
    ContentDocumentStore,
    ContentDocumentUnavailable,
} from "@artisann-port/portfolio-domain/content/content-document-store";
import { SiteContent } from "@artisann-port/portfolio-domain/content";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { CmsBindings } from "./cms-service.ts";
import { CONTENT_KEY } from "./config.ts";

/** The KV implementation of the Domain's content projection port. */
export class KvContentDocuments extends Context.Service<
    KvContentDocuments,
    ContentDocumentStore["Service"]
>()("Presence/KvContentDocuments", {
    make: Effect.gen(function* () {
        const { snapshots } = yield* CmsBindings;
        const lock = yield* Semaphore.make(1);
        // A timed-out put can still commit later. Issue no other put until it settles, or
        // that stale document could overwrite a newer, already confirmed publication.
        const outstanding = yield* Ref.make(Promise.resolve());

        return {
            write: Effect.fn("Portfolio.writeContentProjection")(function* (content) {
                const document = yield* Schema.encodeEffect(Schema.fromJsonString(SiteContent))(
                    content,
                ).pipe(
                    Effect.tapError((error) =>
                        Effect.logWarning("Portfolio.writeContentProjection failed", error._tag),
                    ),
                    Effect.mapError(() => new ContentDocumentUnavailable()),
                );

                yield* Ref.get(outstanding).pipe(
                    Effect.flatMap((previous) =>
                        Effect.tryPromise({
                            try: () => previous,
                            catch: () => new ContentDocumentUnavailable(),
                        }),
                    ),
                    // A put that started is always recorded, even when an interrupt arrives.
                    Effect.andThen(
                        Effect.try({
                            try: () => snapshots.put(CONTENT_KEY, document),
                            catch: () => new ContentDocumentUnavailable(),
                        }).pipe(
                            Effect.tap((put) =>
                                Ref.set(
                                    outstanding,
                                    put.then(
                                        () => undefined,
                                        () => undefined,
                                    ),
                                ),
                            ),
                            Effect.uninterruptible,
                        ),
                    ),
                    Effect.flatMap((put) =>
                        Effect.tryPromise({
                            try: () => put,
                            catch: () => new ContentDocumentUnavailable(),
                        }),
                    ),
                    Effect.timeoutOrElse({
                        duration: "10 seconds",
                        orElse: () => Effect.fail(new ContentDocumentUnavailable()),
                    }),
                    (effect) => lock.withPermit(effect),
                );
            }),
        };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}

/** Serves the Domain's `ContentDocumentStore` port with the KV implementation. */
export const KvContentDocumentsLive = Layer.effectContext(
    KvContentDocuments.make.pipe(Effect.map((store) => Context.make(ContentDocumentStore, store))),
);
