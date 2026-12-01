import { assert, describe, expect, it } from "vite-plus/test";
import type { KVNamespace } from "@cloudflare/workers-types";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Option from "effect/Option";
import { DocumentStoreError, kvDocumentStore, presenceKv } from "../src/store.ts";

const TOKEN = "super-secret-kv-token";

const KEY = "site-content";

describe("native KV binding store", () => {
    it("reports failures as a sanitized error without the failing value", async () => {
        const namespace = {
            get: () => Promise.reject(new Error(`kv exploded with ${TOKEN}`)),
            put: () => Promise.reject(new Error(`kv exploded with ${TOKEN}`)),
        };

        const store = kvDocumentStore(namespace, KEY);

        const read = await Effect.runPromise(Effect.result(store.read));
        const write = await Effect.runPromise(Effect.result(store.write("{}")));

        const outcomes: Array<Result.Result<unknown, DocumentStoreError>> = [read, write];

        for (const result of outcomes) {
            assert(Result.isFailure(result));
            expect(result.failure).toBeInstanceOf(DocumentStoreError);
            expect(result.failure.status).toBeNull();
            expect(JSON.stringify(result.failure)).not.toContain(TOKEN);
        }
    });

    it("keeps missing keys distinct from failed reads", async () => {
        const store = kvDocumentStore(
            { get: () => Promise.resolve(Option.none()), put: () => Promise.resolve() },
            KEY,
        );

        const document = await Effect.runPromise(store.read);

        expect(Option.isNone(document)).toBe(true);
    });
});

describe("native KV adapter", () => {
    it("turns a missing key into None and passes calls through unchanged", async () => {
        const values = new Map([["present", "stored document"]]);
        const calls: Array<readonly [string, ...string[]]> = [];

        const native = {
            get: (key: string) => {
                calls.push(["get", key]);

                return Promise.resolve(values.get(key) ?? null);
            },
            put: (key: string, value: string) => {
                calls.push(["put", key, value]);
                values.set(key, value);

                return Promise.resolve();
            },
        };

        // SAFETY: the adapter calls only the single-key text `get` overload and the plain
        // `put(key, value)` overload, which are exactly the ones this double implements.
        const kv = presenceKv(native as Pick<KVNamespace, "get" | "put">);

        expect(await kv.get("missing")).toEqual(Option.none());
        expect(await kv.get("present")).toEqual(Option.some("stored document"));
        await kv.put("written", "next document");

        expect(calls).toEqual([
            ["get", "missing"],
            ["get", "present"],
            ["put", "written", "next document"],
        ]);
        expect(values.get("written")).toBe("next document");
    });
});
