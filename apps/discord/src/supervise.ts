import type * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

/** How long a supervised loop waits after a failure before it runs again. */
export const SUPERVISOR_RESTART_SPACING = Duration.seconds(5);

/**
 * AGENTS.md: "Supervise long fibers: log the cause, retry on a bounded cadence." Every failure is
 * passed to `logFailure`; a typed failure restarts `effect` after {@link SUPERVISOR_RESTART_SPACING},
 * forever. A count bound would be wrong here: once spent, the bot would stop handling interactions
 * or presence for good. A defect is logged and then ends the loop.
 */
export const superviseForever = <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    logFailure: (cause: Cause.Cause<E>) => Effect.Effect<void>,
): Effect.Effect<A, never, R> => {
    const supervised: Effect.Effect<A, never, R> = effect.pipe(
        Effect.tapCause(logFailure),
        Effect.catch(() =>
            Effect.sleep(SUPERVISOR_RESTART_SPACING).pipe(
                Effect.andThen(Effect.suspend(() => supervised)),
            ),
        ),
    );

    return supervised;
};
