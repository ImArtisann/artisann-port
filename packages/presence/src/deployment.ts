import * as Alchemy from "alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * Where a stack deploys. `Production` keeps the existing production names, cron, and
 * domain. Every other stage is a `Preview` with its own copies, so a test deployment
 * can never overwrite production resources.
 */
export type Deployment = Data.TaggedEnum<{
    Production: {};
    Preview: { readonly stage: string };
}>;

export const Deployment = Data.taggedEnum<Deployment>();

const decodeProductionStage = Schema.decodeUnknownOption(Schema.Literal("prod"));

export const currentDeployment = Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;

    return Option.match(decodeProductionStage(stage), {
        onSome: () => Deployment.Production(),
        onNone: () => Deployment.Preview({ stage }),
    });
});
