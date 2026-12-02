import { fileURLToPath } from "node:url";
import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";

/** Stages whose existing D1 database keeps the physical name it was created with. */
const PINNED_DATABASE_NAMES: ReadonlyMap<string, string> = new Map([["prod", "jakes-cats-likes"]]);

export const Likes = Cloudflare.D1.Database(
    "Likes",
    Effect.gen(function* () {
        const stage = yield* Alchemy.Stage;

        return {
            name: PINNED_DATABASE_NAMES.get(stage) ?? `jakes-cats-likes-${stage}`,
            migrations: fileURLToPath(new URL("../../migrations", import.meta.url)),
        };
    }),
);
