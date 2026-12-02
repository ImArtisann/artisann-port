import { CatsApiFailure } from "#domain/ApiFailure";
import { DeckPayload } from "#domain/Contracts";
import { Query } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { callCatsApi, contractBody, refusal } from "../photos/services/CatsApi.ts";

/**
 * A freshly shuffled deck for one visit of the deck page. Each navigation is a new `visit`, so it
 * shows a new deck, while the server's deck reaches the browser as the same entry.
 */
export class GetDeck extends Query.Service<GetDeck>()("cats/GetDeck", {
    args: { visit: Schema.Finite },
    success: DeckPayload,
    error: CatsApiFailure,
    staleTime: "Infinity",
    idleTimeToLive: 0,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const http = yield* HttpClient.HttpClient;

            return () =>
                callCatsApi(
                    http,
                    HttpClientRequest.get("/deck"),
                    HttpClientResponse.matchStatus({
                        "2xx": contractBody(DeckPayload),
                        orElse: refusal,
                    }),
                );
        }),
    );
}
