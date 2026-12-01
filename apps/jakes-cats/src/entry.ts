import { HtmlHydrate, BrowserRouter } from "@effect/ui/html";
import type { Renderer } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { App, appPropsFromState } from "./App.ts";
import { CatsRoute } from "./routes.ts";
import "./styles.css";

// SAFETY: the Worker writes this script from `HtmlServer.serializeState`.
const state = JSON.parse(document.getElementById("state")?.textContent ?? "{}") as Renderer.State;

Layer.launch(
    HtmlHydrate.hydrate(App, appPropsFromState(state), document.body, state).pipe(
        Layer.provide([
            // The app restores its own scroll position once a page's data has loaded.
            BrowserRouter.layer({
                routes: CatsRoute,
                scroll: false,
                announce: false,
                focus: false,
            }),
            FetchHttpClient.layer,
        ]),
    ),
).pipe(Effect.runFork);
