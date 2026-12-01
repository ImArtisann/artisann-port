import * as Effect from "effect/Effect";
import { makeCatsHttp, type CatsHttpOptions } from "./api.ts";
import { emptyPage, type Page } from "./app-state.ts";
import type { CatsRoute } from "./routes.ts";

export const loadPage = Effect.fn("CatsPage.load")((
    route: CatsRoute,
    now: number,
    options: CatsHttpOptions,
) => {
    const page = emptyPage(route, now);
    const api = makeCatsHttp(options);
    switch (route._tag) {
        case "Home":
            return api.deck().pipe(Effect.map((data): Page => ({ ...page, photos: data.photos })));
        case "Top":
            return api.top().pipe(Effect.map((data): Page => ({ ...page, entries: data.entries })));
        case "Photo":
            return api.photo(route.params.id).pipe(
                Effect.map((detail): Page => ({ ...page, detail })),
                Effect.catchTag("CatsApiFailure", (error) =>
                    error.status === 404
                        ? Effect.succeed<Page>({ ...page, kind: "NotFound" })
                        : Effect.fail(error),
                ),
            );
        case "NotFound":
            return Effect.succeed(page);
    }
});

export const pageFailure = (route: CatsRoute, now: number): Page => ({
    ...emptyPage(route, now),
    phase: "Failed",
});
