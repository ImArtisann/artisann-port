import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { PortfolioAuthority, PortfolioDenied } from "../portfolio-authority.middleware.ts";
import { SourceEpoch } from "./content-state.ts";
import { ContentImportConflict } from "./import-content.command.ts";
import { SiteContentId } from "./site-content.id.ts";

/** Progress after one page of source decisions; `cursor` is the last marker key read. */
export const DecisionImportProgress = Schema.Struct({
    epoch: SourceEpoch,
    cursor: Schema.NullOr(Schema.NonEmptyString),
    complete: Schema.Boolean,
});

export type DecisionImportProgress = typeof DecisionImportProgress.Type;

export class LegacyDecisionsImported extends Domain.Event(
    "LegacyDecisionsImported",
    DecisionImportProgress.fields,
) {}

/** Records progress after one page of source decisions reached their `NoteReview` aggregates. */
export class RecordDecisionImport extends Domain.Command("RecordDecisionImport", {
    target: SiteContentId,
    middleware: [PortfolioAuthority],
    input: DecisionImportProgress.fields,
    events: [LegacyDecisionsImported],
    rejects: [PortfolioDenied, ContentImportConflict],
}) {}
