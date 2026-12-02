import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const VISITOR_COOKIE = "jc_visitor";

export const VISITOR_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

/** The anonymous visitor a `jc_visitor` cookie names; never shown in a response or a log. */
export const VisitorId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u)).pipe(
    Schema.brand("VisitorId"),
);

export type VisitorId = typeof VisitorId.Type;

export const decodeVisitorId = Schema.decodeUnknownOption(VisitorId);

/** The client the edge rate limiter counts: its connecting IP, or one shared unknown client. */
export const ClientKey = Schema.String.pipe(Schema.brand("ClientKey"));

export type ClientKey = typeof ClientKey.Type;

/** Who asks for a write: the visitor it is stored for, and the client the rate limit counts. */
export interface Requester {
    readonly visitorId: VisitorId;
    readonly client: ClientKey;
}

export function visitorIdFromBytes(bytes: Uint8Array): VisitorId {
    let id = "";

    for (const byte of bytes) id += byte.toString(16).padStart(2, "0");

    return VisitorId.make(id);
}

export interface Visitor {
    readonly id: VisitorId;
    readonly cookie: Option.Option<string>;
}

/**
 * The visitor the request's `jc_visitor` cookie names or, without a valid one, a freshly minted
 * random visitor with the `Set-Cookie` that keeps it.
 */
export function readOrMintVisitor(request: Request): Visitor {
    for (const part of (request.headers.get("cookie") ?? "").split(";")) {
        const [name, value] = part.trim().split("=");

        if (name !== VISITOR_COOKIE) continue;
        const known = decodeVisitorId(value);

        if (Option.isSome(known)) return { id: known.value, cookie: Option.none() };
    }

    const id = visitorIdFromBytes(crypto.getRandomValues(new Uint8Array(16)));
    const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";

    return {
        id,
        cookie: Option.some(
            `${VISITOR_COOKIE}=${id}; Path=/; Max-Age=${VISITOR_COOKIE_MAX_AGE_SECONDS}; HttpOnly; SameSite=Lax${secure}`,
        ),
    };
}

export function clientKey(request: Request): ClientKey {
    return ClientKey.make(request.headers.get("cf-connecting-ip") ?? "unknown-client");
}
