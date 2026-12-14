import * as Domain from "@alchemy.run/domain";
import { SiteContent } from "../content.ts";
import { PortfolioAuthority, PortfolioDenied } from "../portfolio-authority.middleware.ts";
import { Revision } from "./content-state.ts";

export class ContentPublished extends Domain.Event("ContentPublished", {
    content: SiteContent,
    revision: Revision,
}) {}

export class ConfirmContentPublication extends Domain.Command("ConfirmContentPublication", {
    middleware: [PortfolioAuthority],
    input: { content: SiteContent, revision: Revision },
    events: [ContentPublished],
    rejects: [PortfolioDenied],
}) {}
