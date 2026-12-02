import { assert, describe, expect, it } from "vite-plus/test";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { superviseForever } from "../src/supervise.ts";

const SECRET = "secret-token-in-a-failure";

class LeakyFailure extends Schema.TaggedError<LeakyFailure, { readonly brand: unique symbol }>()(
    "LeakyFailure",
    {
        token: Schema.String,
    },
) {}

/** Every log line the supervised program writes, with its message and cause rendered. */
const captureLogs = (lines: Array<string>) =>
    Logger.layer([
        Logger.make(({ message, cause }) => {
            lines.push(`${JSON.stringify(message)} ${Cause.pretty(cause)}`);
        }),
    ]);

describe("superviseForever", () => {
    it("restarts a failing loop every 5 seconds, never gives up, and logs no secret", async () => {
        const lines: Array<string> = [];

        const attempts = await Effect.runPromise(
            Effect.gen(function* () {
                const counter = yield* Ref.make(0);

                const failing = Ref.update(counter, (count) => count + 1).pipe(
                    Effect.andThen(Effect.fail(new LeakyFailure({ token: SECRET }))),
                );

                const fiber = yield* superviseForever(failing, () =>
                    Effect.logError("loop failed"),
                ).pipe(Effect.forkChild);

                yield* TestClock.adjust("4999 millis");
                const beforeSpacing = yield* Ref.get(counter);
                yield* TestClock.adjust("1 millis");
                const afterSpacing = yield* Ref.get(counter);

                yield* TestClock.adjust("5 seconds").pipe(
                    Effect.replicateEffect(98, { discard: true }),
                );

                const afterManyFailures = yield* Ref.get(counter);
                const stillRunning = fiber.pollUnsafe() === undefined;
                yield* Fiber.interrupt(fiber);

                return { beforeSpacing, afterSpacing, afterManyFailures, stillRunning };
            }).pipe(Effect.provide(Layer.mergeAll(TestClock.layer(), captureLogs(lines)))),
        );

        expect(attempts).toEqual({
            beforeSpacing: 1,
            afterSpacing: 2,
            afterManyFailures: 100,
            stillRunning: true,
        });
        expect(lines).toHaveLength(100);
        expect(lines.every((line) => line.includes("loop failed"))).toBe(true);
        expect(lines.some((line) => line.includes(SECRET))).toBe(false);
    });

    it("logs a defect and ends the loop instead of restarting it", async () => {
        const failures: Array<boolean> = [];

        const exit = await Effect.runPromiseExit(
            superviseForever(Effect.die("broken invariant"), (cause) =>
                Effect.sync(() => {
                    failures.push(Cause.hasDies(cause));
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        );

        assert(Exit.isFailure(exit));
        expect(Cause.hasDies(exit.cause)).toBe(true);
        expect(failures).toEqual([true]);
    });
});
