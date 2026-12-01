import { handler } from "virtual:@effect/ui/server";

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

/**
 * The Worker's request path, behind the static assets: the backend's paths go to `PORTFOLIO`, and
 * every other request goes to `src/entry.server.ts`, which renders `/` and refuses the rest.
 */
const fetch = async (request: Request, env: PortfolioEnvironment): Promise<Response> => {
    if (isPortfolioRequest(new URL(request.url))) return env.PORTFOLIO.fetch(request);

    const response = await handler(request);

    return request.method === "HEAD"
        ? new Response(null, { status: response.status, headers: response.headers })
        : response;
};

export default { fetch };
