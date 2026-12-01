import { Story } from "@effect/ui/testing";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
    ApplyTheme,
    PortfolioPageMessage,
    PortfolioPageNoDeps,
    ReadTheme,
    type Theme,
} from "../src/PortfolioPage.ts";
import { props } from "./portfolio-fixtures.ts";

/** A story past `init`, with the stored theme adopted and the content queries still loading. */
const start = (stored: Theme) =>
    Effect.map(Story.make(PortfolioPageNoDeps, props), (s) =>
        s
            .keepPending("content")
            .keepPending("published")
            .expectExact(ReadTheme.make({}))
            .resolve(ReadTheme, PortfolioPageMessage.CompletedReadTheme({ theme: stored })),
    );

describe("PortfolioPage", () => {
    it("adopts the theme the pre-paint script applied and toggles it once applied", () =>
        Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const s = yield* start("light");

                    expect(s.model.theme).toBe("light");
                    s.send(PortfolioPageMessage.ClickedThemeToggle()).expectExact(
                        ApplyTheme.make({ theme: "dark" }),
                    );
                    expect(s.model.theme).toBe("light");
                    s.resolve(
                        ApplyTheme,
                        PortfolioPageMessage.CompletedApplyTheme({ theme: "dark" }),
                    );
                    expect(s.model.theme).toBe("dark");
                    s.send(PortfolioPageMessage.ClickedThemeToggle()).expectExact(
                        ApplyTheme.make({ theme: "light" }),
                    );
                    s.resolve(
                        ApplyTheme,
                        PortfolioPageMessage.CompletedApplyTheme({ theme: "light" }),
                    );
                    expect(s.model.theme).toBe("light");
                }),
            ),
        ));
});
