import * as BrowserRuntime from "@effect/platform-browser/BrowserRuntime";
import type { Renderer } from "effect/ui";
import { HtmlHydrate } from "effect/ui/html";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { Studio } from "./Studio.ts";
import "./studio/renderer.ts";
import "./studio/music.ts";
import "./studio/pet-portrait.ts";

// SAFETY: `src/entry.server.ts` writes this script through `HtmlServerVite`'s document.
const state = JSON.parse(document.getElementById("state")?.textContent ?? "{}") as Renderer.State;

// The page renders straight into `<body>`, so `<body>` is the container it hydrates.
BrowserRuntime.runMain(
    Layer.launch(
        HtmlHydrate.hydrate(
            Studio,
            HtmlHydrate.decodeProps(Studio, state),
            document.body,
            state,
        ).pipe(Layer.provide(FetchHttpClient.layer)),
    ),
);
