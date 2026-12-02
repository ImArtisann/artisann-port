/**
 * Which GET or HEAD requests that no static asset answered are page requests. Browsers fetch
 * scripts, styles and images with `Accept: *\/*`, so a stale hashed asset or a fetch that wants
 * JSON gets a bare 404 instead of a page. The rules of Cats' `document-request.ts`.
 */
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const AssetExtension = Schema.Literals([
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
const SubresourceDestination = Schema.Literals([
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

/** How closely each media range names HTML; a range missing here doesn't cover it. */
const HTML_SPECIFICITY: ReadonlyMap<string, number> = new Map([
    ["text/html", 3],
    ["text/*", 2],
    ["*/*", 1],
]);

/** The `Vary` of an answer that depended on the request's headers. */
export const DocumentVary = Schema.Literals(["Sec-Fetch-Dest", "Accept, Sec-Fetch-Dest"]);

export type DocumentVary = typeof DocumentVary.Type;

const ReadMethod = Schema.Literals(["GET", "HEAD"]);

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
const acceptsHtml = (header: Option.Option<string>) => {
    if (Option.isNone(header) || header.value.trim() === "") return true;
    const accept = header.value;
    let specificity = 0;
    let quality = 0;

    for (const range of splitOutsideQuotes(accept, ",")) {
        const [mediaType = "", ...parameters] = splitOutsideQuotes(range, ";");
        const found = HTML_SPECIFICITY.get(mediaType.trim().toLowerCase()) ?? 0;

        if (found > specificity) {
            specificity = found;
            quality = qualityOf(parameters);
        }
    }

    return specificity > 0 && quality > 0;
};

const decodePath = (pathname: string) => {
    try {
        return decodeURIComponent(pathname);
    } catch {
        // An undecodable path names no file.
        return undefined;
    }
};

/** Whether a static file server would answer the path with `index.html`. */
const resolvesToIndex = (pathname: string) => {
    const decoded = decodePath(pathname);

    if (decoded === undefined || decoded.includes("\0")) return false;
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
    const path = decodePath(pathname) ?? pathname;
    const last = path.slice(path.lastIndexOf("/") + 1);
    const dot = last.lastIndexOf(".");

    return dot > 0 && Schema.is(AssetExtension)(last.slice(dot + 1).toLowerCase());
};

/**
 * How the server answers a request no static asset answered: it renders the home page, refuses a
 * method the home page doesn't take, answers a page request with a 404 page, or answers anything
 * else with a bare 404.
 */
export const DocumentAnswer = Schema.TaggedUnion({
    Home: {},
    MethodNotAllowed: {},
    MissingPage: { vary: Schema.Option(DocumentVary) },
    MissingResource: { vary: Schema.Option(DocumentVary) },
});

export type DocumentAnswer = typeof DocumentAnswer.Type;

const { Home, MethodNotAllowed, MissingPage, MissingResource } = DocumentAnswer.cases;

/**
 * The home page takes GET and HEAD, and renders whatever the request asks for, as a static host
 * serves `index.html`. Other paths only negotiate a page or a bare 404 on `Accept` and
 * `Sec-Fetch-Dest`; their other methods get a 404 page.
 */
export const classifyDocumentRequest = (
    request: HttpServerRequest.HttpServerRequest,
): DocumentAnswer => {
    const { pathname } = new URL(request.originalUrl, "http://localhost");
    const reads = Schema.is(ReadMethod)(request.method);

    if (pathname === "/") return reads ? Home.make({}) : MethodNotAllowed.make({});

    if (!reads || resolvesToIndex(pathname)) return MissingPage.make({ vary: Option.none() });

    if (isAssetPath(pathname)) return MissingResource.make({ vary: Option.none() });

    if (
        Option.fromNullishOr(request.headers["sec-fetch-dest"]).pipe(
            Option.map((value) => value.trim().toLowerCase()),
            Option.exists(Schema.is(SubresourceDestination)),
        )
    )
        return MissingResource.make({ vary: Option.some("Sec-Fetch-Dest") });

    const vary = Option.some<DocumentVary>("Accept, Sec-Fetch-Dest");

    return acceptsHtml(Option.fromNullishOr(request.headers.accept))
        ? MissingPage.make({ vary })
        : MissingResource.make({ vary });
};
