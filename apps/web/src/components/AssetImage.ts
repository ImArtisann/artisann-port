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

/** An image from the assets bucket, resized by Cloudflare when `PUBLIC_ASSETS_TRANSFORM` is on. */
export const AssetImage = <M>(
    h: Html.H<M>,
    { asset, alt, width, className, loading }: AssetImageOptions,
) => {
    const dimensions = assetDimensions(asset);
    const host = assetHost(import.meta.env.PUBLIC_ASSETS_HOST ?? "") || DEFAULT_ASSETS_HOST;
    const transform = import.meta.env.PUBLIC_ASSETS_TRANSFORM === "true";

    const transformed = (size: number) =>
        `https://${host}/cdn-cgi/image/width=${size},format=auto,fit=scale-down,metadata=none,quality=82${assetSrc(asset)}`;

    return h.img.attrs({
        src: transform ? transformed(width) : assetUrl(asset, `https://${host}`),
        alt,
        width: String(width),
        height: String(Math.round((width * dimensions.height) / dimensions.width)),
        loading,
        decoding: "async",
        class: className,
        srcset: transform
            ? assetBreakpoints(asset)
                  .map((size) => `${transformed(size)} ${size}w`)
                  .join(", ")
            : undefined,
        sizes: transform ? `${width}px` : undefined,
    });
};
