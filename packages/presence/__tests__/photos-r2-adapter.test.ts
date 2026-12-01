import { describe, expect, it } from "vite-plus/test";
import type {
    R2Bucket,
    R2Conditional,
    R2ListOptions,
    R2Object,
    R2Objects,
    R2PutOptions,
} from "@cloudflare/workers-types";
import * as Option from "effect/Option";
import { photosR2MutationBinding } from "../src/photos-service.ts";

const KEY = "cats/12345678901234567.webp";

function r2Object(key: string, etag: string): R2Object {
    return {
        key,
        version: `version-${etag}`,
        size: 12,
        etag,
        httpEtag: `"${etag}"`,
        checksums: { toJSON: () => ({}) },
        uploaded: new Date("2026-09-10T12:00:00.000Z"),
        customMetadata: { photoOperationId: "cats-upload:12345678901234567" },
        storageClass: "Standard",
        writeHttpMetadata: () => {},
    };
}

/** Records every call; refuses each conditional put, as R2 does when its precondition fails. */
class RecordingBucket implements Pick<R2Bucket, "head" | "put" | "delete" | "list"> {
    readonly heads: string[] = [];
    readonly puts: {
        readonly key: string;
        readonly value: Uint8Array;
        readonly options: Option.Option<R2PutOptions>;
    }[] = [];
    readonly deletes: (string | string[])[] = [];
    readonly lists: Option.Option<R2ListOptions>[] = [];
    readonly written = r2Object(KEY, "etag-written");
    readonly listed: R2Objects = {
        objects: [r2Object(KEY, "etag-listed")],
        delimitedPrefixes: [],
        truncated: true,
        cursor: "next-page",
    };
    stored: Option.Option<R2Object> = Option.none();

    async head(key: string) {
        this.heads.push(key);

        return Option.getOrNull(this.stored);
    }

    put(key: string, value: Uint8Array, options: { onlyIf: R2Conditional }): Promise<null>;
    put(key: string, value: Uint8Array, options?: R2PutOptions): Promise<R2Object>;
    async put(key: string, value: Uint8Array, options?: R2PutOptions) {
        this.puts.push({ key, value, options: Option.fromUndefinedOr(options) });

        return options?.onlyIf === undefined ? this.written : null;
    }

    async delete(keys: string | string[]) {
        this.deletes.push(keys);
    }

    async list(options?: R2ListOptions) {
        this.lists.push(Option.fromUndefinedOr(options));

        return this.listed;
    }
}

const putOptions = {
    customMetadata: { photoOperationId: "cats-upload:12345678901234567", photoDigest: "digest" },
    httpMetadata: {
        contentType: "image/webp",
        cacheControl: "public, max-age=60, must-revalidate",
    },
};

describe("photosR2MutationBinding", () => {
    it("turns an absent head into None and a stored object into Some of that object", async () => {
        const bucket = new RecordingBucket();
        const binding = photosR2MutationBinding(bucket);

        expect(await binding.head(KEY)).toEqual(Option.none());

        const stored = r2Object(KEY, "etag-stored");
        bucket.stored = Option.some(stored);
        const found = await binding.head(KEY);

        expect(Option.isSome(found) && found.value === stored).toBe(true);
        expect(bucket.heads).toEqual([KEY, KEY]);
    });

    it("passes put arguments through and maps a refused conditional put to None", async () => {
        const bucket = new RecordingBucket();
        const binding = photosR2MutationBinding(bucket);
        const bytes = new Uint8Array([0x52, 0x49, 0x46, 0x46]);
        const conditional = { ...putOptions, onlyIf: { etagDoesNotMatch: "*" } };

        expect(await binding.put(KEY, bytes, conditional)).toEqual(Option.none());

        const written = await binding.put(KEY, bytes, putOptions);

        expect(Option.isSome(written) && written.value === bucket.written).toBe(true);
        expect(bucket.puts).toEqual([
            { key: KEY, value: bytes, options: Option.some(conditional) },
            { key: KEY, value: bytes, options: Option.some(putOptions) },
        ]);
        expect(bucket.puts.every((call) => call.value === bytes)).toBe(true);
        expect(
            bucket.puts.map((call) =>
                Option.exists(
                    call.options,
                    (options) => options === conditional || options === putOptions,
                ),
            ),
        ).toEqual([true, true]);
    });

    it("passes delete and list calls through unchanged", async () => {
        const bucket = new RecordingBucket();
        const binding = photosR2MutationBinding(bucket);
        const listOptions = { prefix: "cats/", cursor: "page-1", limit: 50 };

        await binding.delete(KEY);
        const page = await binding.list(listOptions);

        expect(bucket.deletes).toEqual([KEY]);
        expect(page).toBe(bucket.listed);
        expect(bucket.lists).toEqual([Option.some(listOptions)]);
        expect(
            bucket.lists.every((call) => Option.exists(call, (options) => options === listOptions)),
        ).toBe(true);
    });
});
