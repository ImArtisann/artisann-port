import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { PortfolioAuthority, PortfolioDenied } from "../portfolio-authority.middleware.ts";
import { ContentSnapshot, Revision, SourcePosition } from "./content-state.ts";
import { SiteContentId } from "./site-content.id.ts";

export const ContentImportConflictReason = Schema.Literals([
    "active",
    "epoch",
    "sequence",
    "snapshot",
    "decisions",
]);

export type ContentImportConflictReason = typeof ContentImportConflictReason.Type;

export class ContentImportConflict extends Domain.Rejection("ContentImportConflict", {
    reason: ContentImportConflictReason,
    expectedSequence: Revision,
    actualSequence: Revision,
}) {}

export class LegacyContentImported extends Domain.Event("LegacyContentImported", {
    snapshot: ContentSnapshot,
    ...SourcePosition.fields,
}) {}

export class ImportContent extends Domain.Command("ImportContent", {
    target: SiteContentId,
    middleware: [PortfolioAuthority],
    input: { snapshot: ContentSnapshot, ...SourcePosition.fields },
    events: [LegacyContentImported],
    rejects: [PortfolioDenied, ContentImportConflict],
    reply: { sequence: Revision },
}) {}
