import { assert, describe, expect, it } from "vite-plus/test";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { BotConfig, BotConfigError, contentWriterToken } from "../src/config.ts";

const baseEnvironment = {
    DISCORD_BOT_TOKEN: "bot-token",
    DISCORD_BOT_CLIENT_ID: "100000000000000001",
    DISCORD_SERVER_ID: "200000000000000002",
    DISCORD_USER_ID: "300000000000000003",
    DISCORD_NOTES_CHANNEL_ID: "400000000000000004",
    DISCORD_NOTES_WEBHOOK_ID: "500000000000000005",
    DISCORD_NOTES_WEBHOOK_URL: "https://discord.example/webhook",
    PORTFOLIO_API_URL: "https://presence.artisann.dev/",
    CONTENT_WRITER_TOKEN: "writer-token",
    ASSETS_HOST: "assets.artisann.dev",
};

const withEnvironment = <A, E>(environment: Record<string, string>, effect: Effect.Effect<A, E>) =>
    Effect.runPromise(
        Effect.result(
            Effect.provide(
                effect,
                ConfigProvider.layer(
                    ConfigProvider.fromUnknown(environment, { preserveEmptyStrings: true }),
                ),
            ),
        ),
    );

const load = (environment: Record<string, string>) =>
    withEnvironment(environment, Effect.provide(BotConfig, BotConfig.layer));

describe("Discord configuration", () => {
    it("accepts a production HTTPS origin and exposes the shared writer settings", async () => {
        const result = await load(baseEnvironment);

        assert(Result.isSuccess(result));
        expect(result.success.portfolioApiUrl).toBe("https://presence.artisann.dev/");
        expect(result.success.assetsHost).toBe("assets.artisann.dev");

        const token = await withEnvironment(baseEnvironment, contentWriterToken);

        assert(Result.isSuccess(token));
        expect(Redacted.value(token.success)).toBe("writer-token");
    });

    it.each([
        ["surrounding whitespace", " https://presence.artisann.dev/"],
        ["a non-root path", "https://presence.artisann.dev/rpc"],
        ["a query string", "https://presence.artisann.dev/?debug=1"],
        ["credentials", "https://user:password@presence.artisann.dev/"],
        ["non-loopback HTTP", "http://presence.artisann.dev:1338/"],
        ["loopback HTTP without a port", "http://localhost/"],
    ])("rejects %s", async (_reason, portfolioApiUrl) => {
        const result = await load({ ...baseEnvironment, PORTFOLIO_API_URL: portfolioApiUrl });

        assert(Result.isFailure(result));
        assert(Schema.is(BotConfigError)(result.failure));
        expect(result.failure.variable).toBe("PORTFOLIO_API_URL");
        expect(JSON.stringify(result.failure)).not.toContain("writer-token");
    });

    it("rejects an empty writer token without exposing secret values", async () => {
        const result = await withEnvironment(
            { ...baseEnvironment, CONTENT_WRITER_TOKEN: "" },
            contentWriterToken,
        );

        assert(Result.isFailure(result));
        assert(Schema.is(BotConfigError)(result.failure));
        expect(result.failure.variable).toBe("CONTENT_WRITER_TOKEN");
        expect(JSON.stringify(result.failure)).not.toContain("writer-token");
    });
});
