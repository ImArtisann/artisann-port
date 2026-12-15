/**
 * The stateless photo gallery and the upload and browse flows.
 *
 * Gallery interactions are stateless: every action re-reads the authoritative
 * listing from storage and renders from scratch, so buttons survive restarts
 * and a stale selection can never delete the wrong object.
 */
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { DiscordREST } from "dfx";
import { Interaction, MessageComponentData } from "dfx/Interactions/index";
import { UI } from "dfx";
import * as Discord from "dfx/types";
import { PhotoId, photoKey, PhotoTag, photoUrl } from "@artisann-port/presence/photos";
import type { Photo } from "@artisann-port/presence/photos";
import { BotConfig } from "./config.ts";
import { BotPhotoClient, type BotPhotoClientService } from "./photo-client.ts";
import type { BotStorageError } from "./portfolio-client.ts";
import {
    authorizeOwner,
    deferredComponentAck,
    deferredEphemeralAck,
    ephemeralResponse,
    PRIVATE_BOT_MESSAGE,
    queueReportedJob,
} from "./interaction-jobs.ts";
import {
    AttachmentError,
    downloadAttachment,
    ImageNormalizer,
    MAX_ATTACHMENT_BYTES,
    parseAttachmentUrl,
} from "./photo-image.ts";

// === Gallery custom ids: `photos:<tag>:<action>:<photoId>[:<etag>]` ==========
// Only `confirm` carries the ETag the owner saw, and it always does.

/** Every gallery action except `confirm`, which also carries the listed ETag. */
const BrowseAction = Schema.Literals(["prev", "next", "select", "delete", "cancel"]);

type BrowseAction = typeof BrowseAction.Type;

/** R2 ETags are hex, with a `-<parts>` suffix for multipart objects; bounded to fit 100 chars. */
const ConfirmableEtag = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9-]{1,48}$/u)).pipe(
    Schema.brand("Discord.ConfirmableEtag"),
);

export const photosCustomId = (tag: PhotoTag, action: BrowseAction, photoId: PhotoId): string =>
    `photos:${tag}:${action}:${photoId}`;

const BrowseRequest = Schema.Struct({ action: BrowseAction, tag: PhotoTag, photoId: PhotoId });

const ConfirmRequest = Schema.Struct({
    action: Schema.Literal("confirm"),
    tag: PhotoTag,
    photoId: PhotoId,
    etag: ConfirmableEtag,
});

type ConfirmRequest = typeof ConfirmRequest.Type;

export type ParsedPhotosCustomId = typeof BrowseRequest.Type | ConfirmRequest;

/** `photos:<tag>:<action>:<photoId>` for every action but `confirm`. */
const BrowseCustomId = Schema.TemplateLiteralParser([
    "photos:",
    PhotoTag,
    ":",
    BrowseAction,
    ":",
    PhotoId,
]).pipe(
    Schema.decodeTo(
        Schema.toType(BrowseRequest),
        SchemaTransformation.transform({
            decode: ([, tag, , action, , photoId]) => ({ action, tag, photoId }),
            encode: ({ action, tag, photoId }) =>
                ["photos:", tag, ":", action, ":", photoId] as const,
        }),
    ),
);

/** `photos:<tag>:confirm:<photoId>:<etag>`, carrying the version the owner saw. */
const ConfirmCustomId = Schema.TemplateLiteralParser([
    "photos:",
    PhotoTag,
    ":confirm:",
    PhotoId,
    ":",
    ConfirmableEtag,
]).pipe(
    Schema.decodeTo(
        Schema.toType(ConfirmRequest),
        SchemaTransformation.transform({
            decode: ([, tag, , photoId, , etag]) => ({
                action: "confirm" as const,
                tag,
                photoId,
                etag,
            }),
            encode: ({ tag, photoId, etag }) =>
                ["photos:", tag, ":confirm:", photoId, ":", etag] as const,
        }),
    ),
);

/**
 * The full gallery grammar within Discord's 100-character custom-id limit. A
 * decoding failure means the caller answers with a validation response.
 */
export const PhotosCustomId = Schema.String.check(Schema.isMaxLength(100)).pipe(
    Schema.decodeTo(Schema.Union([ConfirmCustomId, BrowseCustomId])),
);

