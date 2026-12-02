import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { PRESENCE_KV_TITLE } from "./config.ts";
import { currentDeployment, Deployment } from "./deployment.ts";

export const Snapshots = Cloudflare.KV.Namespace(
    "Snapshots",
    Effect.gen(function* () {
        return {
            title: Deployment.$match(yield* currentDeployment, {
                Production: () => PRESENCE_KV_TITLE,
                Preview: ({ stage }) => `${PRESENCE_KV_TITLE}-${stage}`,
            }),
        };
    }),
);
