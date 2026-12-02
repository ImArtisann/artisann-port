import type { PhotoComment } from "#domain/Contracts";
import type { Html } from "@effect/ui/html";
import type * as DateTime from "effect/DateTime";
import { relativeTime } from "../relativeTime.ts";

/** A photo's comments, newest first, with times counted from `now`. */
export const CommentList = <M>(
    h: Html.H<M>,
    comments: ReadonlyArray<PhotoComment>,
    now: DateTime.Utc,
) =>
    comments.length === 0
        ? h.p.class("text-pass text-sm").children("No comments yet.")
        : h.ul.attrs({ "aria-label": "Comments", class: "flex flex-col gap-3" }).children(
              comments.map((comment) =>
                  h.li
                      .key(String(comment.id))
                      .class("border-line bg-card rounded-2xl border px-3 py-2")
                      .children(
                          h.p
                              .class("text-pass flex items-center gap-2 text-xs")
                              .children(
                                  h.span
                                      .class("text-ink font-semibold")
                                      .children(comment.mine ? "You" : "Anonymous"),
                                  h.time
                                      .attr("datetime", comment.createdAt)
                                      .children(relativeTime(comment.createdAt, now)),
                              ),
                          h.p
                              .class("text-ink mt-1 text-sm wrap-break-word whitespace-pre-wrap")
                              .children(comment.body),
                      ),
              ),
          );
