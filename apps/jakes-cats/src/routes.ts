import { Route } from "@effect/ui";
import { PhotoId } from "./contracts.ts";

/** The site's pages. A photo id outside the snowflake pattern falls through to `NotFound`. */
export const CatsRoute = Route.union({
    Home: Route.make("/"),
    Top: Route.make("/top"),
    Photo: Route.make("/photos/:id", { params: { id: PhotoId } }),
    NotFound: Route.make("/*"),
});
export type CatsRoute = typeof CatsRoute.Type;
