import { handler } from "virtual:@effect/ui/server";
import * as Option from "effect/Option";
import { classifyDocumentRequest } from "./document-request.ts";

/** `HtmlServerVite` prerenders `/` through these, so the Worker bundle keeps them. */
export { dispose, handler, prerender, prerenderContext } from "virtual:@effect/ui/server";

export interface PortfolioEnvironment {
    readonly PORTFOLIO: { fetch(request: Request): Promise<Response> };
}

const isPortfolioRequest = (url: URL): boolean =>
    url.pathname === "/api" ||
    url.pathname.startsWith("/api/") ||
    url.pathname === "/presence" ||
    /^\/projects\/[^/]+\/og-image$/u.test(url.pathname);

/** `response` with the request's `Vary`, and without its body for a HEAD. */
const answer = (response: Response, vary: Option.Option<string>, head: boolean) => {
    const headers = new Headers(response.headers);

    if (Option.isSome(vary)) headers.set("vary", vary.value);

    return new Response(head ? null : response.body, { status: response.status, headers });
};

/**
 * The Worker's request path, behind the static assets: the backend's paths go to `PORTFOLIO`,
 * `/` renders the page through `src/entry.server.ts`, and every other path gets a 404.
 */
const fetch = async (request: Request, env: PortfolioEnvironment): Promise<Response> => {
    const url = new URL(request.url);

    if (isPortfolioRequest(url)) return env.PORTFOLIO.fetch(request);

    if (request.method !== "GET" && request.method !== "HEAD")
        return url.pathname === "/"
            ? new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } })
            : new Response("Not found", { status: 404 });
    const head = request.method === "HEAD";
    const document = classifyDocumentRequest(request, url);

    if (!document.page) return answer(new Response(null, { status: 404 }), document.vary, head);

    const response =
        url.pathname === "/"
            ? await handler(new Request(request, { method: "GET" }))
            : new Response("Not found", { status: 404 });

    return answer(response, document.vary, head);
};

export default { fetch };
