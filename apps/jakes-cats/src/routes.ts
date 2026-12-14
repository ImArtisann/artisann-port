import { PhotoId } from "#domain/Contracts";
import { Route } from "effect/ui";
import * as Option from "effect/Option";

/** The site's pages. A photo id outside the snowflake pattern falls through to `NotFound`. */
export const AppRoute = Route.union({
    Home: Route.make("/"),
    Top: Route.make("/top"),
    Photo: Route.make("/photos/:id", { params: { id: PhotoId } }),
    NotFound: Route.make("/*"),
});

export type AppRoute = typeof AppRoute.Type;

/** The Worker selects the page by path. None of the Cats routes declares search fields. */
export const resolveAppUrl = (pathname: string): AppRoute =>
    Option.match(AppRoute.parse(pathname), {
        onNone: () => AppRoute.NotFound({ params: { "*": pathname.slice(1) } }),
        onSome: (route) => route,
    });
