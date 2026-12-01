import assets from "virtual:portfolio/client-assets";
import { handlePortfolioRequest, type DocumentSettings, type PortfolioEnvironment } from "./ssr.ts";

/** Vite replaces these at build time, so neither comes from the request. */
const settings: DocumentSettings = {
    traksSiteKey: (import.meta.env.TRAKS_SITE_KEY ?? "").trim(),
    assetsHost: import.meta.env.PUBLIC_ASSETS_HOST ?? "",
};

export default {
    fetch: (request: Request, env: PortfolioEnvironment): Promise<Response> =>
        handlePortfolioRequest(request, env, assets, settings),
};
