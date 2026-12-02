/**
 * Which GET or HEAD requests that no static asset answered are page requests. Browsers fetch
 * scripts, styles and images with `Accept: *\/*`, so without this a stale hashed asset, or a
 * fetch that wants JSON, would load the visitor's page, and possibly set their cookie, and get
 * the 404 or page document back.
 */
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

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

/** The media ranges that cover `text/html`, from the one naming it to the catch-all. */
const HtmlRange = Schema.Literals(["text/html", "text/*", "*/*"]);

const decodeHtmlRange = Schema.decodeUnknownOption(HtmlRange);

/** How closely each range names HTML; the most specific range in `Accept` decides. */
const HTML_SPECIFICITY = {
    "text/html": 3,
    "text/*": 2,
    "*/*": 1,
} satisfies Record<typeof HtmlRange.Type, number>;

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

        const found = Option.match(decodeHtmlRange(mediaType.trim().toLowerCase()), {
            onNone: () => 0,
            onSome: (html) => HTML_SPECIFICITY[html],
        });

        if (found > specificity) {
            specificity = found;
            quality = qualityOf(parameters);
        }
    }

    return specificity > 0 && quality > 0;
};

/** A request path as sent, and percent-decoded; a malformed escape decodes to nothing. */
interface RequestPath {
    readonly sent: string;
    readonly decoded: Option.Option<string>;
}

const requestPath = (pathname: string): RequestPath => {
    try {
        return { sent: pathname, decoded: Option.some(decodeURIComponent(pathname)) };
    } catch {
        // An undecodable path names no file.
        return { sent: pathname, decoded: Option.none() };
    }
};

/** Whether a static file server would answer the path with `index.html`. */
const resolvesToIndex = (path: RequestPath) => {
    const decoded = Option.getOrElse(path.decoded, () => "\0");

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

const isAssetPath = (path: RequestPath) => {
    const name = Option.getOrElse(path.decoded, () => path.sent);
    const last = name.slice(name.lastIndexOf("/") + 1);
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
export const classifyDocumentRequest = (url: URL, headers: NegotiationHeaders): DocumentRequest => {
    const path = requestPath(url.pathname);

    if (resolvesToIndex(path)) return { page: true, vary: Option.none() };

    if (isAssetPath(path)) return { page: false, vary: Option.none() };

    const subresource = Option.exists(headers.destination, (destination) =>
        Object.hasOwn(SUBRESOURCE_DESTINATIONS, destination.trim().toLowerCase()),
    );

    return subresource
        ? { page: false, vary: Option.some("Sec-Fetch-Dest") }
        : { page: acceptsHtml(headers.accept), vary: Option.some(NEGOTIATED_VARY) };
};
