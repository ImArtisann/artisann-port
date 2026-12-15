import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Activity, emptyDesk, type Link, Song, type Timeline } from "../presence.ts";
import styles from "./music.css?inline";
import { sprite } from "./sprites.ts";

// Hosts that serve YouTube Music artwork at any requested size.
const resizableHosts = ["lh3.googleusercontent.com", "yt3.googleusercontent.com", "yt3.ggpht.com"];

const videoHosts = ["i.ytimg.com", "i9.ytimg.com"];

// Requested edge length in pixels for the large cover and the history thumbnails.
const artworkPixels = { cover: 1200, thumb: 240 } as const;

// Scene bounds in layout units: cover and record, plus the record's offset from centre.
const sceneWidth = 413;

const sceneHeight = 300;

const statusCopy: Record<NonNullable<Activity["status"]>, string> = {
    online: "Online",
    dnd: "Do not disturb",
    idle: "Idle",
    offline: "Offline",
};

// While the feed isn't live, the screen reports the connection instead of Jake's status.
const feedCopy: Record<
    Exclude<Link, "live">,
    { readonly status: string; readonly title: string }
> = {
    connecting: { status: "Connecting…", title: "Waiting for Jake's status" },
    disconnected: { status: "Reconnecting…", title: "Can't reach Jake's status" },
    stale: { status: "Status out of date", title: "Jake's status is out of date" },
};

const headingCopy = {
    playing: "Now playing",
    paused: "Paused",
    "last-played": "Last played",
} as const;

const sameHistory = Schema.toEquivalence(Schema.Array(Song));

/** The text the screen shows for an activity. */
export interface ScreenCopy {
    readonly tone: Activity["status"];
    readonly status: string;
    readonly heading: string;
    readonly title: string;
    readonly artist: string;
}

export function screenCopy({ link, status, playback, track }: Activity): ScreenCopy {
    const feed = link === "live" ? null : feedCopy[link];
    const tone = feed === null ? status : null;
    const line = feed?.status ?? (status === null ? "Status unknown" : statusCopy[status]);

    if (track !== null && playback !== "none") {
        return {
            tone,
            status: line,
            heading: headingCopy[playback],
            title: track.title,
            artist: track.artist,
        };
    }

    if (feed === null) {
        return {
            tone,
            status: line,
            heading: "Nothing playing",
            title: "Nothing playing right now",
            artist: "Songs Jake plays on YouTube Music show up here.",
        };
    }

    return {
        tone,
        status: line,
        heading: "Waiting for music",
        title: feed.title,
        artist: "",
    };
}

/** Elapsed and total milliseconds at `nowMs`; `duration` is null when the length is unknown. */
export function position({ startedAt, endsAt, pausedAt }: Timeline, nowMs: number) {
    const duration = endsAt === null ? null : endsAt - startedAt;
    const reached = Math.max(0, (pausedAt ?? nowMs) - startedAt);
    const elapsed = duration === null ? reached : Math.min(reached, duration);

    return { elapsed, duration };
}

export function clock(ms: number): string {
    const seconds = Math.floor(ms / 1000);
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    const rest = Str.padStart(String(seconds % 60), 2, "0");

    return hours > 0
        ? `${hours}:${Str.padStart(String(minutes), 2, "0")}:${rest}`
        : `${minutes}:${rest}`;
}

// Discord's media proxy wraps the original image URL; the original can be fetched at a larger size.
function unproxied(url: URL): Option.Option<URL> {
    const wrapped =
        url.hostname === "media.discordapp.net"
            ? /^\/external\/[^/]+\/https\/(.+)$/.exec(url.pathname)
            : null;

    const inner = wrapped?.[1];

    if (inner === undefined) {
        return Option.none();
    }

    const parsed = Result.try(() => new URL(`https://${decodeURIComponent(inner)}`));

    return Result.isSuccess(parsed) &&
        (resizableHosts.includes(parsed.success.hostname) ||
            videoHosts.includes(parsed.success.hostname))
        ? Option.some(parsed.success)
        : Option.none();
}

function resized(url: URL, pixels: number): string {
    if (videoHosts.includes(url.hostname)) {
        return Str.replace(url.href, /\/(?:default|mqdefault)(\.jpg|\.webp)$/, "/hqdefault$1");
    }

    // Google image URLs end in `=` options such as `w120-h120-l90-rj`; only the size options change.
    const [, base, options] = resizableHosts.includes(url.hostname)
        ? (/^(.*=)([\w-]+)$/.exec(url.href) ?? [])
        : [];

    if (base === undefined || options === undefined) {
        return url.href;
    }

    return (
        base +
        Arr.join(Arr.map(Str.split(options, "-"), Str.replace(/^([whs])\d+$/, `$1${pixels}`)), "-")
    );
}

