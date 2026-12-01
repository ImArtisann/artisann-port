declare module "virtual:cats/client-assets" {
    const assets: import("./ssr.ts").ClientAssets;
    export default assets;
}
