import { HtmlHydrate, HtmlServer } from "@effect/ui/html";
import { Effect } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
    ShowAndStoreTheme,
    PortfolioPage,
    PortfolioPageMessage,
    ReadTheme,
    type Theme,
} from "../src/PortfolioPage.ts";
import { props } from "./portfolio-fixtures.ts";

/** The render `src/entry.server.ts` runs: nothing is waited for. */
const render = () =>
    Effect.runPromise(
        HtmlServer.renderToHtml(PortfolioPage, props, {
            budget: 0,
            static: true,
            includeProps: true,
        }).pipe(Effect.provide(FetchHttpClient.layer)),
    );

afterEach(() => vi.unstubAllGlobals());

describe("PortfolioPage on the server", () => {
    it("renders every published section and safe note text without acquiring browser resources", async () => {
        let networkAcquisitions = 0;

        vi.stubGlobal("fetch", () => {
            networkAcquisitions += 1;
            throw new Error("SSR must not fetch");
        });
        vi.stubGlobal(
            "WebSocket",
            class {
                constructor() {
                    networkAcquisitions += 1;
                    throw new Error("SSR must not open sockets");
                }
            },
        );
        const rendered = await render();

        expect(rendered.failures).toEqual([]);

        for (const value of [
            "331",
            "487",
            "529",
            "Published app",
            "Published source",
            "A published personal fact",
            "Published social",
            "Published company",
            "Published role",
            "Published editor",
            "Published keyboard",
            "Published language",
        ])
            expect(rendered.html).toContain(value);

        for (const section of [
            "site-navigation",
            "page-grid",
            "sidebar",
            "domains",
            "deployed-apps",
            "listening-notes",
            "socials",
            "open-source",
            "cat-gallery",
            "git-history",
            "personal-photos",
            "uses",
            "experience-socials",
            "work-experience",
            "status-weather",
            "visitor-notes",
            "bottom-contact",
            "footer",
        ])
            expect(rendered.html).toContain(`data-portfolio-section="${section}"`);

        for (const node of [
            "SGDDb",
            "OYWzR",
            "rN8gr",
            "uUTF6",
            "HBGRh",
            "FIClU",
            "i5zhN",
            "B2q4fP",
            "LWPRy",
            "Y5A1J",
            "I7lMtH",
            "lTwEH",
            "S3g7P",
            "nYszh",
            "P9RRLh",
            "s6ZG2G",
            "usrua",
            "tXZgT",
            "oaer3",
            "d6Lg3",
            "Ea0Rh",
        ])
            expect(rendered.html).toContain(`data-design-node="${node}"`);
        expect(rendered.html).toContain("&lt;script&gt;alert('not markup')&lt;/script&gt;");
        expect(rendered.html).not.toContain("<script>alert('not markup')</script>");

        // Live data shows its loading state; the browser fetches it after hydration.
        for (const loading of [
            "Checking playback",
            "Connecting",
            "Waiting for weather",
            "Awaiting GitHub data",
            "A few moments from my life",
            "Cat photos go here",
        ])
            expect(rendered.html).toContain(loading);
        expect(rendered.state["~query"]).toEqual({});
        expect(networkAcquisitions).toBe(0);
        // index.html owns the title.
        expect(rendered.head).not.toContain("<title");
        expect(rendered.htmlAttributes).toContain('lang="en"');
    });

    it("ships the props the browser hydrates with", async () => {
        const rendered = await render();

        expect(
            await Effect.runPromise(HtmlHydrate.decodeProps(PortfolioPage, rendered.state)),
        ).toEqual(props);
    });
});

describe("the theme Commands", () => {
    it("apply a theme to the document and store it, and still apply it when storage is blocked", async () => {
        const classes = new Set(["dark"]);
        const meta = new Map<string, string>([["content", "#111214"]]);
        const stored = new Map<string, string>();

        vi.stubGlobal("document", {
            documentElement: {
                classList: {
                    contains: (name: string) => classes.has(name),
                    toggle: (name: string, on: boolean) =>
                        on ? classes.add(name) : classes.delete(name),
                },
            },
            querySelector: (selector: string) =>
                selector === 'meta[name="theme-color"]'
                    ? { setAttribute: (name: string, value: string) => meta.set(name, value) }
                    : null,
        });
        vi.stubGlobal("localStorage", {
            setItem: (key: string, value: string) => stored.set(key, value),
        });

        const apply = (theme: Theme) =>
            Effect.runPromise(
                ShowAndStoreTheme.make({ theme }).effect ?? Effect.die("an Effect Command"),
            );

        const read = () =>
            Effect.runPromise(ReadTheme.make({}).effect ?? Effect.die("an Effect Command"));

        expect(await read()).toEqual(PortfolioPageMessage.CompletedReadTheme({ theme: "dark" }));
        expect(await apply("light")).toEqual(
            PortfolioPageMessage.CompletedApplyTheme({ theme: "light" }),
        );
        expect([...classes]).toEqual([]);
        expect(meta.get("content")).toBe("#F5F6F7");
        expect(stored.get("theme")).toBe("light");
        expect(await read()).toEqual(PortfolioPageMessage.CompletedReadTheme({ theme: "light" }));

        vi.stubGlobal("localStorage", {
            setItem: () => {
                throw new Error("storage is blocked");
            },
        });
        expect(await apply("dark")).toEqual(
            PortfolioPageMessage.CompletedApplyTheme({ theme: "dark" }),
        );
        expect([...classes]).toEqual(["dark"]);
        expect(meta.get("content")).toBe("#111214");
    });
});
