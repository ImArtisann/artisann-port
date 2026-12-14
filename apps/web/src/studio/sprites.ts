import { assetSrc, requireAssetPath } from "@artisann-port/assets/urls";

export function sprite(file: string): string {
    return assetSrc(requireAssetPath(`sprites/${file}`));
}
