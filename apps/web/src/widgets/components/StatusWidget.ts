import { Card } from "#components/Card";
import { CARD_CONTENT, CARD_HEADER } from "#components/Classes";
import { LivePresence, presenceOf } from "#queries/LivePresence";
import { Component } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as Schema from "effect/Schema";

const STATUS_LABELS = { online: "Online", idle: "Idle", dnd: "Do not disturb", offline: "Offline" };

const STATUS_DOTS = {
    online: "bg-foreground",
    idle: "bg-muted-foreground",
    dnd: "bg-destructive",
    offline: "bg-muted-foreground",
};

export const StatusWidgetNoDeps = Html.component({
    name: "StatusWidget",
    model: Schema.Struct({}),
    message: Schema.Never,
    queries: { presence: { query: LivePresence, args: () => ({}) } },
}).make({
    init: () => ({}),
    update: {},
    view: (h) => {
        const { snapshot, connection } = presenceOf(h.queries.presence);

        const status =
            snapshot === null || connection === "failed" || snapshot.stale ? null : snapshot.status;

        const label =
            status !== null
                ? STATUS_LABELS[status]
                : connection === "connecting"
                  ? "Connecting"
                  : "Status unavailable";

        const dot = status === null ? "bg-muted-foreground/40" : STATUS_DOTS[status];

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
