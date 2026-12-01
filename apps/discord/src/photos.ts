/**
 * Attachment normalization and the stateless photo gallery.
 *
 * Uploads download only Discord-hosted attachment URLs, decode the bytes with
 * sharp (never trusting MIME or filename claims), and store a metadata-free
 * WebP in R2. Gallery interactions are stateless: every action re-reads the
 * authoritative listing from storage and renders from scratch, so buttons
 * survive restarts and a stale selection can never delete the wrong object.
 */
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { DiscordREST } from "dfx";
import type { DiscordRestService } from "dfx/DiscordREST";
import { Interaction, MessageComponentData } from "dfx/Interactions/index";
import { UI } from "dfx";
import * as Discord from "dfx/types";
import sharp from "sharp";
import { photoKey, photoUrl } from "@artisann-port/presence/photos";
import { PHOTO_TAGS } from "@artisann-port/presence/photos";
import type { Photo, PhotoTag } from "@artisann-port/presence/photos";
import { BotConfig } from "./config.ts";
import { BotPhotoClient } from "./photo-client.ts";
import {
    asJob,
    authorizeOwner,
    deferredComponentAck,
    deferredEphemeralAck,
    describeError,
    ephemeralResponse,
    PRIVATE_BOT_MESSAGE,
    queueJob,
} from "./interaction-jobs.ts";

/** Hard upload cap, enforced on the declared size and the actual bytes. */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const DISCORD_ATTACHMENT_HOSTS: readonly string[] = ["cdn.discordapp.com", "media.discordapp.net"];

const DOWNLOAD_TIMEOUT = "30 seconds";

const MAX_PIXELS = 40_000_000;

const MAX_DIMENSION = 1920;

/**
 * Anything wrong with an upload, in one sanitized user-facing error. The
 * cause is kept for logs only; messages never contain URLs or file names.
 */
export class AttachmentError extends Schema.TaggedError<AttachmentError>()(
    "Discord.AttachmentError",
    {
        message: Schema.String,
        cause: Schema.Defect(),
    },
) {}

/**
 * Validate an attachment URL before any network access: HTTPS only, Discord's
 * attachment CDNs, a regular or ephemeral attachment path, no credentials,
 * no custom port. Preserve signed query parameters for the download.
 * `None` means the caller answers with a validation response.
 */
export const parseAttachmentUrl = (raw: string): Option.Option<URL> => {
    let url: URL;

    try {
        url = new URL(raw);
    } catch {
        return Option.none();
    }

    if (url.protocol !== "https:") return Option.none();

    if (!DISCORD_ATTACHMENT_HOSTS.includes(url.hostname)) return Option.none();

    if (
        !url.pathname.startsWith("/attachments/") &&
        !url.pathname.startsWith("/ephemeral-attachments/")
    ) {
        return Option.none();
    }

    // URL normalizes an explicit `:443` to an empty `port`, but the request
    // boundary must reject custom ports (including that explicit default).
    const authority = raw.slice("https://".length).split("/", 1)[0] ?? "";

    if (authority.includes(":") || url.port !== "") return Option.none();

    if (url.username !== "" || url.password !== "") return Option.none();

    return Option.some(url);
};

/**
 * Map a download failure to one sanitized attachment error. A cap breach or
 * any other error this module already authored passes through unchanged; only
 * transport failures are relabelled, and a timeout is never confused with one.
 */
const downloadFailure = (cause: unknown): AttachmentError =>
    Schema.is(AttachmentError)(cause)
        ? cause
        : new AttachmentError({
              message: Cause.isTimeoutError(cause)
                  ? "Attachment download timed out."
                  : "Attachment could not be downloaded.",
              cause: describeError(cause),
          });

/**
 * Download an attachment through the unsigned platform client with redirects
 * forbidden, collecting at most {@link MAX_ATTACHMENT_BYTES} bytes — a larger
 * body aborts mid-stream instead of buffering to disk.
 */
