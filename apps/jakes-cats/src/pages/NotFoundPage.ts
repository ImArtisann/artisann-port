import { NotFound } from "#components/NotFound";
import { SiteHead } from "#components/SiteHead";
import { Html } from "effect/ui/html";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const isPhotoPath = Schema.is(Schema.String.check(Schema.isStartingWith("/photos/")));

export const NotFoundPageProps = Schema.Struct({ path: Schema.String });

export type NotFoundPageProps = typeof NotFoundPageProps.Type;

/** Any path no other route takes, including a photo id outside the snowflake pattern. */
export const NotFoundPage = Html.component({
    name: "NotFoundPage",
    props: NotFoundPageProps,
    model: Schema.Struct({}),
    message: Schema.Never,
}).make({
    init: () => ({}),
    update: {},
    head: ({ props }) =>
        SiteHead(isPhotoPath(props.path) ? "A cat · Jake's Cats" : "Jake's Cats", Option.none()),
    view: (h) => NotFound(h),
});
