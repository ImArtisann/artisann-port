import * as Schema from "effect/Schema";

/** The public Turnstile site key the build reads from `PUBLIC_TURNSTILE_SITE_KEY`. */
export const TurnstileSiteKey = Schema.String.pipe(Schema.brand("TurnstileSiteKey"));

export type TurnstileSiteKey = typeof TurnstileSiteKey.Type;

/**
 * Which Turnstile challenge a token answers. Opening, moving or sending from the composer starts
 * a new one, so a token from an earlier challenge is ignored.
 */
export const ChallengeGeneration = Schema.Finite.pipe(Schema.brand("ChallengeGeneration"));

export type ChallengeGeneration = typeof ChallengeGeneration.Type;

export const FIRST_CHALLENGE = ChallengeGeneration.make(0);

export const nextChallenge = (generation: ChallengeGeneration) =>
    ChallengeGeneration.make(generation + 1);