/** Artwork URLs to try in order: the sharpest likely source first, the reported URL last. */
export function artworkSources(
    artworkUrl: string,
    size: keyof typeof artworkPixels,
): readonly string[] {
    const reported = Result.try(() => new URL(artworkUrl));

    if (Result.isFailure(reported)) {
        return [];
    }

    const origins = Option.match(unproxied(reported.success), {
        onNone: () => [reported.success],
        onSome: (inner) => [inner, reported.success],
    });

    return Arr.dedupe(
        Arr.flatMap(origins, (origin) => [resized(origin, artworkPixels[size]), origin.href]),
    );
}

function element<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className: string,
    ...children: ReadonlyArray<Node | string>
) {
    const node = document.createElement(tag);

    node.className = className;
    node.append(...children);

    return node;
}

function crop(className: string, label?: string) {
    const node = element("span", `crop ${className}`);

    if (label === undefined) {
        node.setAttribute("aria-hidden", "true");
    } else {
        node.setAttribute("role", "img");
        node.setAttribute("aria-label", label);
    }

    return node;
}

function levels(className: string) {
    const node = element(
        "span",
        className,
        element("i", ""),
        element("i", ""),
        element("i", ""),
        element("i", ""),
    );

    node.setAttribute("aria-hidden", "true");

    return node;
}

interface CoverArt {
    readonly frame: HTMLSpanElement;
    readonly image: HTMLImageElement;
}

function artwork(className: string): CoverArt {
    const image = element("img", "");
    const note = element("span", "note", "♫");
    const frame = element("span", className, image, note);

    image.alt = "";
    image.decoding = "async";
    note.setAttribute("aria-hidden", "true");
    frame.dataset["art"] = "none";

    return { frame, image };
}

// Tries each source in turn and falls back to the design's note tile when none loads.
function showArtwork({ frame, image }: CoverArt, sources: readonly string[]): void {
    const key = Arr.join(sources, " ");

    if (image.dataset["key"] === key) {
        return;
    }

    let index = 0;

    image.dataset["key"] = key;
    image.onerror = () => {
        index += 1;

        const next = sources[index];

        if (next === undefined) {
            image.removeAttribute("src");
            frame.dataset["art"] = "none";
        } else {
            image.src = next;
        }
    };

    const first = sources[0];

    if (first === undefined) {
        image.removeAttribute("src");
        frame.dataset["art"] = "none";
    } else {
        frame.dataset["art"] = "image";
        image.src = first;
    }
}

function songLink(className: string, song: Song, ...children: ReadonlyArray<Node | string>) {
    const link = element(
        "a",
        className,
        ...children,
        element("span", "hidden-text", " (opens YouTube Music)"),
    );

    link.href = song.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";

    return link;
}

function historyRow(song: Song) {
    const thumb = artwork("thumb");
    const title = element("span", "title ellipsis", song.title);
    const artist = element("span", "artist ellipsis", song.artist);

    showArtwork(thumb, song.artworkUrl === null ? [] : artworkSources(song.artworkUrl, "thumb"));

    return element(
        "li",
        "",
        songLink("row", song, thumb.frame, element("span", "lines", title, artist)),
    );
}

/**
 * The YouTube Music screen on the Acer monitor. Set `activity`; the element renders it, keeps the
 * playback clock running and fits itself to whatever box its host gives it.
 */
export class StudioMusic extends HTMLElement {
    #activity: Activity = emptyDesk;
    #screen = element("div", "screen");
    #status = element("span", "status-text ellipsis");
    #heading = element("span", "", "");
    #stage = element("section", "stage");
    #pit = element("div", "pit");
    #cover = artwork("cover");
    #rows = element("ol", "rows");
    #empty = element("p", "empty", "No earlier tracks yet");
    #thumb = artwork("thumb");
    #meta = element("div", "np");
    #time = element("p", "time");
    #fill = element("span", "fill");
    #head = element("span", "head", element("span", "knob"));
    #history: readonly Song[] = [];
    #motion: ReadonlyArray<Animation> = [];
    #ticker = 0;
    #resize = new ResizeObserver(() => this.#fit());

