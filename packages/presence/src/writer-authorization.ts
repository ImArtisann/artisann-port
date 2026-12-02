import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { PortfolioWorkerEnvironment } from "./portfolio-bindings.ts";

/** Admission to the private writer routes; the writer token never leaves this capability. */
export class WriterAuthorization extends Context.Service<
    WriterAuthorization,
    {
        /** Whether the request carries exactly `Authorization: Bearer <token>`. */
        readonly admits: (request: Request) => boolean;
    }
>()("Portfolio/WriterAuthorization", {
    make: Effect.gen(function* () {
        const native = yield* Cloudflare.WorkerEnvironment;
        // SAFETY: the PortfolioBackend stack binds this runtime-only secret string.
        const env = native as Pick<PortfolioWorkerEnvironment, "CONTENT_WRITER_TOKEN">;
        const expected = `Bearer ${env.CONTENT_WRITER_TOKEN}`;

        return {
            // An empty configured token admits nothing.
            admits: (request: Request) =>
                env.CONTENT_WRITER_TOKEN.length > 0 &&
                request.headers.get("authorization") === expected,
        };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}
