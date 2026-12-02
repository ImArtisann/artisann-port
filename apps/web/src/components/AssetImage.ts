import { DEFAULT_ASSETS_HOST } from "@artisann-port/assets/config";
import type { AssetPath } from "@artisann-port/assets/manifest";
import {
    assetBreakpoints,
    assetDimensions,
    assetHost,
    assetSrc,
    assetUrl,
} from "@artisann-port/assets/urls";
import type { Html } from "@effect/ui/html";

export interface AssetImageOptions {
    readonly asset: AssetPath;
    readonly alt: string;
    /** The rendered width in CSS pixels; the height follows the asset's aspect ratio. */
    readonly width: number;
    readonly className: string;
    /** The `loading` attribute: `eager` for an image above the fold. */
    readonly loading: "eager" | "lazy";
}

interface AssetSources {
    readonly src: string;
    /** Set only when Cloudflare resizes the image. */
    readonly responsive?: { readonly srcset: string; readonly sizes: string };
}

const host = assetHost(import.meta.env.PUBLIC_ASSETS_HOST ?? "") || DEFAULT_ASSETS_HOST;

const resized = (asset: AssetPath, size: number) =>
    `https://${host}/cdn-cgi/image/width=${size},format=auto,fit=scale-down,metadata=none,quality=82${assetSrc(asset)}`;

/**
 * Where an image's bytes come from, chosen once per build: Cloudflare resizes them when
 * `PUBLIC_ASSETS_TRANSFORM` is on, and the bucket serves the original otherwise.
 */
const sourcesOf: (asset: AssetPath, width: number) => AssetSources =
    import.meta.env.PUBLIC_ASSETS_TRANSFORM === "true"
        ? (asset, width) => ({
              src: resized(asset, width),
              responsive: {
                  srcset: assetBreakpoints(asset)
                      .map((size) => `${resized(asset, size)} ${size}w`)
                      .join(", "),
                  sizes: `${width}px`,
              },
          })
        : (asset) => ({ src: assetUrl(asset, `https://${host}`) });

/** An image from the assets bucket, sized to `width` and its asset's aspect ratio. */
export const AssetImage = <M>(
    h: Html.H<M>,
    { asset, alt, width, className, loading }: AssetImageOptions,
) => {
    const dimensions = assetDimensions(asset);
    const { src, responsive } = sourcesOf(asset, width);

    return h.img.attrs({
        src,
        alt,
        width: String(width),
        height: String(Math.round((width * dimensions.height) / dimensions.width)),
        loading,
        decoding: "async",
        class: className,
        ...responsive,
    });
};
