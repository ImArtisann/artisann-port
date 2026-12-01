import { photoPagePath, SITE_OG_IMAGE_URL, SITE_URL, type DeckPhoto } from "#domain/Contracts";
import { Head } from "@effect/ui";
import { HtmlHead } from "@effect/ui/html";
import * as Option from "effect/Option";

/**
 * A page's title and social tags: the photo's own image and page when a page shows one, and the
 * site's otherwise. The static tags crawlers read are in `index.html`.
 */
export const SiteHead = (title: string, photo: Option.Option<DeckPhoto>) => {
    const image = Option.match(photo, {
        onNone: () => SITE_OG_IMAGE_URL,
        onSome: ({ url }) => url,
    });

    const alt = Option.isNone(photo)
        ? "Pixel-art cats — Jake's Cats, created by artisann"
        : "A cat";

    const path = Option.flatMap(photo, ({ key }) => photoPagePath(key));

    return [
        Head.title(title),
        HtmlHead.meta({
            property: "og:url",
            content: Option.match(path, {
                onNone: () => SITE_URL,
                onSome: (page) => `${SITE_URL}${page}`,
            }),
        }),
        HtmlHead.meta({ property: "og:image", content: image }),
        HtmlHead.meta({ property: "og:image:alt", content: alt }),
        HtmlHead.meta({ name: "twitter:image", content: image }),
        HtmlHead.meta({ name: "twitter:image:alt", content: alt }),
    ];
};
