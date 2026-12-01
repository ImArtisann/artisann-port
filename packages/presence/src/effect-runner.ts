import type * as Effect from "effect/Effect";

/**
 * Runs one controller Effect to a Promise. The native Durable Object classes
 * pass `Effect.runPromise`, so runtime execution stays at the workerd boundary.
 */
export type EffectRunner = <A, E>(effect: Effect.Effect<A, E>) => Promise<A>;
