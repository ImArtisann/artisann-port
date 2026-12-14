import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { PhotoOperationConflict } from "./photo-operation.rejection.ts";
import { ManagedPhotoKey, PhotoGeneration, PhotoOperationId } from "./photo-operation.ts";

/** The R2 call whose result the owner could not observe. */
export const PhotoUncertaintyStage = Schema.Literals(["r2-upload", "r2-delete"]);

export type PhotoUncertaintyStage = typeof PhotoUncertaintyStage.Type;

export class PhotoOperationUncertain extends Domain.Event("PhotoOperationUncertain", {
    operationId: PhotoOperationId,
    stage: PhotoUncertaintyStage,
}) {}

export class RecordPhotoUncertainty extends Domain.Command("RecordPhotoUncertainty", {
    input: {
        key: ManagedPhotoKey,
        operationId: PhotoOperationId,
        generation: PhotoGeneration,
        stage: PhotoUncertaintyStage,
    },
    events: [PhotoOperationUncertain],
    rejects: [PhotoOperationConflict],
}) {}
