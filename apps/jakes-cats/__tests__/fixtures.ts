import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import { catPhotoKeyOf, type DeckPhoto, type PhotoComment } from "../src/domain/Contracts.ts";
import { AppRoute } from "../src/routes.ts";

export const ID_A = "123456789012345678";

export const ID_B = "223456789012345678";

export const photoA: DeckPhoto = {
    key: catPhotoKeyOf(ID_A),
    url: `https://assets.artisann.dev/cats/${ID_A}.webp`,
    likes: 1,
    hearted: false,
};

export const photoB: DeckPhoto = {
    key: catPhotoKeyOf(ID_B),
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

export const homeRoute = AppRoute.Home({});

export const topRoute = AppRoute.Top({});

export const photoRoute = AppRoute.Photo({ params: { id: ID_A } });

/** Runs a scoped test body, so a Story's or Scene's end check runs when it ends. */
export const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
    Effect.runPromise(Effect.scoped(effect));
