import { describe, expect, it } from "vite-plus/test";
import * as Option from "effect/Option";
import { clientKey, readOrMintVisitor } from "../src/server/visitor.ts";

const KNOWN_ID = "0123456789abcdef0123456789abcdef";

describe("native visitor cookie boundary", () => {
    it("mints a private cookie and reuses its identity on the next request", () => {
        const first = readOrMintVisitor(new Request("https://jakes.cat/api/deck"));
        const cookie = Option.getOrThrow(first.cookie);
        expect(first.id).toMatch(/^[0-9a-f]{32}$/u);
        expect(cookie).toContain("HttpOnly");
        expect(cookie).toContain("SameSite=Lax");
        expect(cookie).toContain("Secure");
        expect(cookie).toContain("Max-Age=31536000");

        const second = readOrMintVisitor(
            new Request("https://jakes.cat/api/hearts", {
                headers: { cookie },
            }),
        );

        expect(second).toEqual({ id: first.id, cookie: Option.none() });
    });
    it("preserves existing identities and replaces malformed cookies", () => {
        expect(
            readOrMintVisitor(
                new Request("https://jakes.cat/api/top", {
                    headers: { cookie: `other=x; jc_visitor=${KNOWN_ID}` },
                }),
            ),
        ).toEqual({ id: KNOWN_ID, cookie: Option.none() });

        const invalid = readOrMintVisitor(
            new Request("http://localhost/api/deck", {
                headers: { cookie: "jc_visitor=not-valid" },
            }),
        );

        expect(invalid.id).toMatch(/^[0-9a-f]{32}$/u);
        expect(Option.getOrThrow(invalid.cookie)).not.toContain("Secure");
    });
    it("buckets by the trusted edge header, never user supplied forwarded headers", () => {
        expect(
            clientKey(
                new Request("https://jakes.cat", {
                    headers: { "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "attacker" },
                }),
            ),
        ).toBe("203.0.113.7");
        expect(
            clientKey(
                new Request("https://jakes.cat", { headers: { "x-forwarded-for": "attacker" } }),
            ),
        ).toBe("unknown-client");
    });
});
