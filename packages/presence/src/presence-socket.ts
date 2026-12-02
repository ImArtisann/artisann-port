import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** The status answering a request on the presence socket path that is not an upgrade. */
export const SocketRefusalStatus = Schema.Literals([405, 426]);

export type SocketRefusalStatus = typeof SocketRefusalStatus.Type;

/** The parts of a request that decide whether it may open the read-only presence socket. */
export interface SocketUpgradeRequest {
    readonly method: string;
    readonly headers: Pick<Headers, "get">;
}

const isGet = Schema.is(Schema.Literal("GET"));

const isWebSocketUpgrade = Schema.is(Schema.Literal("websocket"));

/**
 * Why a request on the presence socket path cannot open a socket: `405` for any method but
 * GET, `426` without `Upgrade: websocket`. Every worker on the path answers these itself,
 * so a stray request never wakes the presence object.
 */
export function socketUpgradeRefusal(
    request: SocketUpgradeRequest,
): Option.Option<SocketRefusalStatus> {
    if (!isGet(request.method)) return Option.some(405);

    if (!isWebSocketUpgrade(request.headers.get("upgrade")?.toLowerCase())) return Option.some(426);

    return Option.none();
}
