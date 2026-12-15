import { assetSrc, requireAssetPath } from "@artisann-port/assets/urls";

export type SpriteFile = `${string}.webp`;

export function sprite(file: SpriteFile): string {
    return assetSrc(requireAssetPath(`sprites/${file}`));
}
