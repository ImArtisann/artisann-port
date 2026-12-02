import { Router } from "@effect/ui";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

/**
 * Where a shown page scrolls to: the top, the history entry's saved position, or on the first
 * page the saved position only when the browser reloaded or traversed history to it.
 */
export const ScrollTarget = Schema.Literals(["Top", "Saved", "Initial"]);

export type ScrollTarget = typeof ScrollTarget.Type;

const STORAGE_KEY = "cats:scroll";

const SavedPositions = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Finite));

const decodePositions = Schema.decodeUnknownEffect(SavedPositions);

const encodePositions = Schema.encodeSync(SavedPositions);

/** Session storage refused to read or write the saved positions. */
class ScrollStorageError extends Schema.TaggedError<
    ScrollStorageError,
    { readonly brand: unique symbol }
>()("ScrollStorageError", { cause: Schema.Defect() }) {}

/**
 * The Router rewrites `history.state` whenever it leaves an entry, so positions are kept in
 * session storage and survive a reload. Each is keyed by its history entry's Navigation API key,
 * which no other entry or document reuses and which survives a reload and a traversal. Without
 * that API the key is the Router's entry index, which a push after Back and a new document reuse.
 * So each entry also writes its own position, 0 included, when a push or a new document creates
 * it, before any stale position under its key can be restored.
 */
const readPositions: Effect.Effect<Readonly<Record<string, number>>> = Effect.try({
    try: () => Option.fromNullOr(sessionStorage.getItem(STORAGE_KEY)),
    catch: (cause) => new ScrollStorageError({ cause }),
}).pipe(
    Effect.flatMap(
        Option.match({
            onNone: () => Effect.succeed({}),
            onSome: decodePositions,
        }),
    ),
    // Blocked storage or a corrupt record only costs the restored position.
    Effect.catch((error) =>
        Effect.as(
            Effect.logWarning("Saved scroll positions are unreadable", { error: error._tag }),
            {},
        ),
    ),
);

const writePosition = (entry: string, top: number) =>
    Effect.flatMap(readPositions, (positions) =>
        Effect.try({
            try: () =>
                sessionStorage.setItem(
                    STORAGE_KEY,
                    encodePositions({ ...positions, [entry]: top }),
                ),
            catch: (cause) => new ScrollStorageError({ cause }),
        }),
    ).pipe(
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

/** The current history entry's key: the Navigation API's, else the Router's entry index. */
const entryKey = (index: number) =>
    Option.match(
        Option.flatMap(Option.fromNullishOr(globalThis.navigation), (navigation) =>
            Option.fromNullishOr(navigation.currentEntry),
        ),
        {
            onNone: () => String(index),
            onSome: (entry) => `entry:${entry.key}`,
        },
    );

/** Whether the page shows a new history entry, which starts at the top. */
const isNewEntry = (target: ScrollTarget) =>
    target === "Top" || (target === "Initial" && !isTraversal());

export class ScrollMemory extends Context.Service<
    ScrollMemory,
    {
        /** Records the window's scroll position for the current history entry while it runs. */
        readonly track: Stream.Stream<never>;
        /** Scrolls the window on the next frame. */
        readonly restore: (target: ScrollTarget) => Effect.Effect<void>;
    }
>()("cats/ScrollMemory", {
    make: Effect.gen(function* () {
        const router = yield* Router.Router;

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
                                writePosition(entryKey(router.location().index), window.scrollY),
                            );

                        window.addEventListener("scroll", handler, { passive: true });

                        return handler;
                    }),
                    (handler) => Effect.sync(() => window.removeEventListener("scroll", handler)),
                ),
            ),
            restore: Effect.fn("ScrollMemory.restore")(function* (target: ScrollTarget) {
                const entry = entryKey(router.location().index);
                const fresh = isNewEntry(target);

                if (fresh) yield* writePosition(entry, 0);

                const top = fresh ? 0 : ((yield* readPositions)[entry] ?? 0);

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
