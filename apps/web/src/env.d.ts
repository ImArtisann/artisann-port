interface ImportMetaEnv {
    readonly PUBLIC_PORTFOLIO_API_URL?: string;
    readonly PUBLIC_ASSETS_HOST?: string;
    readonly PUBLIC_ASSETS_TRANSFORM?: string;
    readonly PUBLIC_TURNSTILE_SITE_KEY?: string;
    readonly PUBLIC_NOTES_COMPOSER?: string;
}

interface ImportMeta {
    readonly env: ImportMetaEnv;
}

/** The server entry `HtmlServerVite` builds from `src/entry.server.ts`. */
declare module "virtual:@effect/ui/server" {
    import type { Context } from "effect/Context";

    export const handler: (request: Request, context?: Context<never>) => Promise<Response>;
    export const dispose: () => Promise<void>;
    export const prerender: () => Promise<ReadonlyArray<string>>;
    export const prerenderContext: Context<never>;
}