export const downloadAttachment = (
    client: HttpClient.HttpClient,
    url: URL,
): Effect.Effect<Buffer, AttachmentError, never> =>
    Effect.gen(function* () {
        const response = yield* client
            .execute(HttpClientRequest.get(url.href))
            .pipe(
                Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
                Effect.timeout(DOWNLOAD_TIMEOUT),
                Effect.mapError(downloadFailure),
            );

        if (response.status !== 200) {
            return yield* new AttachmentError({
                message: "Attachment is no longer available.",
                cause: undefined,
            });
        }

        // The parts are appended, never re-copied per chunk; the fold runs
        // once inside this effect, so the mutable accumulator cannot be shared.
        const parts: Uint8Array[] = [];
        let size = 0;
        yield* response.stream.pipe(
            Stream.runForEach((chunk) => {
                size += chunk.byteLength;

                if (size > MAX_ATTACHMENT_BYTES) {
                    return Effect.fail(
                        new AttachmentError({
                            message: "Attachments must be 20 MiB or smaller.",
                            cause: undefined,
                        }),
                    );
                }

                parts.push(chunk);

                return Effect.void;
            }),
            Effect.timeout(DOWNLOAD_TIMEOUT),
            Effect.mapError(downloadFailure),
        );

        return Buffer.concat(parts);
    });

/** The normalized upload: metadata-free WebP bytes plus decoder-measured size. */
export interface NormalizedImage {
    readonly bytes: Uint8Array;
    readonly width: number;
    readonly height: number;
}

const decodeStillImage = (input: Buffer): Promise<NormalizedImage> =>
    sharp(input, {
        failOn: "warning",
        limitInputPixels: MAX_PIXELS,
    })
        .metadata()
        .then((metadata) => {
            const formatAllowed =
                metadata.format === "jpeg" ||
                metadata.format === "png" ||
                metadata.format === "webp" ||
                (metadata.format === "heif" &&
                    metadata.compression === "av1" &&
                    metadata.mediaType === "image/avif");

            if (!formatAllowed) {
                throw new Error("only JPEG, PNG, WebP and AVIF images are accepted");
            }

            if (metadata.pages !== undefined && metadata.pages > 1) {
                throw new Error("animated or multi-page images are not supported");
            }

            return sharp(input, { failOn: "warning", limitInputPixels: MAX_PIXELS })
                .autoOrient()
                .resize({
                    width: MAX_DIMENSION,
                    height: MAX_DIMENSION,
                    fit: "inside",
                    withoutEnlargement: true,
                })
                .webp({ quality: 82 })
                .toBuffer({ resolveWithObject: true })
                .then((output) => {
                    if (output.info.format !== "webp") {
                        throw new Error("encoder produced an unexpected format");
                    }

                    return {
                        bytes: output.data,
                        width: output.info.width,
                        height: output.info.height,
                    };
                });
        });

/** Decode and normalize one image's bytes; rejects everything non-still-image. */
export const normalizeImage = (
    bytes: Uint8Array,
): Effect.Effect<NormalizedImage, AttachmentError> =>
    Effect.tryPromise({
        try: () => {
            const input = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);

            return decodeStillImage(input);
        },
        catch: (cause) =>
            new AttachmentError({
                message: "That file could not be read as a still image.",
                cause,
            }),
    });

/**
 * Image normalization serialized behind one permit, so parallel owner
 * commands cannot exhaust VPS memory decoding several images at once.
 */
export interface ImageNormalizerService {
    readonly normalize: (bytes: Uint8Array) => Effect.Effect<NormalizedImage, AttachmentError>;
}

export class ImageNormalizer extends Context.Service<ImageNormalizer, ImageNormalizerService>()(
    "@artisann-port/discord/ImageNormalizer",
) {
    static readonly make = Effect.map(Semaphore.make(1), (semaphore): ImageNormalizerService => ({
        normalize: (bytes: Uint8Array) => semaphore.withPermits(1)(normalizeImage(bytes)),
    }));

    static readonly layer = Layer.effect(this, this.make);
}

// === Gallery custom ids: `photos:<tag>:<action>:<photoId>[:<etag>]` ==========
// Only `confirm` carries the ETag the owner saw, and it always does.

export type PhotoGalleryAction = "prev" | "next" | "select" | "delete" | "confirm" | "cancel";