/** The interaction id embedded in a managed photo key, or `None`. */
export const photoIdFromKey = (tag: PhotoTag, key: string): Option.Option<PhotoId> => {
    const prefix = `${tag}/`;

    if (!key.startsWith(prefix) || !key.endsWith(".webp")) return Option.none();

    return Option.filter(
        Schema.decodeOption(PhotoId)(key.slice(prefix.length, key.length - ".webp".length)),
        (photoId) => photoKey(tag, photoId) === key,
    );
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

/** One tag's photos as storage listed them, newest first; every render starts from one. */
export interface GalleryListing {
    readonly tag: PhotoTag;
    readonly photos: readonly Photo[];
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
    { tag, photos }: GalleryListing,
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
    photo: Photo,
    request: ConfirmRequest,
): GalleryPayload => ({
    content: Option.none(),
    embeds: [
        {
            image: { url: photo.url },
            title: `Delete this ${request.tag} photo?`,
            timestamp: photo.uploadedAt,
            footer: { text: `id ${request.photoId}` },
        },
    ],
    components: [
        UI.row([
            UI.button({
                // Carries the exact listed version the owner is shown.
                custom_id: `photos:${request.tag}:confirm:${request.photoId}:${request.etag}`,
                label: "Confirm delete",
                style: 4,
            }),
            UI.button({
                custom_id: photosCustomId(request.tag, "cancel", request.photoId),
                label: "Cancel",
                style: 2,
            }),
        ]),
    ],
});

// === Flows ===================================================================

/**
 * The gallery edit for one interaction's deferred response, bound to that
 * interaction's token so a queued job can report after the ACK.
 */
const galleryPatcherFor = (interaction: Discord.APIInteraction) =>
    Effect.gen(function* () {
        const rest = yield* DiscordREST;
        const config = yield* BotConfig;

        return (payload: GalleryPayload) =>
            rest.updateOriginalWebhookMessage(config.clientId, interaction.token, {
                payload: {
                    content: Option.getOrElse(payload.content, () => ""),
                    embeds: payload.embeds,
                    components: payload.components,
                    allowed_mentions: { parse: [] },
                },
            });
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
    const patchGallery = yield* galleryPatcherFor(interaction);

    const url = parseAttachmentUrl(attachment.url);

    if (Option.isNone(url)) {
        return ephemeralResponse(
            "Attach an image hosted by Discord (cdn.discordapp.com or media.discordapp.net).",
        );
    }

    if (attachment.size > MAX_ATTACHMENT_BYTES) {
        return ephemeralResponse("Attachments must be 20 MiB or smaller.");
    }

    // The interaction id names the stored photo, so it must decode as one.
    const photoId = Schema.decodeOption(PhotoId)(interaction.id);

    if (Option.isNone(photoId)) return ephemeralResponse("This upload could not be identified.");

    yield* queueReportedJob(
        interaction,
        Effect.gen(function* () {
            const bytes = yield* downloadAttachment(client, url.value);
            const normalized = yield* normalizer.normalize(bytes);
            const key = yield* photoClient.putPhoto(tag, photoId.value, normalized.bytes);
            const publicUrlOption = photoUrl(key, config.assetsHost);

            if (Option.isNone(publicUrlOption)) {
                return yield* new AttachmentError({
                    message: "The configured assets host is invalid.",
                    cause: undefined,
                });
            }

            const publicUrl = publicUrlOption.value;

            yield* patchGallery({
                content: Option.some(`Uploaded a ${tag} photo: ${publicUrl}`),
                embeds: [{ image: { url: publicUrl } }],
                components: [],
            });
        }),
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
    const photoClient = yield* BotPhotoClient;
    const patchGallery = yield* galleryPatcherFor(interaction);

    yield* queueReportedJob(
        interaction,
        Effect.gen(function* () {
            const listing: GalleryListing = { tag, photos: yield* photoClient.listPhotos(tag) };
            yield* patchGallery(renderGallery(listing, Option.none(), Option.none()));
        }),
    );

    return deferredEphemeralAck;
});

const galleryIndexOf = ({ tag, photos }: GalleryListing, photoId: PhotoId) =>
    photos.findIndex((photo) => Option.contains(photoIdFromKey(tag, photo.key), photoId));

/** `prev`/`next`: step from the shown photo, wrapping; a vanished photo resets to the newest. */
const stepGallery = (listing: GalleryListing, photoId: PhotoId, delta: number): GalleryPayload => {
    const { tag, photos } = listing;

    if (photos.length === 0) return emptyGalleryPayload(tag);
    const current = galleryIndexOf(listing, photoId);

    if (current === -1)
        return renderGallery(
            listing,
            Option.none(),
            Option.some("The gallery changed — showing the newest photo."),
        );
    const target = (current + photos.length + delta) % photos.length;

    const targetId = Option.fromNullishOr(photos[target]).pipe(
        Option.flatMap((photo) => photoIdFromKey(tag, photo.key)),
    );

    return renderGallery(listing, targetId, Option.none());
};

const selectFromGallery = (
    listing: GalleryListing,
    chosenFromSelect: Option.Option<PhotoId>,
): GalleryPayload => {
    const chosen = Option.filter(chosenFromSelect, (id) => galleryIndexOf(listing, id) !== -1);

    return renderGallery(
        listing,
        chosen,
        Option.isNone(chosen)
            ? Option.some("That photo is no longer in the gallery — showing the newest.")
            : Option.none(),
    );
};

/** `delete`: ask for confirmation, carrying the listed ETag in the confirm button. */
const deletionPrompt = Effect.fn("Photos.deletionPrompt")(function* (
    listing: GalleryListing,
    photoId: PhotoId,
) {
    const tag = listing.tag;
    const photo = listing.photos[galleryIndexOf(listing, photoId)];

    if (photo === undefined)
        return renderGallery(
            listing,
            Option.none(),
            Option.some("That photo was already deleted — showing the newest."),
        );
    const listedId = photoIdFromKey(tag, photo.key);
    const etag = Schema.decodeOption(ConfirmableEtag)(photo.etag);

    if (Option.isNone(listedId) || Option.isNone(etag)) {
        return yield* new AttachmentError({
            message: "Stored photo key or version is invalid.",
            cause: undefined,
        });
    }

    return renderDeleteConfirmation(photo, {
        action: "confirm",
        tag,
        photoId: listedId.value,
        etag: etag.value,
    });
});

/** `confirm`: delete only the exact version the owner saw, then render the fresh listing. */
const deleteConfirmedPhoto = Effect.fn("Photos.deleteConfirmed")(function* (
    photoClient: BotPhotoClientService,
    parsed: ConfirmRequest,
    listing: GalleryListing,
) {
    const confirmed = listing.photos[galleryIndexOf(listing, parsed.photoId)];

    if (confirmed === undefined)
        return renderGallery(
            listing,
            Option.none(),
            Option.some("Already deleted — showing the newest photo."),
        );

    if (confirmed.etag !== parsed.etag)
        return renderGallery(
            listing,
            Option.some(parsed.photoId),
            Option.some("That photo changed after you chose it — nothing was deleted."),
        );

    yield* photoClient.deletePhoto(parsed);

    const remaining: GalleryListing = {
        tag: listing.tag,
        photos: yield* photoClient.listPhotos(listing.tag),
    };

    return renderGallery(remaining, Option.none(), Option.none());
});

const galleryAfterAction = (
    photoClient: BotPhotoClientService,
    parsed: ParsedPhotosCustomId,
    chosenFromSelect: Option.Option<PhotoId>,
    listing: GalleryListing,
): Effect.Effect<GalleryPayload, AttachmentError | BotStorageError> => {
    switch (parsed.action) {
        case "prev":
            return Effect.succeed(stepGallery(listing, parsed.photoId, -1));
        case "next":
            return Effect.succeed(stepGallery(listing, parsed.photoId, 1));
        case "select":
            return Effect.succeed(selectFromGallery(listing, chosenFromSelect));
        case "delete":
            return deletionPrompt(listing, parsed.photoId);
        case "confirm":
            return deleteConfirmedPhoto(photoClient, parsed, listing);
        case "cancel":
            return Effect.succeed(
                renderGallery(
                    listing,
                    galleryIndexOf(listing, parsed.photoId) === -1
                        ? Option.none()
                        : Option.some(parsed.photoId),
                    Option.none(),
                ),
            );
    }
};

/**
 * Every `photos:` component: revalidate owner/guild, reread the fresh
 * listing, and act on the exact photo id in the custom id — never a position.
 */
export const handlePhotosComponent = Effect.gen(function* () {
    if (!(yield* authorizeOwner)) return ephemeralResponse(PRIVATE_BOT_MESSAGE);
    const interaction = yield* Interaction;
    const data = yield* MessageComponentData;
    const photoClient = yield* BotPhotoClient;
    const patchGallery = yield* galleryPatcherFor(interaction);

    const decoded = yield* Effect.result(Schema.decodeEffect(PhotosCustomId)(data.custom_id));

    if (Result.isFailure(decoded)) return ephemeralResponse("Unknown photo action.");
    const parsed = decoded.success;

    const chosenFromSelect =
        "values" in data
            ? Option.flatMap(Option.fromNullishOr(data.values[0]), (value) =>
                  Schema.decodeOption(PhotoId)(value),
              )
            : Option.none<PhotoId>();

    const job = Effect.gen(function* () {
        const listing: GalleryListing = {
            tag: parsed.tag,
            photos: yield* photoClient.listPhotos(parsed.tag),
        };

        const payload = yield* galleryAfterAction(photoClient, parsed, chosenFromSelect, listing);
        yield* patchGallery(payload);
    });

    // Failures fall through to `queueReportedJob`, which reports them by editing the
    // deferred response — a silent gallery is never left behind.
    yield* queueReportedJob(interaction, job);

    return deferredComponentAck;
});
