/**
 * Which GET or HEAD requests that no static asset answered are page requests. Browsers fetch
 * scripts, styles and images with `Accept: *\/*`, so without this a stale hashed asset, or a
 * fetch that wants JSON, would load the visitor's page, and possibly set their cookie, and get
 * the 404 or page document back.
 */
import * as Option from "effect/Option";

/** Static membership tables; `Object.hasOwn` keeps keys such as `constructor` out. */
const table = (keys: ReadonlyArray<string>): Readonly<Record<string, true>> =>
    Object.fromEntries(keys.map((key) => [key, true]));

const ASSET_EXTENSIONS = table([
    "avif",
    "bmp",
    "cjs",
    "css",
    "csv",
    "eot",
    "gif",
    "gz",
    "ico",
    "jpeg",
    "jpg",
    "js",
    "json",
    "map",
    "mjs",
    "mp3",
    "mp4",
    "ogg",
    "otf",
    "pdf",
    "png",
    "svg",
    "ttf",
    "txt",
    "wasm",
    "wav",
    "webm",
    "webmanifest",
    "webp",
    "woff",
    "woff2",
    "xml",
    "zip",
]);

/** `Sec-Fetch-Dest` values of subresources, never of a navigation or a scripted fetch. */
const SUBRESOURCE_DESTINATIONS = table([
    "audio",
    "audioworklet",
    "embed",
    "font",
    "image",
    "manifest",
    "object",
    "paintworklet",
    "script",
    "serviceworker",
    "sharedworker",
    "style",
    "track",
    "video",
    "worker",
    "xslt",
]);

/** How closely a media range names HTML; 0 when it doesn't cover it. */
const htmlSpecificity = (mediaType: string) => {
    switch (mediaType) {
        case "text/html":
            return 3;
        case "text/*":
            return 2;
        case "*/*":
            return 1;
        default:
            return 0;
    }
};

const NEGOTIATED_VARY = "Accept, Sec-Fetch-Dest";

/** Splits on `delimiter` outside double-quoted strings, where `\` escapes the next character. */
const splitOutsideQuotes = (value: string, delimiter: string) => {
    const parts: Array<string> = [];
    let current = "";
    let quoted = false;
    let escaped = false;

    for (const character of value) {
        if (escaped) escaped = false;
        else if (quoted && character === "\\") escaped = true;
        else if (character === '"') quoted = !quoted;
        else if (character === delimiter && !quoted) {
            parts.push(current);
            current = "";
            continue;
        }

        current += character;
    }

    parts.push(current);

    return parts;
};

const qualityOf = (parameters: ReadonlyArray<string>) => {
    for (const parameter of parameters) {
        const separator = parameter.indexOf("=");

        if (separator === -1 || parameter.slice(0, separator).trim().toLowerCase() !== "q")
            continue;
        const value = Number(parameter.slice(separator + 1).trim());

        return Number.isNaN(value) ? 1 : value;
    }

    return 1;
};

/** The most specific media range covering `text/html` decides, with its `q`. */
export const acceptsHtml = (header: Option.Option<string>) => {
    const accept = Option.getOrElse(header, () => "");

    if (accept.trim() === "") return true;

    let specificity = 0;
    let quality = 0;

    for (const range of splitOutsideQuotes(accept, ",")) {
        const [mediaType = "", ...parameters] = splitOutsideQuotes(range, ";");
        const found = htmlSpecificity(mediaType.trim().toLowerCase());

        if (found > specificity) {
            specificity = found;
            quality = qualityOf(parameters);
        }
    }

    return specificity > 0 && quality > 0;
};

const decodePath = (pathname: string): Option.Option<string> => {
    try {
        return Option.some(decodeURIComponent(pathname));
    } catch {
        // An undecodable path names no file.
        return Option.none();
    }
};

/** Whether a static file server would answer the path with `index.html`. */
const resolvesToIndex = (pathname: string) => {
    const decoded = Option.getOrElse(decodePath(pathname), () => "\0");

    if (decoded.includes("\0")) return false;
    const segments: Array<string> = [];

    for (const segment of decoded.replaceAll("\\", "/").split("/")) {
        if (segment === "" || segment === ".") continue;

        if (segment === "..") segments.pop();
        else segments.push(segment);
    }

    const normalized = segments.join("/");

    return normalized === "" || normalized.toLowerCase() === "index.html";
};

const isAssetPath = (pathname: string) => {
    const path = Option.getOrElse(decodePath(pathname), () => pathname);
    const last = path.slice(path.lastIndexOf("/") + 1);
    const dot = last.lastIndexOf(".");

    return dot > 0 && Object.hasOwn(ASSET_EXTENSIONS, last.slice(dot + 1).toLowerCase());
};

export interface DocumentRequest {
    readonly page: boolean;
    readonly vary: Option.Option<string>;
}

/** The request headers content negotiation reads. */
export interface NegotiationHeaders {
    readonly accept: Option.Option<string>;
    readonly destination: Option.Option<string>;
}

/**
 * Whether the Worker renders a page for a GET or HEAD, and the `Vary` it answers with. The home
 * page renders whatever the request asks for, as a static host serves `index.html`. Other paths
 * negotiate on `Accept` and `Sec-Fetch-Dest`.
 */
export const classifyDocumentRequest = (
    pathname: string,
    headers: NegotiationHeaders,
): DocumentRequest => {
    if (resolvesToIndex(pathname)) return { page: true, vary: Option.none() };

    if (isAssetPath(pathname)) return { page: false, vary: Option.none() };

    const subresource = Option.exists(headers.destination, (destination) =>
        Object.hasOwn(SUBRESOURCE_DESTINATIONS, destination.trim().toLowerCase()),
    );

    return subresource
        ? { page: false, vary: Option.some("Sec-Fetch-Dest") }
        : { page: acceptsHtml(headers.accept), vary: Option.some(NEGOTIATED_VARY) };
};