const PHOTO_GALLERY_ACTIONS: readonly PhotoGalleryAction[] = [
    "prev",
    "next",
    "select",
    "delete",
    "confirm",
    "cancel",
];

/** R2 ETags are hex, with a `-<parts>` suffix for multipart objects; bounded to fit 100 chars. */
const CONFIRMABLE_ETAG_PATTERN = /^[A-Za-z0-9-]{1,48}$/u;

export const photosCustomId = (
    tag: PhotoTag,
    action: Exclude<PhotoGalleryAction, "confirm">,
    photoId: string,
): string => `photos:${tag}:${action}:${photoId}`;

/** The confirm button, or `None` when the listed ETag cannot travel in a custom id. */
export const photosConfirmCustomId = (
    tag: PhotoTag,
    photoId: string,
    etag: string,
): Option.Option<string> =>
    CONFIRMABLE_ETAG_PATTERN.test(etag)
        ? Option.some(`photos:${tag}:confirm:${photoId}:${etag}`)
        : Option.none();

export interface ParsedPhotosCustomId {
    readonly tag: PhotoTag;
    readonly action: PhotoGalleryAction;
    readonly photoId: string;
    /** Present exactly when `action` is `confirm`. */
    readonly etag: Option.Option<string>;
}

/** Full grammar + Discord's 100-character custom-id limit; `None` when invalid. */
export const parsePhotosCustomId = (customId: string): Option.Option<ParsedPhotosCustomId> => {
    if (customId.length > 100) return Option.none();
    const parts = customId.split(":");

    if (parts[0] !== "photos") return Option.none();
    const tag = PHOTO_TAGS.find((candidate) => candidate === parts[1]);
    const action = PHOTO_GALLERY_ACTIONS.find((candidate) => candidate === parts[2]);
    const photoId = parts[3];

    if (tag === undefined || action === undefined || photoId === undefined || photoId === "")
        return Option.none();

    if (action !== "confirm")
        return parts.length === 4
            ? Option.some({ tag, action, photoId, etag: Option.none() })
            : Option.none();
    const etag = parts[4];

    if (parts.length !== 5 || etag === undefined || !CONFIRMABLE_ETAG_PATTERN.test(etag))
        return Option.none();

    return Option.some({ tag, action, photoId, etag: Option.some(etag) });
};

/** The interaction id embedded in a managed photo key, or `None`. */
export const photoIdFromKey = (tag: PhotoTag, key: string): Option.Option<string> => {
    const prefix = `${tag}/`;

    if (!key.startsWith(prefix) || !key.endsWith(".webp")) return Option.none();
    const id = key.slice(prefix.length, key.length - ".webp".length);

    return Option.exists(photoKey(tag, id), (candidate) => candidate === key)
        ? Option.some(id)
        : Option.none();
};

// === Gallery rendering =======================================================

/**
 * A fully rendered gallery message. `content` carries notices and the
 * empty-folder message; `embeds`/`components` are empty when there is nothing
 * to show (never a zero-option select).
 */
export interface GalleryPayload {
    readonly content: Option.Option<string>;
    readonly embeds: ReadonlyArray<Discord.RichEmbed>;
    readonly components: ReadonlyArray<Discord.ActionRowComponentForMessageRequest>;
}

const emptyGalleryPayload = (tag: PhotoTag): GalleryPayload => ({
    content: Option.some(`No ${tag} photos yet — use \`/photos upload\` to add some.`),
    embeds: [],
    components: [],
});

/**
 * Render the stateless gallery for one tag. Navigation is computed from the
 * fresh listing; `activeId` falls back to the first photo when it is gone
 * (the caller attaches a "gallery changed" notice).
 */