    constructor() {
        super();

        const root = this.attachShadow({ mode: "open" });
        const style = document.createElement("style");
        const history = element("section", "history");

        const historyHeading = element(
            "h2",
            "history-heading",
            element("span", "", "History"),
            crop("clock"),
        );

        const bar = element("footer", "bar");
        const track = element("div", "track", this.#fill, this.#head);

        style.textContent = styles;
        this.#screen.style.setProperty("--art", `url("${sprite("Studio-Music.webp")}")`);
        this.#screen.setAttribute("role", "region");
        this.#screen.setAttribute("aria-label", "YouTube Music: what Jake is listening to");

        const status = element("p", "status", element("span", "dot"), this.#status);

        const avatar = element(
            "span",
            "avatar",
            crop("avatar-art", "Jake"),
            element("span", "presence"),
        );

        status.setAttribute("role", "status");

        const heading = element("h2", "heading", levels("bars"), this.#heading);

        heading.id = "music-heading";
        this.#stage.setAttribute("aria-labelledby", "music-heading");
        this.#pit.append(element("div", "scene", crop("record"), this.#cover.frame));
        this.#stage.append(heading, this.#pit);

        historyHeading.id = "history-heading";
        history.setAttribute("aria-labelledby", "history-heading");
        history.append(historyHeading, this.#rows, this.#empty);

        track.setAttribute("aria-hidden", "true");
        bar.append(
            track,
            element("span", "state", levels("eq"), crop("pause"), crop("clock")),
            this.#thumb.frame,
            this.#meta,
            this.#time,
        );

        this.#screen.append(
            element("header", "top", crop("logo", "YouTube Music"), status, avatar),
            this.#stage,
            history,
            bar,
        );
        root.append(style, this.#screen);
        this.#render();
    }

    set activity(next: Activity) {
        this.#activity = next;
        this.#render();
    }

    connectedCallback() {
        this.#resize.observe(this.#pit);
        this.#resize.observe(this.#rows);
        this.#play();
    }

    disconnectedCallback() {
        this.#resize.disconnect();
        this.#stop();
    }

    #render() {
        const activity = this.#activity;
        const { track, history, playback } = activity;
        const copy = screenCopy(activity);

        const sources =
            track === null || track.artworkUrl === null
                ? []
                : artworkSources(track.artworkUrl, "cover");

        this.#screen.dataset["playback"] = playback;

        if (copy.tone === null) {
            delete this.#screen.dataset["tone"];
        } else {
            this.#screen.dataset["tone"] = copy.tone;
        }

        this.#status.textContent = copy.status;
        this.#heading.textContent = copy.heading;
        this.#cover.image.alt = track === null ? "" : `Cover of ${track.title} by ${track.artist}`;
        showArtwork(this.#cover, sources);
        showArtwork(this.#thumb, sources);

        const title = element("p", "np-title ellipsis");

        title.append(track === null ? copy.title : songLink("", track, copy.title));
        this.#meta.replaceChildren(title, element("p", "artist ellipsis", copy.artist));

        if (!sameHistory(history, this.#history)) {
            this.#history = history;
            this.#rows.replaceChildren(...Arr.map(history, historyRow));
            this.#empty.hidden = history.length > 0;
        }

        if (this.isConnected) {
            this.#play();
        }
    }

    #stop() {
        window.clearInterval(this.#ticker);

        for (const animation of this.#motion) {
            animation.cancel();
        }

        this.#motion = [];
    }

    // The bar runs on the compositor; only the clock text needs a timer.
    #play() {
        this.#stop();

        const { timeline, playback } = this.#activity;

        if (timeline === null) {
            this.#screen.dataset["timeline"] = "off";
            this.#time.textContent = "";

            return;
        }

        const tick = () => {
            // oxlint-disable-next-line enfect/effect-run-in-body -- the element is a DOM boundary; its playback clock ticks outside any fiber
            const reading = position(timeline, Effect.runSync(Clock.currentTimeMillis));

            this.#time.textContent =
                reading.duration === null
                    ? clock(reading.elapsed)
                    : `${clock(reading.elapsed)} / ${clock(reading.duration)}`;

            return reading;
        };

        const { elapsed, duration } = tick();

        this.#screen.dataset["timeline"] = duration === null ? "off" : "on";

        if (playback === "playing") {
            this.#ticker = window.setInterval(tick, 1000);
        }

        if (duration === null) {
            return;
        }

        const at = (share: number) =>
            [
                { transform: `scaleX(${share})` },
                { transform: `translateX(${(share - 1) * 100}%)` },
            ] as const;

        const [fillFrom, headFrom] = at(elapsed / duration);
        const [fillTo, headTo] = at(1);
        const remaining = playback === "playing" ? duration - elapsed : 0;

        this.#fill.style.transform = fillFrom.transform;
        this.#head.style.transform = headFrom.transform;

        if (remaining > 0) {
            const timing = { duration: remaining, easing: "linear", fill: "forwards" } as const;

            this.#motion = [
                this.#fill.animate([fillFrom, fillTo], timing),
                this.#head.animate([headFrom, headTo], timing),
            ];
        }
    }

    #fit() {
        const scale = Math.max(
            0,
            Math.min(this.#pit.clientWidth / sceneWidth, this.#pit.clientHeight / sceneHeight),
        );

        this.#stage.style.setProperty("--s", `${scale}px`);
    }
}

declare global {
    interface HTMLElementTagNameMap {
        "studio-music": StudioMusic;
    }
}

if (customElements.get("studio-music") === undefined) {
    customElements.define("studio-music", StudioMusic);
}
