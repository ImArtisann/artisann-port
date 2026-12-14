import type {
    Element,
    HTMLRewriter as NativeRewriter,
    Response as NativeResponse,
} from "@cloudflare/workers-types";

declare const HTMLRewriter: typeof NativeRewriter;

declare const Response: typeof NativeResponse;

export const readMetaElements = (html: Uint8Array<ArrayBuffer>, element: (tag: Element) => void) =>
    new HTMLRewriter().on("meta", { element }).transform(new Response(html)).arrayBuffer();
