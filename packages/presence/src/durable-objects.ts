import { DurableObject } from "cloudflare:workers";
import type {
    DurableObjectState,
    KVNamespace,
    Request as NativeRequest,
    Response as NativeResponse,
    WebSocket,
    WebSocketPair as NativeWebSocketPair,
} from "@cloudflare/workers-types";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { PresenceController } from "./presence-object.ts";
import type { PresenceSnapshot } from "./schema.ts";
import { socketUpgradeRefusal } from "./presence-socket.ts";
import { presenceKv } from "./store.ts";
import type { SourcePosition } from "@artisann-port/portfolio-domain/content/content-state";
import { ContentWriterController } from "./content-writer-object.ts";
import type { ContentDecisionPage } from "./content-migration-source.ts";
import type {
    ContentWriterAction,
    ContentWriterErrorKind,
    ContentWriterResult,
    ContentWriterState,
} from "./content-writer.ts";
import { durableObjectStorage } from "./durable-object-storage.ts";

/** The native bindings both Durable Objects receive. */
export interface PresenceObjectEnv {
    readonly PRESENCE_KV: Pick<KVNamespace, "get" | "put">;
}

declare const WebSocketPair: typeof NativeWebSocketPair;

declare const Response: typeof NativeResponse;

/**
 * Native adapter only. Existing class identity and storage namespace remain unchanged.
 *
 * workerd exposes RPC only through prototype methods of a `DurableObject` subclass, so each
 * RPC method has to be declared here. The behavior lives in `ContentWriterController`, which
 * runs against storage fakes outside workerd.
 */
export class ContentWriter extends DurableObject<PresenceObjectEnv> {
    readonly controller: ContentWriterController;
    constructor(state: DurableObjectState, env: PresenceObjectEnv) {
        super(state, env);
        this.controller = new ContentWriterController(
            { storage: durableObjectStorage(state.storage) },
            { PRESENCE_KV: presenceKv(env.PRESENCE_KV) },
            Effect.runPromise,
        );
    }
    getState(): Promise<ContentWriterState> {
        return this.controller.getState();
    }
    apply(
        action: ContentWriterAction,
    ): Promise<ContentWriterResult | { error: ContentWriterErrorKind }> {
        return this.controller.apply(action);
    }
    migrationPrepare(epoch: SourcePosition["epoch"]) {
        return this.controller.migrationPrepare(epoch);
    }
    migrationStatus() {
        return this.controller.migrationStatus();
    }
    migrationBaseline() {
        return this.controller.migrationBaseline();
    }
    migrationEntries(after: SourcePosition["sequence"], take: number) {
        return this.controller.migrationEntries(after, take);
    }
    migrationDecisions(after: ContentDecisionPage["cursor"], take: number) {
        return this.controller.migrationDecisions(after, take);
    }
    migrationFence(epoch: SourcePosition["epoch"], sequence: SourcePosition["sequence"]) {
        return this.controller.migrationFence(epoch, sequence);
    }
    migrationComplete(epoch: SourcePosition["epoch"], sequence: SourcePosition["sequence"]) {
        return this.controller.migrationComplete(epoch, sequence);
    }
    override alarm(): Promise<void> {
        return this.controller.alarm();
    }
}

/** Native adapter only: attached sockets and alarms are owned by workerd. */
export class PresenceDO extends DurableObject<PresenceObjectEnv> {
    readonly controller: PresenceController;
    constructor(state: DurableObjectState, env: PresenceObjectEnv) {
        super(state, env);
        this.controller = new PresenceController(
            durableObjectStorage(state.storage),
            presenceKv(env.PRESENCE_KV),
            () => state.getWebSockets(),
            Effect.runPromise,
        );
    }

    getSnapshot(): Promise<PresenceSnapshot> {
        return this.controller.getSnapshot();
    }
    publishSnapshot(snapshot: PresenceSnapshot): Promise<PresenceSnapshot> {
        return this.controller.publishSnapshot(snapshot);
    }
    override alarm(): Promise<void> {
        return this.controller.alarm();
    }

    override fetch(request: NativeRequest): Promise<NativeResponse> {
        const refusal = socketUpgradeRefusal(request);

        if (Option.isSome(refusal)) {
            return Promise.resolve(new Response(null, { status: refusal.value }));
        }

        const pair = new WebSocketPair();

        return this.controller
            .connect(pair[1], () => this.ctx.acceptWebSocket(pair[1]))
            .then(() => new Response(null, { status: 101, webSocket: pair[0] }));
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
