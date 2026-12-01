import * as Context from "effect/Context";
import * as HttpRouter from "effect/http/HttpRouter";
import Pages, { CatsBinding } from "./entry.server.ts";

export interface CatsWorkerEnv {
    readonly CATS: CatsBinding["Service"];
}

const pages = HttpRouter.toWebHandler(Pages, { disableLogger: true });

/**
 * The Cloudflare Worker around the page router: `/api/*` goes to the backend untouched, and every
 * other request that no static asset answered renders a page with the `CATS` binding.
 */
export default {
    fetch: (request: Request, env: CatsWorkerEnv): Promise<Response> => {
        const { pathname } = new URL(request.url);

        return pathname === "/api" || pathname.startsWith("/api/")
            ? env.CATS.fetch(request)
            : pages.handler(request, Context.make(CatsBinding, env.CATS));
    },
};
