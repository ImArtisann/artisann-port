import type {
    HTMLRewriter as NativeRewriter,
    Response as NativeResponse,
} from "@cloudflare/workers-types";

declare const HTMLRewriter: typeof NativeRewriter;

declare const Response: typeof NativeResponse;

/**
 * The first non-empty, trimmed `content` of each `<meta property>` in `html`, keyed by the
 * lowercased property. Attribute values keep their raw HTML entities.
 */
export const readMetaProperties = async (html: Uint8Array<ArrayBuffer>) => {
    const properties = new Map<string, string>();

    await new HTMLRewriter()
        .on("meta", {
            element: (tag) => {
                const property = tag.getAttribute("property")?.toLowerCase();
                const content = tag.getAttribute("content")?.trim();

                if (property !== undefined && content && !properties.has(property))
                    properties.set(property, content);
            },
        })
        .transform(new Response(html))
        .arrayBuffer();

    return properties;
};
