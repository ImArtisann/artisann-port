import { Card } from "#components/Card";
import { CARD_CONTENT, CARD_HEADER } from "#components/Classes";
import { LivePresence, presenceOf } from "#queries/LivePresence";
import type { PresenceStatus } from "@artisann-port/presence/schema";
import { Component } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { PresenceState } from "../../lib/presence-client.ts";

interface Badge {
    readonly label: string;
    readonly dot: string;
}

const STATUS_BADGES: Record<NonNullable<PresenceStatus>, Badge> = {
    online: { label: "Online", dot: "bg-foreground" },
    idle: { label: "Idle", dot: "bg-muted-foreground" },
    dnd: { label: "Do not disturb", dot: "bg-destructive" },
    offline: { label: "Offline", dot: "bg-muted-foreground" },
};

const CONNECTING: Badge = { label: "Connecting", dot: "bg-muted-foreground/40" };

const UNAVAILABLE: Badge = { label: "Status unavailable", dot: "bg-muted-foreground/40" };

/** Only a live snapshot's own status is shown; a stale or failed presence shows none. */
const badgeOf = PresenceState.match({
    Connecting: () => CONNECTING,
    Live: ({ snapshot }) =>
        Option.match(Option.fromNullishOr(snapshot.status), {
            onNone: () => UNAVAILABLE,
            onSome: (status) => STATUS_BADGES[status],
        }),
    Stale: () => UNAVAILABLE,
    Failed: () => UNAVAILABLE,
});

export const StatusWidgetNoDeps = Html.component({
    name: "StatusWidget",
    model: Schema.Struct({}),
    message: Schema.Never,
    queries: { presence: { query: LivePresence, args: () => ({}) } },
}).make({
    init: () => ({}),
    update: {},
    view: (h) => {
        const { label, dot } = badgeOf(presenceOf(h.queries.presence));

        return Card(h, "h-full gap-3 [--card-spacing:--spacing(5)]")
            .attrs({ role: "region", "aria-labelledby": "status-heading" })
            .children(
                h.div
                    .class(`${CARD_HEADER} gap-0`)
                    .children(
                        h.h2
                            .id("status-heading")
                            .class("text-caption text-muted-foreground")
                            .children("Status"),
                    ),
                h.div.class(`${CARD_CONTENT} flex flex-1 flex-col justify-center gap-3`).children(
                    h.p
                        .class("flex items-center gap-2.5 text-subheading font-semibold")
                        .attr("aria-live", "polite")
                        .children(
                            h.span
                                .class(`size-2 shrink-0 rounded-full ${dot}`)
                                .attr("aria-hidden", "true"),
                            label,
                        ),
                ),
            );
    },
});

/** The Discord status from the live presence. */
export const StatusWidget = StatusWidgetNoDeps.pipe(Component.provide(LivePresence.layer));
