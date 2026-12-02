import { WorkerEnvironment } from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { PhotoOwnerClientLive, PhotoOwnerConfig } from "@artisann-port/presence/photo-owner-client";
import type { CatsWorkerEnv } from "../env.ts";
import { DeckService, PhotosBinding, PhotosConfig } from "./deck-service.ts";
import { HeartService, RateLimitBinding } from "./heart-service.ts";
import { HeartsBinding, HeartsService } from "./hearts-service.ts";
import { MigrationService } from "./migration-service.ts";
import { ModerationService } from "./moderation-service.ts";
import { UploadImages, UploadService } from "./upload-service.ts";

/** The Worker's native bindings and configuration, read from its environment. */
const CatsCapabilitiesLive = Layer.unwrap(
    Effect.map(WorkerEnvironment, (native) => {
        // SAFETY: CatsBackend's env plus the stack's native bindings define this exact surface.
        const env = native as CatsWorkerEnv;

        return Layer.mergeAll(
            Layer.succeed(HeartsBinding, env.LIKES),
            Layer.succeed(PhotosBinding, env.PHOTOS),
            Layer.succeed(UploadImages, env.IMAGES),
            Layer.succeed(RateLimitBinding, env.VISITOR_RATE_LIMIT),
            Layer.succeed(PhotosConfig, { assetsHost: env.ASSETS_HOST }),
            Layer.succeed(PhotoOwnerConfig, {
                origin: env.PORTFOLIO_ORIGIN,
                token: Redacted.make(env.CONTENT_WRITER_TOKEN),
            }),
            FetchHttpClient.layer,
        );
    }),
);

const storage = Layer.mergeAll(HeartsService.layer, MigrationService.layer).pipe(
    Layer.provideMerge(CatsCapabilitiesLive),
);

const adapters = Layer.mergeAll(ModerationService.layer, PhotoOwnerClientLive).pipe(
    Layer.provideMerge(storage),
);

/** Cats HTTP services over the Worker's bindings; the Domain model comes from the caller. */
export const CatsServerLive = Layer.mergeAll(
    DeckService.layer,
    HeartService.layer,
    UploadService.layer,
).pipe(Layer.provideMerge(adapters));
