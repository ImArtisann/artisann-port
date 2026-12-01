import { afterEach, expect, it, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import { ApiError } from "../src/lib/api-client.ts";
import { loadSiteContent } from "../src/lib/site-content.ts";

afterEach(() => vi.unstubAllGlobals());

it("refuses corrupt published content instead of generating the site from seed data", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ records: "invalid document" })));

    const error = await Effect.runPromise(Effect.flip(loadSiteContent()));

    expect(error).toBeInstanceOf(ApiError);
    expect(error.operation).toBe("/api/content");
});
