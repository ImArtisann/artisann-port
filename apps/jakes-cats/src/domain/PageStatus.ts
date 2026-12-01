import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";

/**
 * What the shown page shows: its data, the 404 for a photo the backend doesn't have, or the
 * failure panel. The Worker answers with the matching status: 200, 404 or 503.
 */
export const PageStatus = Schema.Literals(["Loading", "Shown", "Missing", "Failed"]);

export type PageStatus = typeof PageStatus.Type;

/** A settled page Query shows its data, or the failure panel when the load failed. */
export const settledStatus = (result: AsyncResult.AsyncResult<unknown, unknown>): PageStatus =>
    AsyncResult.isSuccess(result) ? "Shown" : "Failed";
