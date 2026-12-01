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

const decodePositions = Schema.decodeUnknownOption(SavedPositions);

const encodePositions = Schema.encodeSync(SavedPositions);

/**
 * The Router rewrites `history.state` whenever it leaves an entry, so positions are kept in
 * session storage and survive a reload. Each is keyed by its history entry's Navigation API key,
 * which no other entry or document reuses and which survives a reload and a traversal. Without
 * that API the key is the Router's entry index, which a push after Back and a new document reuse.
 * So each entry also writes its own position, 0 included, when a push or a new document creates
 * it, before any stale position under its key can be restored.
 */
const readPositions = (): Readonly<Record<string, number>> => {
    try {
        return Option.getOrElse(decodePositions(sessionStorage.getItem(STORAGE_KEY)), () => ({}));
    } catch {
        // Blocked storage only costs the restored position.
        return {};
    }
};

const writePosition = (entry: string, top: number) => {
    try {
        sessionStorage.setItem(STORAGE_KEY, encodePositions({ ...readPositions(), [entry]: top }));
    } catch {
        // Blocked storage only costs the restored position.
    }
};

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
                    Effect.sync(() => {
                        history.scrollRestoration = "manual";

                        const handler = () =>
                            writePosition(entryKey(router.location().index), window.scrollY);

                        window.addEventListener("scroll", handler, { passive: true });

                        return handler;
                    }),
                    (handler) => Effect.sync(() => window.removeEventListener("scroll", handler)),
                ),
            ),
            restore: (target) =>
                Effect.suspend(() => {
                    const entry = entryKey(router.location().index);
                    const fresh = isNewEntry(target);

                    if (fresh) writePosition(entry, 0);

                    const top = fresh ? 0 : (readPositions()[entry] ?? 0);

                    return Effect.callback<void>((resume) => {
                        const frame = requestAnimationFrame(() => {
                            window.scrollTo({ left: 0, top, behavior: "instant" });
                            resume(Effect.void);
                        });

                        return Effect.sync(() => cancelAnimationFrame(frame));
                    });
                }).pipe(Effect.withSpan("ScrollMemory.restore")),
        };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}
