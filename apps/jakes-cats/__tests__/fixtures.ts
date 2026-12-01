import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type { AppProps, Page } from "../src/app-state.ts";
import type { DeckPhoto, PhotoComment } from "../src/contracts.ts";
import { CatsRoute } from "../src/routes.ts";

export const ID_A = "123456789012345678";
export const ID_B = "223456789012345678";

export const photoA: DeckPhoto = {
    key: `cats/${ID_A}.webp`,
    url: `https://assets.artisann.dev/cats/${ID_A}.webp`,
    likes: 1,
    hearted: false,
};
export const photoB: DeckPhoto = {
    key: `cats/${ID_B}.webp`,
    url: `https://assets.artisann.dev/cats/${ID_B}.webp`,
    likes: 4,
    hearted: false,
};

export const comment = (id: number, body: string): PhotoComment => ({
    id,
    body,
    createdAt: "1970-01-01T00:00:00.000Z",
    mine: false,
});

export const homeRoute = CatsRoute.Home({});
export const topRoute = CatsRoute.Top({});
export const photoRoute = CatsRoute.Photo({ params: { id: ID_A } });

export const homePage = (photos: ReadonlyArray<DeckPhoto>): Page => ({
    path: "/",
    kind: "Home",
    phase: "Ready",
    photos,
    entries: [],
    detail: null,
    now: 0,
});

export const topPage = (photos: ReadonlyArray<DeckPhoto>): Page => ({
    path: "/top",
    kind: "Top",
    phase: "Ready",
    photos: [],
    entries: photos.map((photo, index) => ({ rank: index + 1, photo })),
    detail: null,
    now: 0,
});

export const photoPage = (photo: DeckPhoto, comments: ReadonlyArray<PhotoComment> = []): Page => ({
    path: `/photos/${ID_A}`,
    kind: "Photo",
    phase: "Ready",
    photos: [],
    entries: [],
    detail: { photo, comments },
    now: 0,
});

export const homeProps = (photos: ReadonlyArray<DeckPhoto> = [photoA, photoB]): AppProps => ({
    route: homeRoute,
    initialPage: homePage(photos),
});

export const photoProps = (comments: ReadonlyArray<PhotoComment> = []): AppProps => ({
    route: photoRoute,
    initialPage: photoPage(photoA, comments),
});

/** Runs a scoped test body, so a Story's or Scene's end check runs when it ends. */
export const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
    Effect.runPromise(Effect.scoped(effect));
