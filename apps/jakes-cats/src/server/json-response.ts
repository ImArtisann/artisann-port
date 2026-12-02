import type * as Schema from "effect/Schema";

/** A JSON answer that is never cached, as every Cats API and control response is. */
export function jsonResponse(body: Schema.Json, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
}
