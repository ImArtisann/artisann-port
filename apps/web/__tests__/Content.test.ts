import { DEFAULT_SITE_CONTENT, type SiteContent } from "@artisann-port/portfolio-domain/content";
import { describe, expect, it } from "vite-plus/test";
import {
    currentContent,
    keepNewestRevision,
    NO_REVISION,
    type PublishedState,
} from "../src/domain/Content.ts";

const content = (updatedAt: SiteContent["updatedAt"], bench: number): SiteContent => ({
    ...DEFAULT_SITE_CONTENT,
    updatedAt,
    records: { ...DEFAULT_SITE_CONTENT.records, bench },
});

const published = (revision: number, updatedAt: string, bench: number): PublishedState => ({
    content: content(updatedAt, bench),
    revision,
});

/** The states the watch passes on, in order. */
const delivered = (states: ReadonlyArray<PublishedState>) =>
    states.reduce<{ newest: number; passed: ReadonlyArray<PublishedState> }>(
        ({ newest, passed }, state) => {
            const [next, out] = keepNewestRevision(newest, state);

            return { newest: next, passed: [...passed, ...out] };
        },
        { newest: NO_REVISION, passed: [] },
    ).passed;

describe("currentContent", () => {
    const initial = content("2026-11-10T00:00:00.000Z", 315);

    it("shows the rendered content until a reading arrives", () => {
        expect(currentContent(initial, [])).toBe(initial);
    });

    it("keeps newer HTTP content when the watch delivers an older snapshot", () => {
        const newer = content("2026-11-12T04:00:00.000Z", 335);
        const older = content("2026-11-11T00:00:00.000Z", 325);

        expect(
            currentContent(initial, [
                { content: newer, receivedAt: 1 },
                { content: older, receivedAt: 2 },
            ]),
        ).toBe(newer);
    });

    it("takes the newer reading whichever arrived first", () => {
        const newer = content("2026-11-12T04:00:00.000Z", 335);
        const older = content("2026-11-11T00:00:00.000Z", 325);

        expect(
            currentContent(initial, [
                { content: older, receivedAt: 1 },
                { content: newer, receivedAt: 2 },
            ]),
        ).toBe(newer);
    });

    it("applies the later of two readings with the same timestamp", () => {
        const first = content("2026-11-12T00:00:00.000Z", 320);
        const second = content("2026-11-12T00:00:00.000Z", 345);

        expect(
            currentContent(initial, [
                { content: second, receivedAt: 2 },
                { content: first, receivedAt: 1 },
            ]),
        ).toBe(second);
    });

    it("never lets content without a timestamp replace content with one", () => {
        const untimed = content(null, 340);

        expect(currentContent(initial, [{ content: untimed, receivedAt: 1 }])).toBe(initial);
        expect(currentContent(content(null, 300), [{ content: untimed, receivedAt: 1 }])).toBe(
            untimed,
        );
    });
});

describe("keepNewestRevision", () => {
    it("drops a revision older than one the watch already delivered", () => {
        const second = published(2, "2026-11-12T00:00:00.000Z", 320);
        const first = published(1, "2026-11-13T00:00:00.000Z", 330);
        const third = published(3, "2026-11-14T00:00:00.000Z", 340);

        expect(delivered([second, first, third])).toEqual([second, third]);
    });

    it("passes a repeated revision, as a reconnect delivers the current state again", () => {
        const state = published(2, "2026-11-12T00:00:00.000Z", 320);

        expect(delivered([state, state])).toEqual([state, state]);
    });
});
