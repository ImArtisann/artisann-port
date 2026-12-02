import * as Schema from "effect/Schema";
import { ContentWriterErrorKind } from "./content-writer.ts";

export class WriterUnauthorized extends Schema.TaggedError<
    WriterUnauthorized,
    { readonly brand: unique symbol }
>()("WriterUnauthorized", {}) {}

export class ApiUnavailable extends Schema.TaggedError<
    ApiUnavailable,
    { readonly brand: unique symbol }
>()("ApiUnavailable", {
    operation: Schema.String,
}) {}

export class ContentWriteError extends Schema.TaggedError<
    ContentWriteError,
    { readonly brand: unique symbol }
>()("ContentWriteError", { kind: ContentWriterErrorKind }) {}

export class PhotoWriteError extends Schema.TaggedError<
    PhotoWriteError,
    { readonly brand: unique symbol }
>()("PhotoWriteError", {
    reason: Schema.Literals(["InvalidKey", "InvalidImage", "TooLarge"]),
}) {}

export class NoteSubmissionError extends Schema.TaggedError<
    NoteSubmissionError,
    { readonly brand: unique symbol }
>()("NoteSubmissionError", {
    reason: Schema.Literals(["invalid", "forbidden", "throttled", "unavailable"]),
}) {}
