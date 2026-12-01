import assets from "virtual:cats/client-assets";
import { handleCatsRequest, type CatsWorkerEnv } from "./ssr.ts";

export default {
    fetch: (request: Request, env: CatsWorkerEnv): Promise<Response> =>
        handleCatsRequest(request, env, assets),
};
