import type { Photo, PhotoTag } from "@artisann-port/presence/photos";

export const photo = (tag: PhotoTag, id: string): Photo => ({
    key: `${tag}/${id}.webp`,
    url: `https://assets.artisann.dev/${tag}/${id}.webp`,
    uploadedAt: "2026-09-10T00:00:00.000Z",
    etag: `etag-${id}`,
});

export const firstLife = photo("life", "100000000000000001");

export const secondLife = photo("life", "100000000000000002");

export const thirdLife = photo("life", "100000000000000003");

export const life = [firstLife, secondLife, thirdLife];

export const lifeKeys = life.map(({ key }) => key);

export const extra = photo("life", "100000000000000004");
