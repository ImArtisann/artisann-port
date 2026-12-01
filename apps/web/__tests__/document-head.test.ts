import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { styles as noteStyles } from "../src/notes/components/Notes.ts";
import { fillDocumentHead, type DocumentHeadSettings } from "../src/document-head.ts";

const template = readFileSync(new URL("../index.html", import.meta.url), "utf8");

const DEFAULT_SETTINGS: DocumentHeadSettings = { traksSiteKey: "", assetsHost: "", noteStyles };

const fill = (settings: Partial<DocumentHeadSettings> = {}) =>
    fillDocumentHead(template, { ...DEFAULT_SETTINGS, ...settings });

const headOf = (html: string) => html.slice(0, html.indexOf("</head>"));

describe("index.html", () => {
    it("delivers canonical and social metadata, a static Turnstile tag, and the stored theme before paint", () => {
        const head = headOf(fill());

        expect(head).toContain('<link rel="canonical" href="https://www.artisann.dev/" />');
        expect(head).toContain('<meta property="og:url" content="https://www.artisann.dev/" />');
        expect(head).toContain(
            '<meta property="og:title" content="Artisann | Developer &amp; Automation Architect" />',
        );
        expect(head).toContain('<meta name="twitter:card" content="summary_large_image" />');

        for (const image of ['<meta property="og:image"', '<meta name="twitter:image"'])
            expect(head).toMatch(
                new RegExp(
                    `${image} content="https://assets\\.artisann\\.dev/opengraph/site\\.[0-9a-f]{16}\\.png" />`,
                    "u",
                ),
            );
        expect(head).toContain('<meta property="og:image:width" content="1200" />');
        expect(head).toContain('<meta property="og:image:height" content="630" />');
        expect(head).toContain('<meta name="theme-color" content="#111214" />');
        expect(head).toContain('<link rel="icon" href="/favicon.ico" sizes="any" />');
        expect(head).toMatch(
            /<script\s+defer\s+src="https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js\?render=explicit"\s*><\/script>/u,
        );
        expect(head).toContain('localStorage.getItem("theme")');
        expect(head).toContain(`<style>${noteStyles}</style>`);
        expect(head).not.toContain("analytics-collect.artisann.dev/t.js");
        expect(head).not.toContain("window.traks");
        expect(head).not.toContain("<!--traks-->");
        expect(head).not.toContain("__SOCIAL_IMAGE");
    });

    it("leaves the page's markers in place", () => {
        const html = fill();

        expect(html).toContain("<!--app-html-->");
        expect(html.indexOf("<!--app-html-->")).toBeGreaterThan(html.indexOf("<body>"));
    });

    it("serves the social image from a configured assets host", () => {
        const head = headOf(fill({ assetsHost: "example.test" }));

        for (const image of ['<meta property="og:image"', '<meta name="twitter:image"'])
            expect(head).toMatch(
                new RegExp(
                    `${image} content="https://example\\.test/opengraph/site\\.[0-9a-f]{16}\\.png" />`,
                    "u",
                ),
            );
        expect(head).not.toContain("assets.artisann.dev");
    });

    it("adds Traks' queue stub and script only for a site key, escaping it", () => {
        const head = headOf(fill({ traksSiteKey: 'key"<&' }));

        const stub = head.indexOf(
            "<script>window.traks=window.traks||function(){(window.traks.q=window.traks.q||[]).push(arguments)}</script>",
        );

        const script = head.indexOf(
            '<script defer data-site="key&quot;&lt;&amp;" src="https://analytics-collect.artisann.dev/t.js"></script>',
        );

        expect(stub).toBeGreaterThan(-1);
        expect(script).toBeGreaterThan(stub);
    });
});
