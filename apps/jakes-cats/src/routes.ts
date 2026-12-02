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

/**
 * The route of a URL path, read the same way by the Worker and the browser. Cats pages read no
 * search, so the search plays no part, as before the port. A path no route parses, such as one
 * with a malformed escape, gets the 404.
 */
export const resolveAppUrl = (pathname: string): AppRoute =>
    Option.getOrElse(AppRoute.parse(pathname), () =>
        AppRoute.NotFound({ params: { "*": pathname.slice(1) } }),
    );

/**
 * The URL a Router starts on for a path. The Router reads the search too, and resolves
 * a page whose search it can't parse, such as `?q=%`, to the 404, so that search is dropped to
 * keep the page `resolveAppUrl` gave. Any other search stays as written.
 */
export const routerUrl = (pathname: string, search: string) => {
    const page = AppRoute.resolve(pathname);
    const withSearch = AppRoute.resolve(pathname + search);

    const searchBreaksPage =
        Option.isSome(page) &&
        !page.value.notFound &&
        Option.isSome(withSearch) &&
        withSearch.value.notFound;

    return searchBreaksPage ? pathname : pathname + search;
};
