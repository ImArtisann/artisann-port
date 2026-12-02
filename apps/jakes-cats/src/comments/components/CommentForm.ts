import { MAX_COMMENT_LENGTH } from "#domain/Contracts";
import type { Html } from "@effect/ui/html";

/** What the comment form reports: each edit of the draft and a submit. */
export interface CommentFormMessages<M> {
    readonly updated: (body: string) => M;
    readonly submitted: M;
}

/** The comment being written, and whether a post of it is in flight. */
export interface CommentComposer {
    readonly draft: string;
    readonly sending: boolean;
}

/** The comment form, with its character count, disabled while empty or posting. */
export const CommentForm = <M>(
    h: Html.H<M>,
    { draft, sending }: CommentComposer,
    messages: CommentFormMessages<M>,
) =>
    h.form
        .class("flex flex-col gap-2")
        .on("submit", messages.submitted)
        .children(
            h.label.attrs({ class: "sr-only", for: "comment-body" }).children("Add a comment"),
            h.textarea
                .attrs({
                    class: "border-line bg-card text-ink placeholder:text-pass focus-visible:ring-ink resize-none rounded-2xl border px-3 py-2 text-sm focus-visible:ring-2 focus-visible:outline-hidden",
                    id: "comment-body",
                    maxlength: String(MAX_COMMENT_LENGTH),
                    rows: "3",
                    placeholder: "Say something nice about this cat",
                })
                .value(draft)
                .on("input", ({ value }) => messages.updated(value)),
            h.div.class("flex items-center justify-between gap-3").children(
                h.span
                    .class("text-pass text-xs tabular-nums")
                    .children(`${draft.length} / ${MAX_COMMENT_LENGTH}`),
                h.button
                    .attrs({
                        class: "bg-heart focus-visible:ring-ink focus-visible:ring-offset-cream rounded-full px-4 py-2 text-sm font-semibold text-white focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-hidden disabled:cursor-not-allowed disabled:opacity-60",
                        type: "submit",
                    })
                    .disabled(sending || draft.trim().length === 0)
                    .children(sending ? "Posting…" : "Post comment"),
            ),
        );