export const renderGallery = (
    tag: PhotoTag,
    photos: readonly Photo[],
    activeId: Option.Option<string>,
    notice: Option.Option<string>,
): GalleryPayload => {
    if (photos.length === 0) return emptyGalleryPayload(tag);

    const index = Option.match(activeId, {
        onNone: () => 0,
        onSome: (id) =>
            Math.max(
                0,
                photos.findIndex((photo) => Option.contains(photoIdFromKey(tag, photo.key), id)),
            ),
    });

    const active = photos[index];

    if (active === undefined) return emptyGalleryPayload(tag);
    const activeIdOption = photoIdFromKey(tag, active.key);

    if (Option.isNone(activeIdOption)) return emptyGalleryPayload(tag);
    const activeIdResolved = activeIdOption.value;

    const embed: Discord.RichEmbed = {
        image: { url: active.url },
        title: tag === "life" ? "Life photos" : "Cat photos",
        timestamp: active.uploadedAt,
        footer: { text: `${index + 1} / ${photos.length} — id ${activeIdResolved}` },
    };

    const blockStart = Math.floor(index / 25) * 25;
    const selectOptions: Discord.StringSelectOptionForRequest[] = [];

    for (let offset = 0; offset < 25 && blockStart + offset < photos.length; offset++) {
        const photo = photos[blockStart + offset];

        if (photo === undefined) continue;
        const id = photoIdFromKey(tag, photo.key);

        if (Option.isNone(id)) continue;

        const option: Discord.StringSelectOptionForRequest = {
            label: `#${blockStart + offset + 1} — ${photo.uploadedAt}`,
            value: id.value,
            default: id.value === activeIdResolved,
        };

        selectOptions.push(option);
    }

    const selectRow: Discord.ActionRowComponentForMessageRequest = {
        type: 1,
        components: [
            UI.select({
                custom_id: photosCustomId(tag, "select", activeIdResolved),
                options: selectOptions,
            }),
        ],
    };

    const navRow = UI.row([
        UI.button({
            custom_id: photosCustomId(tag, "prev", activeIdResolved),
            label: "Previous",
            style: 2,
            disabled: photos.length === 1,
        }),
        UI.button({
            custom_id: photosCustomId(tag, "next", activeIdResolved),
            label: "Next",
            style: 2,
            disabled: photos.length === 1,
        }),
        UI.button({
            custom_id: photosCustomId(tag, "delete", activeIdResolved),
            label: "Delete",
            style: 4,
        }),
    ]);

    return {
        content: notice,
        embeds: [embed],
        components: [selectRow, navRow],
    };
};

/** The explicit delete confirmation for one photo version; no storage effect. */
export const renderDeleteConfirmation = (
    tag: PhotoTag,
    photo: Photo,
    photoId: string,
    confirmId: string,
): GalleryPayload => ({
    content: Option.none(),
    embeds: [
        {
            image: { url: photo.url },
            title: `Delete this ${tag} photo?`,
            timestamp: photo.uploadedAt,
            footer: { text: `id ${photoId}` },
        },
    ],
    components: [
        UI.row([
            UI.button({
                custom_id: confirmId,
                label: "Confirm delete",
                style: 4,
            }),
            UI.button({
                custom_id: photosCustomId(tag, "cancel", photoId),
                label: "Cancel",
                style: 2,
            }),
        ]),
    ],
});

const toPatchPayload = (payload: GalleryPayload): Discord.IncomingWebhookUpdateRequestPartial => ({
    content: Option.getOrElse(payload.content, () => ""),
    embeds: payload.embeds,
    components: payload.components,
    allowed_mentions: { parse: [] },
});

/** Immediate ephemeral gallery message (type 4) — unused for deferred flows. */
export const galleryMessageResponse = (
    payload: GalleryPayload,
): Discord.CreateInteractionResponseRequest => ({
    type: Discord.InteractionCallbackTypes.CHANNEL_MESSAGE_WITH_SOURCE,
    data: {
        content: Option.getOrElse(payload.content, () => ""),
        embeds: payload.embeds,
        components: payload.components,
        flags: Discord.MessageFlags.Ephemeral,
        allowed_mentions: { parse: [] },
    },
});

// === Flows ===================================================================

interface Reporter {
    readonly rest: DiscordRestService;
    readonly clientId: string;
}

const patchGallery = (
    reporter: Reporter,
    interaction: Discord.APIInteraction,
    payload: GalleryPayload,
) =>
    reporter.rest.updateOriginalWebhookMessage(reporter.clientId, interaction.token, {
        payload: toPatchPayload(payload),
    });

