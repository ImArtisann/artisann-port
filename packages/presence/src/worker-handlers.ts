import type { KVNamespace } from "@cloudflare/workers-types";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { GITHUB_CRON, PRESENCE_WEBSOCKET_PATH } from "./config.ts";
import { refreshGithub } from "./github.ts";
import { PRESENCE_OBJECT_NAME, type PresenceNamespace } from "./presence-service.ts";
import { socketUpgradeRefusal } from "./presence-socket.ts";
import { presenceKv } from "./store.ts";

export interface PresenceWorkerEnv {
    readonly PRESENCE: PresenceNamespace;
    readonly PRESENCE_KV: Pick<KVNamespace, "get" | "put">;
    readonly PORT_GITHUB_TOKEN: string;
    readonly PORTFOLIO_DOMAIN: { readonly fetch: (request: Request) => Promise<Response> };
}

export interface PresenceScheduledController {
    readonly cron: string;
}

/** The job a cron trigger runs; a trigger this worker does not know runs nothing. */
const decodeScheduledJob = Schema.decodeUnknownOption(
    Schema.Literal(GITHUB_CRON).pipe(
        Schema.decodeTo(
            Schema.Literal("github-refresh"),
            SchemaTransformation.transform({
                decode: () => "github-refresh" as const,
                encode: () => GITHUB_CRON,
            }),
        ),
    ),
);

export default {
    fetch(request: Request, env: PresenceWorkerEnv): Promise<Response> {
        if (new URL(request.url).pathname !== PRESENCE_WEBSOCKET_PATH) {
            return env.PORTFOLIO_DOMAIN.fetch(request);
        }

        return Option.match(socketUpgradeRefusal(request), {
            onSome: (status) => Promise.resolve(new Response(null, { status })),
            onNone: () =>
                env.PRESENCE.get(env.PRESENCE.idFromName(PRESENCE_OBJECT_NAME)).fetch(request),
        });
    },
    scheduled(controller: PresenceScheduledController, env: PresenceWorkerEnv): Promise<void> {
        return Option.match(decodeScheduledJob(controller.cron), {
            onNone: () => Promise.resolve(),
            onSome: () =>
                Effect.runPromise(
                    refreshGithub(
                        presenceKv(env.PRESENCE_KV),
                        Redacted.make(env.PORT_GITHUB_TOKEN),
                    ).pipe(Effect.provide(FetchHttpClient.layer)),
                ).then(() => undefined),
        });
    },
};
