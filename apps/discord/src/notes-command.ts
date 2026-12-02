import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { DiscordREST, Ix } from "dfx";
import { MessageComponentData } from "dfx/Interactions/context";
import type * as Discord from "dfx/types";
import { type VisitorNote } from "@artisann-port/portfolio-domain/content";
import { NoteId } from "@artisann-port/presence/content-writer";
import { escapeNoteText } from "@artisann-port/presence/notes";
import { BotConfig } from "./config.ts";
import { BotContentClient } from "./content-client.ts";
import type { BotContentClientService } from "./content-client.ts";
import {
    authorizeOwner,
    deferredComponentAck,
    deferredEphemeralAck,
    ephemeralResponse,
    PRIVATE_BOT_MESSAGE,
    queueReportedJob,
} from "./interaction-jobs.ts";

const isNoteId = Schema.is(NoteId);

/** What one browser interaction asks to see. */
type NotesRequest = Data.TaggedEnum<{
    List: {};
    Step: { readonly from: NoteId; readonly offset: -1 | 1 };
    Delete: { readonly id: NoteId };
}>;

const NotesRequest = Data.taggedEnum<NotesRequest>();

/** The approved notes, the one to show, and an optional notice above it. */
interface NotesView {
    readonly notes: readonly VisitorNote[];
    readonly index: number;
    readonly notice: string;
}

/** Stable note ids keep an old browser from deleting a different note after a refresh. */
const renderNotes = (
    notes: readonly VisitorNote[],
    index: number,
    notice: string,
): Discord.IncomingWebhookUpdateRequestPartial => {
    const activeIndex = Math.max(0, Math.min(index, notes.length - 1));
    const note = notes[activeIndex];

    if (note === undefined) {
        return {
            content: [notice, "There are no approved notes."].filter(Boolean).join("\n"),
            embeds: [],
            components: [],
            allowed_mentions: { parse: [] },
        };
    }

    return {
        content: notice,
        embeds: [
            {
                title: `Approved note ${activeIndex + 1} of ${notes.length}`,
                description: escapeNoteText(note.body),
                fields: [
                    { name: "From", value: escapeNoteText(note.name ?? "Anonymous") },
                    { name: "ID", value: note.id },
                    { name: "Submitted", value: note.submittedAt },
                ],
            },
        ],
        components: [
            {
                type: 1,
                components: [
                    {
                        type: 2,
                        style: 2,
                        label: "Previous",
                        custom_id: `notes:prev:${note.id}`,
                        disabled: activeIndex === 0,
                    },
                    {
                        type: 2,
                        style: 2,
                        label: "Next",
                        custom_id: `notes:next:${note.id}`,
                        disabled: activeIndex === notes.length - 1,
                    },
                    {
                        type: 2,
                        style: 4,
                        label: "Delete",
                        custom_id: `notes:delete:${note.id}`,
                    },
                ],
            },
        ],
        allowed_mentions: { parse: [] },
    };
};

const indexOfNote = (notes: readonly VisitorNote[], id: NoteId): number =>
    notes.findIndex((note) => note.id === id);

/**
 * Read the approved notes and apply the request to them: a step moves from the
 * shown note, and a delete writes first and then reads the notes again.
 */
const applyRequestAndLoadView = (client: BotContentClientService, request: NotesRequest) =>
    Effect.gen(function* () {
        const notes = (yield* client.loadContent).notes;

        return yield* NotesRequest.$match(request, {
            List: () => Effect.succeed<NotesView>({ notes, index: 0, notice: "" }),
            Step: ({ from, offset }) => {
                const index = indexOfNote(notes, from);

                return Effect.succeed<NotesView>(
                    index === -1
                        ? {
                              notes,
                              index,
                              notice: "The notes changed — showing the first approved note.",
                          }
                        : { notes, index: index + offset, notice: "" },
                );
            },
            Delete: ({ id }) =>
                Effect.gen(function* () {
                    const index = indexOfNote(notes, id);
                    const outcome = yield* client.deleteNote(id);

                    return {
                        notes: (yield* client.loadContent).notes,
                        index,
                        notice:
                            outcome === "deleted"
                                ? `Deleted note ${id}.`
                                : "That note no longer exists.",
                    } satisfies NotesView;
                }),
        });
    });

/** Queue the browser update after `ack`, the deferred response this interaction answers with. */
const notesFlow = Effect.fn("Notes.browserFlow")(function* (
    interaction: Discord.APIInteraction,
    request: NotesRequest,
    ack: Discord.CreateInteractionResponseRequest,
) {
    const config = yield* BotConfig;
    const client = yield* BotContentClient;
    const rest = yield* DiscordREST;

    yield* queueReportedJob(
        interaction,
        Effect.gen(function* () {
            const view = yield* applyRequestAndLoadView(client, request);

            yield* rest.updateOriginalWebhookMessage(config.clientId, interaction.token, {
                payload: renderNotes(view.notes, view.index, view.notice),
            });
        }),
    );

    return ack;
});

export const browseNotesFlow = (interaction: Discord.APIInteraction) =>
    notesFlow(interaction, NotesRequest.List(), deferredEphemeralAck);

export const deleteNoteFlow = (interaction: Discord.APIInteraction, id: string) =>
    isNoteId(id)
        ? notesFlow(interaction, NotesRequest.Delete({ id }), deferredEphemeralAck)
        : Effect.succeed(ephemeralResponse("That note id is invalid."));

/** The request each `notes:<action>:<id>` button stands for. */
const COMPONENT_REQUESTS = {
    prev: (from: NoteId) => NotesRequest.Step({ from, offset: -1 }),
    next: (from: NoteId) => NotesRequest.Step({ from, offset: 1 }),
    delete: (id: NoteId) => NotesRequest.Delete({ id }),
};

const decodeComponentAction = Schema.decodeUnknownOption(
    Schema.Literals(["prev", "next", "delete"]),
);

const decodeNoteId = Schema.decodeUnknownOption(NoteId);

export const handleNotesComponent = Effect.gen(function* () {
    if (!(yield* authorizeOwner)) return ephemeralResponse(PRIVATE_BOT_MESSAGE);
    const interaction = yield* Ix.Interaction;
    const data = yield* MessageComponentData;
    const match = /^notes:(prev|next|delete):([a-z0-9-]{1,32})$/u.exec(data.custom_id);

    const request = Option.all({
        action: decodeComponentAction(match?.[1]),
        id: decodeNoteId(match?.[2]),
    });

    if (Option.isNone(request)) return ephemeralResponse("Unknown notes action.");
    const { action, id } = request.value;

    return yield* notesFlow(interaction, COMPONENT_REQUESTS[action](id), deferredComponentAck);
});
