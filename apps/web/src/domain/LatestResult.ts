import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

/** The newest Success a query holds: its result, or the one a failed refresh kept. */
export const latestSuccess = <A, E>(
    result: AsyncResult.AsyncResult<A, E>,
): Option.Option<AsyncResult.Success<A, E>> => {
    if (AsyncResult.isSuccess(result)) return Option.some(result);

    return AsyncResult.isFailure(result) ? result.previousSuccess : Option.none();
};

/** The last value a query fetched, kept through a failed refresh. */
export const latestValue = <A, E>(result: AsyncResult.AsyncResult<A, E>): Option.Option<A> =>
    Option.map(latestSuccess(result), (success) => success.value);
