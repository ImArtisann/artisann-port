import * as Schema from "effect/Schema";

/** The public Turnstile site key the build reads from `PUBLIC_TURNSTILE_SITE_KEY`. */
export const TurnstileSiteKey = Schema.String.pipe(Schema.brand("TurnstileSiteKey"));

export type TurnstileSiteKey = typeof TurnstileSiteKey.Type;
