import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

/** The status answering a request on the presence socket path that is not an upgrade. */
export const SocketRefusalStatus = Schema.Literals([405, 426]);

export type SocketRefusalStatus = typeof SocketRefusalStatus.Type;

/** The parts of a request that decide whether it may open the read-only presence socket. */
export interface SocketUpgradeRequest {
    readonly method: string;
    readonly headers: Pick<Headers, "get">;
}

/** RFC 6455 §4.1: the opening handshake is a GET request. */
const isHandshakeMethod = Schema.is(Schema.Struct({ method: Schema.Literal("GET") }));

/** RFC 6455 §4.1: the `Upgrade` header names `websocket`, in any letter case. */
const decodeWebSocketUpgrade = Schema.decodeUnknownOption(
    Schema.String.pipe(
        Schema.decode(SchemaTransformation.toLowerCase()),
        Schema.decodeTo(Schema.Literal("websocket")),
    ),
);

/**
 * Why a request on the presence socket path cannot open a socket: `405` for any method but
 * GET, `426` without `Upgrade: websocket`. Every worker on the path answers these itself,
 * so a stray request never wakes the presence object.
 */
export function socketUpgradeRefusal(
    request: SocketUpgradeRequest,
): Option.Option<SocketRefusalStatus> {
    if (!isHandshakeMethod(request)) return Option.some(405);

    return Option.match(decodeWebSocketUpgrade(request.headers.get("upgrade")), {
        onNone: () => Option.some(426),
        onSome: () => Option.none(),
    });
}
