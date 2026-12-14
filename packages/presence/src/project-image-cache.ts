import type { Cache, Response as NativeResponse } from "@cloudflare/workers-types";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { ProjectImageCache } from "./project-preview.ts";

/**
 * workerd's global `Response`, as workers-types declares it (see durable-objects.ts).
 * Presence otherwise compiles against Node's declaration of the same class.
 */
declare const Response: typeof NativeResponse;

const isNativeResponse = Schema.is(Schema.instanceOf(Response));

const isResponse = Schema.is(Schema.instanceOf(globalThis.Response));

/**
 * Wrap the native cache once, where the Worker reaches `caches.default`. The
 * key is a header-less GET request, so its URL selects the same entry. A miss
 * (`undefined`) becomes `None`. The instance checks only reconcile the Node and
 * workers-types declarations of `Response`: in workerd both name one class.
 */
export function projectImageCache(cache: Pick<Cache, "match" | "put">): ProjectImageCache {
    return {
        match: (request) =>
            cache
                .match(request.url)
                .then((cached) => Option.filter(Option.fromUndefinedOr(cached), isResponse)),
        put: (request, response) =>
            isNativeResponse(response)
                ? cache.put(request.url, response)
                : Promise.reject(new TypeError("Project preview cache needs a native Response")),
    };
}
