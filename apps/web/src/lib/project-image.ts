import type { DeployedApp, OpenSourceProject } from "@artisann-port/portfolio-domain/content";
import { projectPreviewUrl } from "@artisann-port/presence/projects";
import * as Option from "effect/Option";

/** The preview image a project card renders, if it has one. */
export function projectImageSource(
    project: DeployedApp | OpenSourceProject,
): Option.Option<string> {
    if ("ogImageHosts" in project) {
        const preview = new URL(projectPreviewUrl(project));

        return Option.some(`${preview.pathname}${preview.search}`);
    }

    const url = new URL(project.url);

    if (url.hostname !== "github.com") return Option.none();
    const [owner, repo] = url.pathname.split("/").filter(Boolean);

    return owner === undefined || repo === undefined
        ? Option.none()
        : Option.some(`https://opengraph.githubassets.com/1/${owner}/${repo}`);
}