/**
 * `/photos upload`: validate the attachment, ACK ephemerally, then queue the
 * download → normalize → R2 put job that reports the public URL.
 */
export const uploadPhotoFlow = Effect.fn("Photos.uploadFlow")(function* (
    interaction: Discord.APIInteraction,
    tag: PhotoTag,
    attachment: Discord.AttachmentResponse,
) {
    const config = yield* BotConfig;
    const photoClient = yield* BotPhotoClient;
    const normalizer = yield* ImageNormalizer;
    const client = yield* HttpClient.HttpClient;
    const rest = yield* DiscordREST;
    const reporter: Reporter = { rest, clientId: config.clientId };

    const url = parseAttachmentUrl(attachment.url);

    if (Option.isNone(url)) {
        return ephemeralResponse(
            "Attach an image hosted by Discord (cdn.discordapp.com or media.discordapp.net).",
        );
    }

    if (attachment.size > MAX_ATTACHMENT_BYTES) {
        return ephemeralResponse("Attachments must be 20 MiB or smaller.");
    }

    const interactionId = interaction.id;
    yield* queueJob(
        asJob(
            reporter,
            interaction,
            Effect.gen(function* () {
                const bytes = yield* downloadAttachment(client, url.value);
                const normalized = yield* normalizer.normalize(bytes);
                const key = yield* photoClient.putPhoto(tag, interactionId, normalized.bytes);
                const publicUrlOption = photoUrl(key, config.assetsHost);

                if (Option.isNone(publicUrlOption)) {
                    return yield* new AttachmentError({
                        message: "The configured assets host is invalid.",
                        cause: undefined,
                    });
                }

                const publicUrl = publicUrlOption.value;

                yield* patchGallery(reporter, interaction, {
                    content: Option.some(`Uploaded a ${tag} photo: ${publicUrl}`),
                    embeds: [{ image: { url: publicUrl } }],
                    components: [],
                });
            }),
        ),
    );

    return deferredEphemeralAck;
});

/**
 * `/photos browse`: ACK ephemerally, then queue a job that reads the fresh
 * listing and renders the gallery (or the explicit empty folder message).
 */
export const browsePhotosFlow = Effect.fn("Photos.browseFlow")(function* (
    interaction: Discord.APIInteraction,
    tag: PhotoTag,
) {
    const config = yield* BotConfig;
    const photoClient = yield* BotPhotoClient;
    const rest = yield* DiscordREST;
    const reporter: Reporter = { rest, clientId: config.clientId };

    yield* queueJob(
        asJob(
            reporter,
            interaction,
            Effect.gen(function* () {
                const photos = yield* photoClient.listPhotos(tag);
                yield* patchGallery(
                    reporter,
                    interaction,
                    renderGallery(tag, photos, Option.none(), Option.none()),
                );
            }),
        ),
    );

    return deferredEphemeralAck;
});

/**
 * Every `photos:` component: revalidate owner/guild, reread the fresh
 * listing, and act on the exact photo id in the custom id — never a position.
 */
