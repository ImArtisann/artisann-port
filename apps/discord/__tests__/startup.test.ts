import { assert, describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { DiscordConfig, DiscordRESTLive, MemoryRateLimitStoreLive } from "dfx";
import { CommandsStartupError, syncConfiguredGuild } from "../src/commands.ts";
import { AssetsHost, BotConfig, type BotConfigService, PortfolioApiOrigin } from "../src/config.ts";
import { BotStartupError, verifyStartupIdentity } from "../src/main.ts";
import { ApplicationId, ChannelId, GuildId, UserId, WebhookId } from "../src/discord-schema.ts";

const CLIENT_ID = ApplicationId.make("111111111111111111");

const SERVER_ID = GuildId.make("222222222222222222");

const NOTES_CHANNEL_ID = ChannelId.make("444444444444444444");

const WEBHOOK_ID = WebhookId.make("555555555555555555");

/** Secret-looking values in every part of a failed Discord exchange. */
const SECRETS = {
    botToken: "secret-bot-token",
    webhookToken: "secret-webhook-token",
    url: "secret-url-segment",
    header: "secret-header-value",
    body: "secret-body-text",
};

const config: BotConfigService = {
    clientId: CLIENT_ID,
    serverId: SERVER_ID,
    userId: UserId.make("333333333333333333"),
    notesChannelId: NOTES_CHANNEL_ID,
    notesWebhookId: WEBHOOK_ID,
    portfolioApiUrl: PortfolioApiOrigin.make("https://presence.artisann.dev"),
    assetsHost: AssetsHost.make("assets.artisann.dev"),
};

/** A 401 that carries a secret in its header and body. */
const leakyRefusal = () =>
    Response.json(
        { message: SECRETS.body, code: 0 },
        { status: 401, headers: { "x-leak": SECRETS.header } },
    );

/** dfx REST over a scripted transport whose base URL also carries a secret. */
const startupLayer = (reply: (method: string, path: string) => Response) =>
    Layer.mergeAll(
        DiscordRESTLive.pipe(
            Layer.provide(
                Layer.mergeAll(
                    DiscordConfig.layer({
                        token: Redacted.make(SECRETS.botToken),
                        rest: { baseUrl: `https://discord.test/${SECRETS.url}/api/v10` },
                    }),
                    MemoryRateLimitStoreLive,
                    Layer.succeed(
                        HttpClient.HttpClient,
                        HttpClient.make((request, url) =>
                            Effect.succeed(
                                HttpClientResponse.fromWeb(
                                    request,
                                    reply(request.method, url.pathname),
                                ),
                            ),
                        ),
                    ),
                ),
            ),
        ),
        Layer.succeed(BotConfig, config),
    );

const expectNoSecret = (failure: BotStartupError | CommandsStartupError) => {
    const rendered = `${JSON.stringify(failure)} ${String(failure)} ${failure.message}`;

    for (const secret of Object.values(SECRETS)) expect(rendered).not.toContain(secret);
};

describe("startup errors from Discord REST failures", () => {
    it("names only DISCORD_BOT_TOKEN and the status when the application read fails", async () => {
        const result = await Effect.runPromise(
            Effect.result(verifyStartupIdentity).pipe(
                Effect.provide(startupLayer(() => leakyRefusal())),
            ),
        );

        assert(Result.isFailure(result));
        assert(Schema.is(BotStartupError)(result.failure));
        expect(result.failure.variable).toBe("DISCORD_BOT_TOKEN");
        expect(result.failure.issue).toBe(
            "The authenticated application could not be read (HTTP 401)",
        );
        expectNoSecret(result.failure);
    });

    it("names only DISCORD_NOTES_WEBHOOK_ID and the status when the webhook read fails", async () => {
        const layer = startupLayer((_method, path) => {
            if (path.endsWith("/applications/@me")) return Response.json({ id: CLIENT_ID });

            if (path.endsWith(`/channels/${NOTES_CHANNEL_ID}`)) {
                return Response.json({ id: NOTES_CHANNEL_ID, type: 0, guild_id: SERVER_ID });
            }

            return leakyRefusal();
        });

        const result = await Effect.runPromise(
            Effect.result(verifyStartupIdentity).pipe(Effect.provide(layer)),
        );

        assert(Result.isFailure(result));
        assert(Schema.is(BotStartupError)(result.failure));
        expect(result.failure.variable).toBe("DISCORD_NOTES_WEBHOOK_ID");
        expect(result.failure.issue).toBe("The configured webhook could not be read (HTTP 401)");
        expectNoSecret(result.failure);
    });

    it("names only the review channel stage and the status when its read fails", async () => {
        const layer = startupLayer((method) =>
            method === "PUT" ? Response.json([]) : leakyRefusal(),
        );

        const result = await Effect.runPromise(
            Effect.result(syncConfiguredGuild).pipe(Effect.provide(layer)),
        );

        assert(Result.isFailure(result));
        assert(Schema.is(CommandsStartupError)(result.failure));
        expect(result.failure.stage).toBe("DISCORD_NOTES_CHANNEL_ID");
        expect(result.failure.reason).toBe("the review channel could not be read (HTTP 401)");
        expectNoSecret(result.failure);
    });
});
