import { Route } from "@effect/ui";
import * as Option from "effect/Option";
import { PhotoId } from "./contracts.ts";

/** The site's pages. A photo id outside the snowflake pattern falls through to `NotFound`. */
export const CatsRoute = Route.union({
    Home: Route.make("/"),
    Top: Route.make("/top"),
    Photo: Route.make("/photos/:id", { params: { id: PhotoId } }),
    NotFound: Route.make("/*"),
});
export type CatsRoute = typeof CatsRoute.Type;

/**
 * The route of a URL path, read the same way by the Worker and the browser. Cats pages read no
 * search, so the search plays no part, as before the port. A path no route parses, such as one
 * with a malformed escape, gets the 404, but the Router can't start there, so `routable` is
 * false and the browser leaves the server's 404 page unhydrated.
 */
export const resolveCatsUrl = (
    pathname: string,
): { readonly route: CatsRoute; readonly routable: boolean } =>
    Option.match(CatsRoute.resolve(pathname), {
        onNone: () => ({
            route: CatsRoute.NotFound({ params: { "*": pathname.slice(1) } }),
            routable: false,
        }),
        onSome: ({ route }) => ({ route, routable: true }),
    });

/**
 * The URL a Router starts on for a routable path. The Router reads the search too, and resolves
 * a page whose search it can't parse, such as `?q=%`, to the 404, so that search is dropped to
 * keep the page `resolveCatsUrl` gave. Any other search stays as written.
 */
export const routerUrl = (pathname: string, search: string) => {
    const page = CatsRoute.resolve(pathname);
    const withSearch = CatsRoute.resolve(pathname + search);
    const searchBreaksPage =
        Option.isSome(page) &&
        !page.value.notFound &&
        Option.isSome(withSearch) &&
        withSearch.value.notFound;
    return searchBreaksPage ? pathname : pathname + search;
};
