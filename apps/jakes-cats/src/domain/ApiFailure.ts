import * as Schema from "effect/Schema";
import { isServerFailureMessage } from "./Contracts.ts";

/**
 * A Cats API call that failed. `status` is the HTTP status, or 0 when no response arrived or its
 * body didn't decode. `message` is an approved server phrase or a fixed fallback, never a cause.
 */
export class CatsApiFailure extends Schema.TaggedError<
    CatsApiFailure,
    { readonly brand: unique symbol }
>()("CatsApiFailure", {
    status: Schema.Finite,
    message: Schema.String,
}) {}

/** Whether the server may have stored the write anyway: no response, or a 5xx. */
export const isUncertain = (failure: CatsApiFailure) =>
    failure.status === 0 || failure.status >= 500;

/** Copy for a heart or a comment the server refused. */
const RATE_LIMIT_TOAST = "Slow down, tiger.";

const FAILURE_TOAST = "Cats are napping — try again.";

const isRateLimited = (error: Error): boolean => /rate limit|429|too many/iu.test(error.message);

/**
 * Message to surface for a rejected server call: the fixed rate-limit phrase, otherwise the
 * server's own phrase when it is one this site approves, otherwise a generic cat-flavoured
 * fallback. Approved phrases are matched as text, so a framework, transport, or validator message
 * stays hidden.
 */
export const failureMessage = (error: Error): string => {
    if (isRateLimited(error)) return RATE_LIMIT_TOAST;

    return isServerFailureMessage(error.message) ? error.message : FAILURE_TOAST;
};
