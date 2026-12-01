import assets from "virtual:portfolio/client-assets";
import { handlePortfolioRequest, type PortfolioEnvironment } from "./ssr.ts";

/** Vite replaces it at build time, so the key never comes from the request. */
const traksSiteKey = (import.meta.env.TRAKS_SITE_KEY ?? "").trim();

export default {
    fetch: (request: Request, env: PortfolioEnvironment): Promise<Response> =>
        handlePortfolioRequest(request, env, assets, traksSiteKey),
};
