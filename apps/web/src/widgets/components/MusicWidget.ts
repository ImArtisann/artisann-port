import { Card } from "#components/Card";
import { CARD_CONTENT } from "#components/Classes";
import { Icon } from "#components/Icon";
import { PresenceState } from "../../lib/presence-client.ts";
import { LivePresence, presenceOf } from "#queries/LivePresence";
import type {
    PresencePlayback,
    PresenceSnapshot,
    PresenceSong,
} from "@artisann-port/presence/schema";
import { Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { ArrowUpRight01Icon, MusicNote02Icon } from "@hugeicons-pro/core-solid-rounded";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** Built once: segmenters are expensive and views run on every render. */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const MAX_TITLE_GRAPHEMES = 40;

export const MusicWidgetModel = Schema.Struct({ failedArtwork: Schema.Array(Schema.String) });

export type MusicWidgetModel = typeof MusicWidgetModel.Type;

export const MusicWidgetMessage = UiSchema.TaggedEnum({ FailedArtwork: { src: Schema.String } });

export type MusicWidgetMessage = typeof MusicWidgetMessage.Type;

const truncated = (title: string) => {
    const segments = [...GRAPHEMES.segment(title)];

    if (segments.length <= MAX_TITLE_GRAPHEMES) return title;

    const kept = segments
        .slice(0, MAX_TITLE_GRAPHEMES)
        .map((part) => part.segment)
        .join("")
        .trimEnd();

    return `${kept}…`;
};

/** How a known song shows: live, paused, or retained after it stopped, went stale or failed. */
type SongStatus = "playing" | "paused" | "retained";

const SONG_HEADINGS: Record<SongStatus, string> = {
    playing: "Listening",
    paused: "Paused",
    retained: "Last played",
};

/** How a current snapshot shows its song, by its playback. */
const LIVE_SONG_STATUS: Record<PresencePlayback, SongStatus> = {
    playing: "playing",
    paused: "paused",
    "last-played": "retained",
    none: "playing",
};

/** The artwork's tone: a retained song's artwork fades back. */
const ARTWORK_TONES: Record<SongStatus | "idle", string | false> = {
    playing: false,
    paused: false,
    retained: "opacity-70",
    idle: false,
};

interface NowPlaying {
    readonly song: Option.Option<PresenceSong>;
    /** `idle` while no song is known. */
    readonly status: SongStatus | "idle";
    readonly heading: string;
    readonly title: string;
}

/** What the widget shows for `snapshot`'s song as `status`, or `idleTitle` while it has none. */
const songOf = (
    snapshot: Option.Option<PresenceSnapshot>,
    status: SongStatus,
    idleTitle: string,
): NowPlaying =>
    Option.match(
        Option.flatMapNullishOr(snapshot, ({ song }) => song),
        {
            onNone: () => ({
                song: Option.none(),
                status: "idle",
                heading: "Listening",
                title: idleTitle,
            }),
            onSome: (song) => ({
                song: Option.some(song),
                status,
                heading: SONG_HEADINGS[status],
                title: truncated(song.title),
            }),
        },
    );

/** Only a live snapshot plays; a stale or failed presence retains its last song. */
const nowPlaying = PresenceState.match({
    Connecting: () => songOf(Option.none(), "retained", "Checking playback"),
    Live: ({ snapshot }) =>
        songOf(Option.some(snapshot), LIVE_SONG_STATUS[snapshot.playback], "Between songs"),
    Stale: ({ snapshot }) => songOf(Option.some(snapshot), "retained", "Between songs"),
    Failed: ({ lastKnown }) => songOf(lastKnown, "retained", "Playback unavailable"),
});

const artworkView = (
    h: Html.H<MusicWidgetMessage>,
    { song, status }: NowPlaying,
    failedArtwork: ReadonlyArray<string>,
) => {
    const tone = ARTWORK_TONES[status];

    const artwork = Option.flatMap(song, (current) =>
        Option.map(
            Option.filter(
                Option.fromNullishOr(current.artworkUrl),
                (src) => !failedArtwork.includes(src),
            ),
            (src) => ({ current, src }),
        ),
    );

    return Option.match(artwork, {
        onNone: () =>
            h.div
                .class(
                    "flex size-18 flex-none items-center justify-center rounded-xl border border-dashed border-border text-muted-foreground",
                    tone,
                )
                .children(Icon(h, MusicNote02Icon, 28)),
        onSome: ({ current, src }) =>
            h.img
                .attrs({
                    src,
                    alt: `Album art for ${current.title} by ${current.artist}`,
                    width: "72",
                    height: "72",
                    loading: "lazy",
                    decoding: "async",
                    draggable: "false",
                })
                .on("error", MusicWidgetMessage.FailedArtwork({ src }))
                .class("size-18 flex-none rounded-xl bg-muted object-cover", tone),
    });
};

const songDetails = (h: Html.H<MusicWidgetMessage>, { song, heading, title }: NowPlaying) => {
    const current = Option.getOrUndefined(song);

    return h.div.class("flex w-full min-w-0 flex-1 flex-col gap-0").children(
        h.h2.id("music-heading").class("text-caption text-muted-foreground").children(heading),
        h.div.class("flex flex-col gap-0.5").children(
            h.p
                .class("text-[1.125rem]/[1.4625rem] font-semibold break-words")
                .attr("title", current?.title ?? title)
                .children(title),
            current !== undefined &&
                h.p
                    .class("text-caption break-words text-muted-foreground")
                    .children(current.artist),
        ),
        h.a
            .attrs({
                href: current?.url ?? "https://music.youtube.com/",
                "aria-label":
                    current === undefined
                        ? "Open YouTube Music"
                        : `Open ${current.title} in YouTube Music`,
            })
            .class("flex h-11 items-center gap-2 text-caption font-medium text-primary")
            .children("YouTube Music", Icon(h, ArrowUpRight01Icon, 16)),
    );
};

export const MusicWidgetNoDeps = Html.component({
    name: "MusicWidget",
    model: MusicWidgetModel,
    message: MusicWidgetMessage,
    queries: { presence: { query: LivePresence, args: () => ({}) } },
}).make({
    init: () => ({ failedArtwork: [] }),
    update: {
        FailedArtwork: ($, { src }) =>
            $.model.failedArtwork.includes(src)
                ? $.model
                : $.evolve({ failedArtwork: (failed) => [...failed, src] }),
    },
    view: (h, model) => {
        const playing = nowPlaying(presenceOf(h.queries.presence));

        return Card(
            h,
            "@container/music min-h-[135px] justify-center py-3 [--card-spacing:--spacing(5)]",
        )
            .attrs({ role: "region", "aria-labelledby": "music-heading" })
            .children(
                h.div
                    .class(
                        `${CARD_CONTENT} flex flex-col items-start gap-3 @xs/music:flex-row @xs/music:items-center @xs/music:gap-4`,
                    )
                    .children(
                        artworkView(h, playing, model.failedArtwork),
                        songDetails(h, playing),
                    ),
            );
    },
});

/** The song playing now, or the last one played, from the live presence. */
export const MusicWidget = MusicWidgetNoDeps.pipe(Component.provide(LivePresence.layer));
