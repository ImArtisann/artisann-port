import * as Domain from "@alchemy.run/domain";
import { PortfolioAuthority, PortfolioDenied } from "../portfolio-authority.middleware.ts";
import { ContentImportConflict } from "./import-content.command.ts";
import { Revision, SourcePosition } from "./content-state.ts";

export class ContentAuthorityActivated extends Domain.Event(
    "ContentAuthorityActivated",
    SourcePosition.fields,
) {}

export class ActivateContent extends Domain.Command("ActivateContent", {
    middleware: [PortfolioAuthority],
    input: SourcePosition.fields,
    events: [ContentAuthorityActivated],
    rejects: [PortfolioDenied, ContentImportConflict],
    reply: { revision: Revision },
}) {}