export const handlePhotosComponent = Effect.gen(function* () {
    if (!(yield* authorizeOwner)) return ephemeralResponse(PRIVATE_BOT_MESSAGE);
    const interaction = yield* Interaction;
    const data = yield* MessageComponentData;
    const config = yield* BotConfig;
    const photoClient = yield* BotPhotoClient;
    const rest = yield* DiscordREST;
    const reporter: Reporter = { rest, clientId: config.clientId };

    const parsedOption = parsePhotosCustomId(data.custom_id);

    if (Option.isNone(parsedOption)) return ephemeralResponse("Unknown photo action.");
    const parsed = parsedOption.value;

    const chosenFromSelect =
        "values" in data ? Option.fromNullishOr(data.values[0]) : Option.none<string>();

    const tag = parsed.tag;

    const job = Effect.gen(function* () {
        const photos = yield* photoClient.listPhotos(tag);

        const indexOf = (photoId: string) =>
            photos.findIndex((photo) => Option.contains(photoIdFromKey(tag, photo.key), photoId));

        switch (parsed.action) {
            case "prev":
            case "next": {
                const delta = parsed.action === "prev" ? -1 : 1;
                const current = indexOf(parsed.photoId);

                if (photos.length === 0) {
                    yield* patchGallery(reporter, interaction, emptyGalleryPayload(tag));

                    return;
                }

                if (current === -1) {
                    yield* patchGallery(
                        reporter,
                        interaction,
                        renderGallery(
                            tag,
                            photos,
                            Option.none(),
                            Option.some("The gallery changed — showing the newest photo."),
                        ),
                    );

                    return;
                }

                const target = (current + photos.length + delta) % photos.length;

                const targetId = Option.fromNullishOr(photos[target]).pipe(
                    Option.flatMap((photo) => photoIdFromKey(tag, photo.key)),
                );

                yield* patchGallery(
                    reporter,
                    interaction,
                    renderGallery(tag, photos, targetId, Option.none()),
                );

                return;
            }

            case "select": {
                const chosen = Option.filter(chosenFromSelect, (id) => indexOf(id) !== -1);

                yield* patchGallery(
                    reporter,
                    interaction,
                    renderGallery(
                        tag,
                        photos,
                        chosen,
                        Option.isNone(chosen)
                            ? Option.some(
                                  "That photo is no longer in the gallery — showing the newest.",
                              )
                            : Option.none(),
                    ),
                );

                return;
            }

            case "delete": {
                const photo = photos[indexOf(parsed.photoId)];

                if (photo === undefined) {
                    yield* patchGallery(
                        reporter,
                        interaction,
                        renderGallery(
                            tag,
                            photos,
                            Option.none(),
                            Option.some("That photo was already deleted — showing the newest."),
                        ),
                    );

                    return;
                }

                const photoId = photoIdFromKey(tag, photo.key);

                const confirmId = Option.flatMap(photoId, (id) =>
                    photosConfirmCustomId(tag, id, photo.etag),
                );

                if (Option.isNone(photoId) || Option.isNone(confirmId)) {
                    return yield* new AttachmentError({
                        message: "Stored photo key or version is invalid.",
                        cause: undefined,
                    });
                }

                yield* patchGallery(
                    reporter,
                    interaction,
                    renderDeleteConfirmation(tag, photo, photoId.value, confirmId.value),
                );

                return;
            }

            case "confirm": {
                if (photoKey(tag, parsed.photoId) === null) {
                    yield* patchGallery(
                        reporter,
                        interaction,
                        renderGallery(
                            tag,
                            photos,
                            Option.none(),
                            Option.some("That photo was already deleted — showing the newest."),
                        ),
                    );

                    return;
                }

                const confirmed = photos[indexOf(parsed.photoId)];

                if (confirmed === undefined) {
                    yield* patchGallery(
                        reporter,
                        interaction,
                        renderGallery(
                            tag,
                            photos,
                            Option.none(),
                            Option.some("Already deleted — showing the newest photo."),
                        ),
                    );

                    return;
                }

                if (Option.isNone(parsed.etag) || confirmed.etag !== parsed.etag.value) {
                    yield* patchGallery(
                        reporter,
                        interaction,
                        renderGallery(
                            tag,
                            photos,
                            Option.some(parsed.photoId),
                            Option.some(
                                "That photo changed after you chose it — nothing was deleted.",
                            ),
                        ),
                    );

                    return;
                }

                yield* photoClient.deletePhoto(tag, parsed.photoId, parsed.etag.value);
                const remaining = yield* photoClient.listPhotos(tag);
                yield* patchGallery(
                    reporter,
                    interaction,
                    renderGallery(tag, remaining, Option.none(), Option.none()),
                );

                return;
            }

            case "cancel": {
                yield* patchGallery(
                    reporter,
                    interaction,
                    renderGallery(
                        tag,
                        photos,
                        indexOf(parsed.photoId) === -1
                            ? Option.none()
                            : Option.some(parsed.photoId),
                        Option.none(),
                    ),
                );

                return;
            }
        }
    });

    // Failures fall through to `asJob`, which reports them by editing the
    // deferred response — a silent gallery is never left behind.
    yield* queueJob(asJob(reporter, interaction, job));

    return deferredComponentAck;
});
