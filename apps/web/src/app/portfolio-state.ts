import { SiteContent } from "@artisann-port/portfolio-domain/content";
import { UiSchema } from "@effect/ui";
import * as Schema from "effect/Schema";

export const Theme = Schema.Literals(["dark", "light"]);
export type Theme = typeof Theme.Type;
export const ProjectKind = Schema.Literals(["apps", "openSource"]);
export type ProjectKind = typeof ProjectKind.Type;
const Direction = Schema.Literals([-1, 1]);
export type Direction = typeof Direction.Type;

export const PortfolioProps = Schema.Struct({
    /** The content the page was rendered with; the live watch and HTTP reads replace it. */
    initialContent: SiteContent,
    initialYear: Schema.Finite,
    siteKey: Schema.String,
    composerEnabled: Schema.Boolean,
});
export type PortfolioProps = typeof PortfolioProps.Type;

export const PortfolioModel = Schema.Struct({
    content: SiteContent,
    /** The last `PublishedContent` revision applied; -1 before the watch delivers one. */
    revision: Schema.Finite,
    watchEnabled: Schema.Boolean,
    theme: Theme,
    year: Schema.Finite,
    appId: Schema.NullOr(Schema.String),
    openSourceId: Schema.NullOr(Schema.String),
    appDirection: Direction,
    openSourceDirection: Direction,
    loadedImages: Schema.Array(Schema.String),
    failedImages: Schema.Array(Schema.String),
});
export type PortfolioModel = typeof PortfolioModel.Type;

export const PortfolioMessage = UiSchema.TaggedEnum({
    ReceivedContent: { content: SiteContent },
    ReceivedPublished: { content: SiteContent, revision: Schema.Finite },
    FailedWatch: {},
    CompletedWaitBeforeReconnect: {},
    ClickedThemeToggle: {},
    CompletedReadTheme: { theme: Theme },
    CompletedApplyTheme: { theme: Theme },
    ClickedPreviousProject: { kind: ProjectKind },
    ClickedNextProject: { kind: ProjectKind },
    CompletedAdoptImage: { src: Schema.String, failed: Schema.Boolean },
    FailedArtwork: { src: Schema.String },
});
export type PortfolioMessage = typeof PortfolioMessage.Type;
