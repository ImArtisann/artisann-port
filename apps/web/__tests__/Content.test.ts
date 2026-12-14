import { DEFAULT_SITE_CONTENT, type SiteContent } from "@artisann-port/portfolio-domain/content";
import { describe, expect, it } from "vite-plus/test";
import * as Option from "effect/Option";
import {
    keepNewestContent,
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

describe("keepNewestContent", () => {
    /** What each read of a polled source yields, in order. */
    const yielded = (reads: ReadonlyArray<SiteContent>) =>
        reads.reduce<{ newest: Option.Option<SiteContent>; out: ReadonlyArray<number> }>(
            ({ newest, out }, read) => {
                const [value, next] = keepNewestContent(newest, read);

                return { newest: next, out: [...out, value.records.bench] };
            },
            { newest: Option.none(), out: [] },
        ).out;

    it("yields the newest content again when a later read is older", () => {
        expect(
            yielded([
                content("2026-11-12T00:00:00.000Z", 100),
                content("2026-11-12T02:00:00.000Z", 102),
                content("2026-11-12T01:00:00.000Z", 101),
            ]),
        ).toEqual([100, 102, 102]);
    });

    it("takes an equal or newer read, and any read after content without a timestamp", () => {
        expect(
            yielded([
                content(null, 1),
                content("2026-11-12T00:00:00.000Z", 2),
                content("2026-11-12T00:00:00.000Z", 3),
                content("2026-11-13T00:00:00.000Z", 4),
            ]),
        ).toEqual([1, 2, 3, 4]);
    });
});
