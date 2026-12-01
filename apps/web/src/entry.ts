import type { Renderer } from "@effect/ui";
import { HtmlHydrate } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { Portfolio } from "./app/portfolio.ts";
import "./styles.css";

// SAFETY: the Worker writes this script from `HtmlServer.serializeState`.
const state = JSON.parse(document.getElementById("state")?.textContent ?? "{}") as Renderer.State;

Layer.launch(
    HtmlHydrate.hydrate(
        Portfolio,
        HtmlHydrate.decodeProps(Portfolio, state),
        document.body,
        state,
    ).pipe(Layer.provide(FetchHttpClient.layer)),
).pipe(Effect.runFork);
