import { photoPagePath, SITE_OG_IMAGE_URL, SITE_URL, type DeckPhoto } from "#domain/Contracts";
import { Head } from "@effect/ui";
import { HtmlHead } from "@effect/ui/html";
import * as Option from "effect/Option";

const SITE_PREVIEW = {
    image: SITE_OG_IMAGE_URL,
    alt: "Pixel-art cats — Jake's Cats, created by artisann",
    url: SITE_URL,
};

/**
 * A page's title and social tags: the photo's own image and page when a page shows one, and the
 * site's otherwise. The static tags crawlers read are in `index.html`.
 */
export const SiteHead = (title: string, photo: Option.Option<DeckPhoto>) => {
    const preview = Option.match(photo, {
        onNone: () => SITE_PREVIEW,
        onSome: ({ key, url }) => ({
            image: url,
            alt: "A cat",
            url: Option.match(photoPagePath(key), {
                onNone: () => SITE_URL,
                onSome: (page) => `${SITE_URL}${page}`,
            }),
        }),
    });

    return [
        Head.title(title),
        HtmlHead.meta({ property: "og:url", content: preview.url }),
        HtmlHead.meta({ property: "og:image", content: preview.image }),
        HtmlHead.meta({ property: "og:image:alt", content: preview.alt }),
        HtmlHead.meta({ name: "twitter:image", content: preview.image }),
        HtmlHead.meta({ name: "twitter:image:alt", content: preview.alt }),
    ];
};
