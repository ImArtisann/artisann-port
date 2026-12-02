import type { DurableObjectStorage, DurableObjectTransaction } from "@cloudflare/workers-types";
import * as Option from "effect/Option";
import type { DurableObjectStorageLike, DurableObjectTransactionLike } from "./content-writer.ts";

type NativeTransaction = Pick<
    DurableObjectTransaction,
    "get" | "put" | "delete" | "list" | "setAlarm" | "getAlarm"
>;

function durableObjectTransaction(native: NativeTransaction): DurableObjectTransactionLike {
    return {
        get: <T>(key: string) => native.get<T>(key).then(Option.fromUndefinedOr),
        put: (key, value) => native.put(key, value),
        delete: (key) => native.delete(key),
        list: <T>(options: Parameters<DurableObjectTransactionLike["list"]>[0]) =>
            native.list<T>(options),
        setAlarm: (scheduledTime) => native.setAlarm(scheduledTime),
        getAlarm: () => native.getAlarm().then(Option.fromNullOr),
    };
}

/** The native storage methods the adapter calls. */
export type NativeDurableObjectStorage = NativeTransaction &
    Pick<DurableObjectStorage, "transaction">;

/**
 * Wrap native Durable Object storage once, in the Durable Object constructor.
 * Calls, arguments and transactions pass through unchanged; only a missing key
 * (`undefined`) or alarm (`null`) becomes `None`.
 */
export function durableObjectStorage(native: NativeDurableObjectStorage): DurableObjectStorageLike {
    return {
        ...durableObjectTransaction(native),
        transaction: (callback) =>
            native.transaction((transaction) => callback(durableObjectTransaction(transaction))),
    };
}
