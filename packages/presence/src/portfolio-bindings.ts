import * as Cloudflare from "@alchemy.run/cloudflare";
import type { KVNamespace, R2Bucket } from "@cloudflare/workers-types";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { CmsBindings } from "./cms-service.ts";
import {
    contentMigrationSource,
    type ContentMigrationBinding,
} from "./content-migration-source.ts";
import { GithubBinding } from "./github.ts";
import { NotesConfig, NotesRateLimit, type NotesWorkerEnv } from "./notes-service.ts";
import { PhotosBinding, PhotosConfig, photosR2MutationBinding } from "./photos-service.ts";
import { presenceObjectBinding } from "./presence-object-binding.ts";
import { PresenceBinding, type PresenceNamespace } from "./presence-service.ts";
import { presenceKv } from "./store.ts";

export interface PortfolioWorkerEnvironment extends NotesWorkerEnv {
    readonly PRESENCE_KV: Pick<KVNamespace, "get" | "put">;
    readonly PHOTOS: Pick<R2Bucket, "head" | "put" | "delete" | "list">;
    readonly ASSETS_HOST: string;
    readonly CONTENT_WRITER: ContentMigrationBinding;
    readonly PRESENCE: PresenceNamespace;
    readonly CONTENT_WRITER_TOKEN: string;
}

export const NativePortfolioBindingsLive = Layer.effectContext(
    Effect.gen(function* () {
        const native = yield* Cloudflare.WorkerEnvironment;
        // SAFETY: the stack declares these native bindings and runtime-only strings for this Worker.
        const env = native as PortfolioWorkerEnvironment;
        const snapshots = presenceKv(env.PRESENCE_KV);

        return Context.make(CmsBindings, {
            snapshots,
            writer: contentMigrationSource(env.CONTENT_WRITER),
        }).pipe(
            Context.add(PhotosBinding, photosR2MutationBinding(env.PHOTOS)),
            Context.add(PhotosConfig, { assetsHost: env.ASSETS_HOST }),
            Context.add(GithubBinding, snapshots),
            Context.add(PresenceBinding, presenceObjectBinding(env.PRESENCE)),
            Context.add(NotesRateLimit, { binding: env.NOTES_RATE_LIMIT }),
            Context.add(NotesConfig, {
                websiteOrigin: env.WEBSITE_ORIGIN,
                discordNotesChannelId: env.DISCORD_NOTES_CHANNEL_ID,
                discordNotesWebhookUrl: Redacted.make(env.DISCORD_NOTES_WEBHOOK_URL),
                turnstileSecretKey: Redacted.make(env.TURNSTILE_SECRET_KEY),
            }),
        );
    }),
);
