import { BrowserRuntime } from "@effect/platform-browser";
import { Router, type Renderer } from "@effect/ui";
import { BrowserRouter, HtmlHydrate } from "@effect/ui/html";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { App } from "./App.ts";
import { AppRoute, resolveAppUrl, routerUrl } from "./routes.ts";

const hydrate = () => {
    const start = routerUrl(location.pathname, location.search);

    if (start !== location.pathname + location.search)
        history.replaceState(history.state, "", start + location.hash);

    // SAFETY: src/entry.server.ts writes this script from the rendered page's state.
    const state = JSON.parse(
        document.getElementById("state")?.textContent ?? "{}",
    ) as Renderer.State;

    // src/entry.server.ts renders the page in the Worker; the app adopts its DOM nodes and state.
    return HtmlHydrate.hydrate(App, Router.props(AppRoute), document.body, state).pipe(
        Layer.provide([
            // The app restores its own scroll position once a page's data has loaded.
            BrowserRouter.layer({ routes: AppRoute, scroll: false, announce: false, focus: false }),
            FetchHttpClient.layer,
        ]),
    );
};

// A path the Router can't start on got the server's 404 page; it stays static, with plain links.
if (resolveAppUrl(location.pathname).routable) BrowserRuntime.runMain(Layer.launch(hydrate()));
