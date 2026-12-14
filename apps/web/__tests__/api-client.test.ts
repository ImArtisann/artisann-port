import { NoteSubmissionError } from "@artisann-port/presence/api-errors";
import { RawNoteSubmission } from "@artisann-port/presence/notes";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { portfolioRequests } from "../src/lib/api-client.ts";
import { requestJson, scriptedHttp } from "./scripted-http.ts";

const submission: RawNoteSubmission = {
    id: "0123456789abcdef0123456789abcdef",
    name: "Ann",
    body: "Lovely cats",
    turnstileToken: "token",
};

const post = (answer: Parameters<typeof scriptedHttp>[0]) =>
    portfolioRequests.pipe(
        Effect.flatMap(({ postNote }) => postNote(submission)),
        Effect.provide(scriptedHttp(answer)),
    );

describe("postNote", () => {
    it("sends the submission and returns the pending acceptance", () =>
        Effect.runPromise(
            Effect.gen(function* () {
                const accepted = yield* post((request) =>
                    Effect.map(requestJson(RawNoteSubmission, request), (sent) =>
                        Response.json({ status: "pending", id: sent.id }),
                    ),
                );

                expect(accepted).toEqual({ status: "pending", id: submission.id });
            }),
        ));

    it("fails with the reason the API refused the note for", () =>
        Effect.runPromise(
            Effect.gen(function* () {
                const error = yield* Effect.flip(
                    post(() =>
                        Effect.succeed(
                            Response.json(new NoteSubmissionError({ reason: "throttled" }), {
                                status: 429,
                            }),
                        ),
                    ),
                );

                expect(error.reason).toBe("throttled");
            }),
        ));

    it("treats an answer that names no reason as unavailable", () =>
        Effect.runPromise(
            Effect.gen(function* () {
                const error = yield* Effect.flip(
                    post(() =>
                        Effect.succeed(
                            new Response("<h1>Bad gateway</h1>", {
                                status: 502,
                                headers: { "content-type": "text/html" },
                            }),
                        ),
                    ),
                );

                expect(error.reason).toBe("unavailable");
            }),
        ));
});
