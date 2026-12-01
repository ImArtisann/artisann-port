import type { Photo } from "@artisann-port/presence/photos";
import { Array as Arr, Option } from "effect";

/** A placement's photos laid out in its own order, with each key's position. */
export interface PhotoDeck {
    readonly photos: readonly Photo[];
    readonly keys: readonly string[];
    readonly positions: ReadonlyMap<string, number>;
}

/** A deck's order and selection after a fetch. */
export interface ReconciledOrder {
    readonly order: readonly string[];
    readonly selectedKey: Option.Option<string>;
}

const decks = new WeakMap<readonly Photo[], WeakMap<readonly string[], PhotoDeck>>();

/**
 * The deck: `order` first, then any photo it doesn't know yet, as fetched. It is cached by
 * both arrays, so animation frames and pointer moves, which change neither, reuse it.
 */
export const deckOf = (order: readonly string[], photos: readonly Photo[]): PhotoDeck => {
    let byOrder = decks.get(photos);

    if (byOrder === undefined) {
        byOrder = new WeakMap();
        decks.set(photos, byOrder);
    }

    const cached = byOrder.get(order);

    if (cached !== undefined) return cached;

    const byKey = new Map(photos.map((photo) => [photo.key, photo]));
    const known = new Set(order);
    const deck: Photo[] = [];

    for (const key of order) {
        const photo = byKey.get(key);

        if (photo !== undefined) deck.push(photo);
    }

    for (const photo of photos) if (!known.has(photo.key)) deck.push(photo);

    const keys = deck.map(({ key }) => key);

    const built: PhotoDeck = {
        photos: deck,
        keys,
        positions: new Map(keys.map((key, index) => [key, index])),
    };

    byOrder.set(order, built);

    return built;
};

/** The selected photo's position, or the first photo's when nothing in the deck is selected. */
export const positionOf = (deck: PhotoDeck, selectedKey: Option.Option<string>): number =>
    Option.getOrElse(
        Option.flatMap(selectedKey, (key) => Option.fromUndefinedOr(deck.positions.get(key))),
        () => 0,
    );

/** The key `delta` places away from the selected photo, wrapping around the deck. */
export const keyAfter = (
    deck: PhotoDeck,
    selectedKey: Option.Option<string>,
    delta: number,
): Option.Option<string> =>
    Option.fromUndefinedOr(
        deck.keys[(positionOf(deck, selectedKey) + delta + deck.keys.length) % deck.keys.length],
    );

/**
 * Keeps the visitor's order across a fetch: surviving keys keep their places and new keys go
 * last. A selected key that is gone gives way to its first surviving successor, else to the
 * first key.
 */
export const reconcileOrder = (
    order: readonly string[],
    selectedKey: Option.Option<string>,
    keys: readonly string[],
): ReconciledOrder => {
    const next = new Set(keys);
    const previous = new Set(order);

    const kept = [
        ...order.filter((key) => next.has(key)),
        ...keys.filter((key) => !previous.has(key)),
    ];

    const survivor = Option.filter(selectedKey, (key) => next.has(key));

    if (Option.isSome(survivor)) return { order: kept, selectedKey: survivor };

    const successor = Option.flatMap(selectedKey, (key) => {
        const position = order.indexOf(key);

        return position < 0
            ? Option.none()
            : Arr.findFirst(order.slice(position + 1), (candidate) => next.has(candidate));
    });

    return { order: kept, selectedKey: Option.orElse(successor, () => Arr.head(kept)) };
};
