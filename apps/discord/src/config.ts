/**
 * Bot configuration: every variable the owner-only runtime needs, decoded once
 * at startup through Effect Config.
 *
 * Failures name the variable and a fixed, value-free reason: a rejected value
 * is never echoed back into an error, a log, or a span, because several of
 * these variables are secrets. Optional asset settings fall back to the shared
 * assets defaults only when the variable is absent.
 *
 * Secrets are not part of {@link BotConfig}: each one is read by the single
 * adapter that uses it, so no other service can reach a credential.
 */
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { DEFAULT_ASSETS_HOST } from "@artisann-port/assets/config";
import { isPortfolioApiOrigin } from "@artisann-port/presence/config";
import { ApplicationId, ChannelId, GuildId, UserId, WebhookId } from "./discord-schema.ts";

/** Every environment variable the bot reads; startup failures name one of these, never a value. */
export const BotVariable = Schema.Literals([
    "DISCORD_BOT_TOKEN",
    "DISCORD_BOT_CLIENT_ID",
    "DISCORD_SERVER_ID",
    "DISCORD_USER_ID",
    "DISCORD_NOTES_CHANNEL_ID",
    "DISCORD_NOTES_WEBHOOK_ID",
    "DISCORD_NOTES_WEBHOOK_URL",
    "CONTENT_WRITER_TOKEN",
    "PORTFOLIO_API_URL",
    "ASSETS_HOST",
]);

export type BotVariable = typeof BotVariable.Type;

/** Startup refused a variable. `issue` is a fixed phrase, never the value. */
export class BotConfigError extends Schema.TaggedError<
    BotConfigError,
    { readonly brand: unique symbol }
>()("Discord.BotConfigError", {
    variable: BotVariable,
    issue: Schema.String,
}) {}

/** The Portfolio API origin the typed HTTP client targets. */
export const PortfolioApiOrigin = Schema.String.check(Schema.makeFilter(isPortfolioApiOrigin)).pipe(
    Schema.brand("Discord.PortfolioApiOrigin"),
);

export type PortfolioApiOrigin = typeof PortfolioApiOrigin.Type;

/** A bare hostname: no scheme, port, path, or query. */
export const AssetsHost = Schema.String.check(
    Schema.isPattern(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/iu),
).pipe(Schema.brand("Discord.AssetsHost"));

export type AssetsHost = typeof AssetsHost.Type;

/** The decoded, validated configuration every bot service is built from. */
export interface BotConfigService {
    /** Application (client) id, verified against `rest.getMyApplication()`. */
    readonly clientId: ApplicationId;
    /** The single guild this bot operates in. */
    readonly serverId: GuildId;
    /** The owner/observed user whose presence is published. */
    readonly userId: UserId;
    /** Private review channel every pending-note message is posted to. */
    readonly notesChannelId: ChannelId;
    /** Application-owned webhook id, verified against application and channel. */
    readonly notesWebhookId: WebhookId;
    /** Portfolio API origin used by the typed HTTP client. */
    readonly portfolioApiUrl: PortfolioApiOrigin;
    /** Public assets host photo URLs are built from. */
    readonly assetsHost: AssetsHost;
}

const SNOWFLAKE_ISSUE = "Expected a 17-20 digit Discord snowflake";

const rawConfig = Config.all({
    clientId: Config.String("DISCORD_BOT_CLIENT_ID"),
    serverId: Config.String("DISCORD_SERVER_ID"),
    userId: Config.String("DISCORD_USER_ID"),
    notesChannelId: Config.String("DISCORD_NOTES_CHANNEL_ID"),
    notesWebhookId: Config.String("DISCORD_NOTES_WEBHOOK_ID"),
    portfolioApiUrl: Config.String("PORTFOLIO_API_URL"),
    assetsHost: Config.String("ASSETS_HOST").pipe(Config.withDefault(DEFAULT_ASSETS_HOST)),
});

/**
 * Decode one variable or fail with its name and a fixed reason. Every
 * validated variable shares this lockstep behavior, and no branch ever puts
 * the value into the failure.
 */
const decodeVariable =
    <A>(variable: BotVariable, schema: Schema.Codec<A, string>, issue: string) =>
    (value: string): Effect.Effect<A, BotConfigError> =>
        Schema.is(schema)(value)
            ? Effect.succeed(value)
            : Effect.fail(new BotConfigError({ variable, issue }));

/** A required secret: present and non-empty. Failures name only the variable. */
const requiredSecret = (variable: BotVariable, issue: string) =>
    Effect.gen(function* () {
        const secret = yield* Config.Redacted(variable);

        if (Redacted.value(secret).length === 0) {
            return yield* new BotConfigError({ variable, issue });
        }

        return secret;
    });

/** The bot account token; only the dfx configuration layer reads it. */
export const discordBotToken = requiredSecret("DISCORD_BOT_TOKEN", "Expected a non-empty token");

/** The shared writer bearer secret; only the Portfolio HTTP client reads it. */
export const contentWriterToken = requiredSecret(
    "CONTENT_WRITER_TOKEN",
    "Expected a non-empty token",
);

/** The application-owned notes webhook URL; only the notes moderation flow reads it. */
export const notesWebhookUrl = requiredSecret(
    "DISCORD_NOTES_WEBHOOK_URL",
    "Expected a non-empty webhook URL",
);

/** Strict configuration from the environment; failures name only the variable. */
export class BotConfig extends Context.Service<BotConfig, BotConfigService>()(
    "@artisann-port/discord/BotConfig",
) {
    static readonly make = Effect.gen(function* () {
        const values = yield* rawConfig;

        const clientId = yield* decodeVariable(
            "DISCORD_BOT_CLIENT_ID",
            ApplicationId,
            SNOWFLAKE_ISSUE,
        )(values.clientId);

        const serverId = yield* decodeVariable(
            "DISCORD_SERVER_ID",
            GuildId,
            SNOWFLAKE_ISSUE,
        )(values.serverId);

        const userId = yield* decodeVariable(
            "DISCORD_USER_ID",
            UserId,
            SNOWFLAKE_ISSUE,
        )(values.userId);

        const notesChannelId = yield* decodeVariable(
            "DISCORD_NOTES_CHANNEL_ID",
            ChannelId,
            SNOWFLAKE_ISSUE,
        )(values.notesChannelId);

        const notesWebhookId = yield* decodeVariable(
            "DISCORD_NOTES_WEBHOOK_ID",
            WebhookId,
            SNOWFLAKE_ISSUE,
        )(values.notesWebhookId);

        const portfolioApiUrl = yield* decodeVariable(
            "PORTFOLIO_API_URL",
            PortfolioApiOrigin,
            "Expected a trimmed HTTPS origin with no credentials, query, or fragment; HTTP is limited to localhost or 127.0.0.1 with an explicit port",
        )(values.portfolioApiUrl);

        const assetsHost = yield* decodeVariable(
            "ASSETS_HOST",
            AssetsHost,
            "Expected a bare hostname without scheme, port, or path",
        )(values.assetsHost);

        return BotConfig.of({
            clientId,
            serverId,
            userId,
            notesChannelId,
            notesWebhookId,
            portfolioApiUrl,
            assetsHost,
        });
    });

    static readonly layer = Layer.effect(this, this.make);
}
