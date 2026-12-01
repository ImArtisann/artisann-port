import type { CatsApiFailure } from "#domain/ApiFailure";
import type { CommentInput, CommentResult } from "#domain/Contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { CatsApi } from "../../photos/services/CatsApi.ts";

/**
 * Posts comments for as long as the app runs. A post runs in the writer's own scope, so a page the
 * visitor leaves stops waiting for the answer but never cancels the write.
 */
export class CommentWriter extends Context.Service<
    CommentWriter,
    {
        readonly post: (input: CommentInput) => Effect.Effect<CommentResult, CatsApiFailure>;
    }
>()("cats/CommentWriter", {
    make: Effect.gen(function* () {
        const api = yield* CatsApi;
        const scope = yield* Scope.Scope;

        return {
            post: (input) =>
                Effect.forkIn(api.comment(input), scope).pipe(
                    Effect.flatMap(Fiber.join),
                    Effect.withSpan("CommentWriter.post"),
                ),
        };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}
