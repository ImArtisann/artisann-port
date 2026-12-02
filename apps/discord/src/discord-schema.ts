/**
 * Discord identifiers this bot compares against its configuration. Each kind of snowflake gets its
 * own brand, so a guild id can never be passed where a user or channel id is expected. Values are
 * decoded once where they enter the bot: configuration at startup, Gateway dispatches in the
 * presence worker, and interactions when they are authorized.
 */
import * as Schema from "effect/Schema";

/** Discord snowflakes as the shared content contract defines them. */
const Snowflake = Schema.String.check(Schema.isPattern(/^[0-9]{17,20}$/u));

export const ApplicationId = Snowflake.pipe(Schema.brand("Discord.ApplicationId"));

export type ApplicationId = typeof ApplicationId.Type;

export const GuildId = Snowflake.pipe(Schema.brand("Discord.GuildId"));

export type GuildId = typeof GuildId.Type;

export const UserId = Snowflake.pipe(Schema.brand("Discord.UserId"));

export type UserId = typeof UserId.Type;

export const ChannelId = Snowflake.pipe(Schema.brand("Discord.ChannelId"));

export type ChannelId = typeof ChannelId.Type;

export const WebhookId = Snowflake.pipe(Schema.brand("Discord.WebhookId"));

export type WebhookId = typeof WebhookId.Type;

/** REST statuses meaning the application is not installed in the guild yet. */
export const NotInstalledStatus = Schema.Literals([403, 404]);
