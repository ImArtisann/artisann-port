import assets from "virtual:portfolio/client-assets";
import { handlePortfolioRequest, type PortfolioEnvironment } from "./ssr.ts";

export default {
    fetch: (request: Request, env: PortfolioEnvironment): Promise<Response> =>
        handlePortfolioRequest(request, env, assets),
};
