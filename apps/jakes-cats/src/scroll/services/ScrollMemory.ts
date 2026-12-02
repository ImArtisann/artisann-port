import { Router } from "@effect/ui";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

/**
 * Where a shown page scrolls to: the top, the history entry's saved position, or on the first
 * page the saved position only when the browser reloaded or traversed history to it.
 */
export const ScrollTarget = Schema.Literals(["Top", "Saved", "Initial"]);

export type ScrollTarget = typeof ScrollTarget.Type;

const POSITION_KEY = "cats:scroll:";

const SavedPosition = Schema.fromJsonString(Schema.Finite);

const decodePosition = Schema.decodeUnknownEffect(SavedPosition);

const encodePosition = Schema.encodeSync(SavedPosition);

/** The id a document writes into its history entries, beside the Router's own state. */
const DOCUMENT_STATE = "cats:document";

const EntryDocument = Schema.Struct({ [DOCUMENT_STATE]: Schema.String });

const decodeEntryDocument = Schema.decodeUnknownOption(EntryDocument);

/** The browser refused to read or write a saved position or a history entry's document id. */
class ScrollStorageError extends Schema.TaggedError<
    ScrollStorageError,
    { readonly brand: unique symbol }
>()("ScrollStorageError", { cause: Schema.Defect() }) {}

/**
 * The Router rewrites `history.state` whenever it leaves an entry, so positions are kept in
 * session storage, one key per entry, and survive a reload. An entry's key is its Navigation API
 * key, which no other entry or document reuses and which survives a reload and a traversal.
 * Without that API it is the Router's entry index under the id of the document that created the
 * entry, which the document writes into the entry's `history.state`: a new document starts at
 * index 0 again under a new id. A push after Back reuses an index of the same document, so each
 * entry writes its own position, 0 included, when a push or a new document creates it, before
 * any stale position under its key can be restored.
 */
const readPosition = (entry: string): Effect.Effect<number> =>
    Effect.try({
        try: () => Option.fromNullOr(sessionStorage.getItem(POSITION_KEY + entry)),
        catch: (cause) => new ScrollStorageError({ cause }),
    }).pipe(
        Effect.flatMap(
            Option.match({
                onNone: () => Effect.succeed(0),
                onSome: decodePosition,
            }),
        ),
        // Blocked storage or a corrupt position only costs the restored position.
        Effect.catch((error) =>
            Effect.as(
                Effect.logWarning("The saved scroll position is unreadable", {
                    error: error._tag,
                }),
                0,
            ),
        ),
    );

const writePosition = (entry: string, top: number) =>
    Effect.try({
        try: () => sessionStorage.setItem(POSITION_KEY + entry, encodePosition(top)),
        catch: (cause) => new ScrollStorageError({ cause }),
    }).pipe(
        // Blocked storage only costs the restored position.
        Effect.catchTag("ScrollStorageError", (error) =>
            Effect.logWarning("The scroll position was not saved", { error: error._tag }),
        ),
    );

const isNavigationTiming = (entry: PerformanceEntry): entry is PerformanceNavigationTiming =>
    entry.entryType === "navigation";

const isTraversal = () =>
    performance
        .getEntriesByType("navigation")
        .some(
            (entry) =>
                isNavigationTiming(entry) &&
                (entry.type === "reload" || entry.type === "back_forward"),
        );

const navigationKey = () =>
    Option.flatMap(Option.fromNullishOr(globalThis.navigation), (navigation) =>
        Option.map(Option.fromNullishOr(navigation.currentEntry), (entry) => entry.key),
    );

/** Writes `document` into the current entry's state, keeping the Router's. */
const claimEntry = (document: string) =>
    Effect.try({
        try: () => history.replaceState({ ...history.state, [DOCUMENT_STATE]: document }, ""),
        catch: (cause) => new ScrollStorageError({ cause }),
    }).pipe(
        // A refused write only costs this entry's position after a reload.
        Effect.catchTag("ScrollStorageError", (error) =>
            Effect.logWarning("The history entry's document id was not saved", {
                error: error._tag,
            }),
        ),
    );

/** Whether the page shows a new history entry, which starts at the top. */
const isNewEntry = (target: ScrollTarget) =>
    target === "Top" || (target === "Initial" && !isTraversal());

export class ScrollMemory extends Context.Service<
    ScrollMemory,
    {
        /** Records the window's scroll position for the current history entry while it runs. */
        readonly track: Stream.Stream<never>;
        /** Starts the current history entry, which a push created, at the top without scrolling. */
        readonly enter: Effect.Effect<void>;
        /** Scrolls the window on the next frame. */
        readonly restore: (target: ScrollTarget) => Effect.Effect<void>;
    }
>()("cats/ScrollMemory", {
    make: Effect.gen(function* () {
        const router = yield* Router.Router;

        // Read in the browser on first use: the server renders without a history.
        const documentId = yield* Effect.cached(
            Effect.suspend(() =>
                Option.match(decodeEntryDocument(history.state), {
                    onSome: (state) => Effect.succeed(state[DOCUMENT_STATE]),
                    onNone: () =>
                        Effect.map(Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER), (id) =>
                            id.toString(36),
                        ),
                }),
            ),
        );

        /**
         * The current entry's key. Without the Navigation API, an entry the Router rewrote gets
         * this document's id written back, so a later document that loads it finds its position.
         */
        const currentEntry: Effect.Effect<string> = Effect.suspend(() =>
            Option.match(navigationKey(), {
                onSome: (key) => Effect.succeed(`entry:${key}`),
                onNone: () => {
                    const { index } = router.location();

                    return Option.match(decodeEntryDocument(history.state), {
                        onSome: (state) => Effect.succeed(`${state[DOCUMENT_STATE]}:${index}`),
                        onNone: () =>
                            Effect.flatMap(documentId, (document) =>
                                Effect.as(claimEntry(document), `${document}:${index}`),
                            ),
                    });
                },
            }),
        );

        return {
            track: Stream.callback<never>(() =>
                Effect.acquireRelease(
                    Effect.gen(function* () {
                        // The DOM calls the listener outside any fiber, so it saves with this
                        // fiber's services, its logger included.
                        const context = yield* Effect.context<never>();

                        history.scrollRestoration = "manual";

                        const handler = () =>
                            Effect.runSyncWith(context)(
                                Effect.flatMap(currentEntry, (entry) =>
                                    writePosition(entry, window.scrollY),
                                ),
                            );

                        window.addEventListener("scroll", handler, { passive: true });

                        return handler;
                    }),
                    (handler) => Effect.sync(() => window.removeEventListener("scroll", handler)),
                ),
            ),
            enter: Effect.flatMap(currentEntry, (entry) => writePosition(entry, 0)).pipe(
                Effect.withSpan("ScrollMemory.enter"),
            ),
            restore: Effect.fn("ScrollMemory.restore")(function* (target: ScrollTarget) {
                const entry = yield* currentEntry;
                const fresh = isNewEntry(target);

                if (fresh) yield* writePosition(entry, 0);

                const top = fresh ? 0 : yield* readPosition(entry);

                yield* Effect.callback<void>((resume) => {
                    const frame = requestAnimationFrame(() => {
                        window.scrollTo({ left: 0, top, behavior: "instant" });
                        resume(Effect.void);
                    });

                    return Effect.sync(() => cancelAnimationFrame(frame));
                });
            }),
        };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}
