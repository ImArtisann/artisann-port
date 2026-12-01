import { Story } from "@effect/ui/testing";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { MusicWidgetMessage, MusicWidgetNoDeps } from "../src/widgets/components/MusicWidget.ts";

describe("MusicWidget", () => {
    it("records each failed artwork once", () =>
        Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const s = yield* Story.make(MusicWidgetNoDeps, {});

                    s.keepPending("presence");
                    s.send(MusicWidgetMessage.FailedArtwork({ src: "https://art/a.jpg" }));
                    s.send(MusicWidgetMessage.FailedArtwork({ src: "https://art/a.jpg" }));
                    s.send(MusicWidgetMessage.FailedArtwork({ src: "https://art/b.jpg" }));
                    expect(s.model.failedArtwork).toEqual([
                        "https://art/a.jpg",
                        "https://art/b.jpg",
                    ]);
                }),
            ),
        ));
});
