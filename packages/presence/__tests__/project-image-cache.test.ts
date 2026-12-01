import { describe, expect, it } from "vite-plus/test";
import type { Cache, Response as NativeResponse } from "@cloudflare/workers-types";
import * as Option from "effect/Option";
import { projectImageCache } from "../src/project-image-cache.ts";

const KEY = "https://presence.artisann.dev/projects/example/og-image?v=1";

describe("native project image cache adapter", () => {
    it("turns a miss into None, keeps a hit intact, and keys put by URL", async () => {
        const stored = new Map<string, NativeResponse>();
        const calls: Array<readonly [string, string]> = [];

        const native = {
            match: (key: string) => {
                calls.push(["match", key]);

                return Promise.resolve(stored.get(key));
            },
            put: (key: string, response: NativeResponse) => {
                calls.push(["put", key]);
                stored.set(key, response);

                return Promise.resolve();
            },
        };

        // SAFETY: the adapter calls `match(url)` and `put(url, response)` only, which this
        // double implements with URL keys.
        const cache = projectImageCache(native as Pick<Cache, "match" | "put">);
        const request = new Request(KEY);

        expect(await cache.match(request)).toEqual(Option.none());

        const image = new Response(new Uint8Array([1, 2]), {
            status: 200,
            headers: { "content-type": "image/png" },
        });

        await cache.put(request, image);
        const hit = await cache.match(request);

        expect(Option.isSome(hit)).toBe(true);
        expect(Option.map(hit, (response) => response.status)).toEqual(Option.some(200));
        expect(Option.map(hit, (response) => response.headers.get("content-type"))).toEqual(
            Option.some("image/png"),
        );
        expect(Option.contains(hit, image)).toBe(true);
        expect(calls).toEqual([
            ["match", KEY],
            ["put", KEY],
            ["match", KEY],
        ]);
    });
});
