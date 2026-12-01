import { HtmlHydrate, BrowserRouter } from "@effect/ui/html";
import type { Renderer } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { App, appPropsFromState } from "./App.ts";
import { CatsRoute, resolveCatsUrl, routerUrl } from "./routes.ts";
import "./styles.css";

// SAFETY: the Worker writes this script from `HtmlServer.serializeState`.
const state = JSON.parse(document.getElementById("state")?.textContent ?? "{}") as Renderer.State;

// A path the Router can't start on got the server's 404 page; it stays static, with plain links.
if (resolveCatsUrl(location.pathname).routable) {
    const start = routerUrl(location.pathname, location.search);
    if (start !== location.pathname + location.search) {
        history.replaceState(history.state, "", start + location.hash);
    }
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
}
