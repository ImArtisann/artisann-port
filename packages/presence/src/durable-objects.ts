import { DurableObject } from "cloudflare:workers";
import type {
    KVNamespace,
    Request as NativeRequest,
    Response as NativeResponse,
    WebSocket,
    WebSocketPair as NativeWebSocketPair,
} from "@cloudflare/workers-types";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { PresenceBehavior, attachPeer, type PresenceHost } from "./presence-object.ts";
import { socketUpgradeRefusal } from "./presence-socket.ts";
import { presenceKv } from "./store.ts";
import { ContentWriterBehavior, type ContentWriterHost } from "./content-writer-object.ts";
import type { EffectRunner } from "./effect-runner.ts";
import { durableObjectStorage } from "./durable-object-storage.ts";

/** The native bindings both Durable Objects receive. */
export interface PresenceObjectEnv {
    readonly PRESENCE_KV: Pick<KVNamespace, "get" | "put">;
}

declare const WebSocketPair: typeof NativeWebSocketPair;

declare const Response: typeof NativeResponse;

/** Hosts the content writer on native Durable Object storage and the public KV binding. */
class NativeContentWriterHost
    extends DurableObject<PresenceObjectEnv>
    implements ContentWriterHost
{
    readonly writerState = { storage: durableObjectStorage(this.ctx.storage) };
    readonly writerEnv = { PRESENCE_KV: presenceKv(this.env.PRESENCE_KV) };
    readonly runEffect: EffectRunner = Effect.runPromise;
}

/**
 * Native adapter only. Existing class identity and storage namespace remain unchanged; the
 * RPC methods come from `ContentWriterBehavior` on this class's prototype chain.
 */
export class ContentWriter extends ContentWriterBehavior(NativeContentWriterHost) {}

/** Hosts the presence authority on native storage, the legacy KV value, and attached sockets. */
class NativePresenceHost extends DurableObject<PresenceObjectEnv> implements PresenceHost {
    readonly presenceStorage = durableObjectStorage(this.ctx.storage);
    readonly legacyPresence = presenceKv(this.env.PRESENCE_KV);
    readonly presencePeers = () => this.ctx.getWebSockets();
    readonly runEffect: EffectRunner = Effect.runPromise;
    readonly presenceClock = () => DateTime.toEpochMillis(DateTime.nowUnsafe());
}

/**
 * Native adapter only: attached sockets and alarms are owned by workerd. The RPC methods
 * come from `PresenceBehavior` on this class's prototype chain.
 */
export class PresenceDO extends PresenceBehavior(NativePresenceHost) {
    override fetch(request: NativeRequest): Promise<NativeResponse> {
        const refusal = socketUpgradeRefusal(request);

        if (Option.isSome(refusal)) {
            return Promise.resolve(new Response(null, { status: refusal.value }));
        }

        const pair = new WebSocketPair();

        return this[attachPeer](pair[1], () => this.ctx.acceptWebSocket(pair[1])).then(
            () => new Response(null, { status: 101, webSocket: pair[0] }),
        );
    }

    override webSocketMessage(socket: WebSocket): void {
        try {
            socket.close(1008, "Presence is read-only");
        } catch {
            /* Already closed. */
        }
    }
    override webSocketClose(socket: WebSocket, code: number, reason: string): void {
        try {
            socket.close(code, reason);
        } catch {
            /* Other peers remain independent. */
        }
    }
    override webSocketError(socket: WebSocket): void {
        try {
            socket.close(1011, "Socket unavailable");
        } catch {
            /* Already closed. */
        }
    }
}
