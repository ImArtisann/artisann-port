import { describe, expect, it } from "vite-plus/test";
import * as Option from "effect/Option";
import {
    durableObjectStorage,
    type NativeDurableObjectStorage,
} from "../src/durable-object-storage.ts";

const LIST_OPTIONS = { prefix: "rejected:", startAfter: "rejected:a", limit: 2 };

/** A native storage double that records every call the adapter makes. */
function adaptedDouble() {
    const values = new Map<string, unknown>([["present", { id: "a", decision: "rejected" }]]);
    const listed = new Map<string, unknown>([["rejected:b", { id: "b", decision: "rejected" }]]);
    const calls: unknown[][] = [];
    let alarm = Option.none<number>();

    const operations = {
        get: (key: string) => {
            calls.push(["get", key]);

            return Promise.resolve(values.get(key));
        },
        put: <T>(key: string, value: T) => {
            calls.push(["put", key, value]);
            values.set(key, value);

            return Promise.resolve();
        },
        delete: (key: string) => {
            calls.push(["delete", key]);

            return Promise.resolve(values.delete(key));
        },
        list: (options: typeof LIST_OPTIONS) => {
            calls.push(["list", options]);

            return Promise.resolve(listed);
        },
        setAlarm: (scheduledTime: number | Date) => {
            calls.push(["setAlarm", scheduledTime]);
            alarm = Option.some(Number(scheduledTime));

            return Promise.resolve();
        },
        getAlarm: () => {
            calls.push(["getAlarm"]);

            return Promise.resolve(Option.getOrNull(alarm));
        },
    };

    const native = {
        ...operations,
        transaction: <A>(closure: (transaction: typeof operations) => Promise<A>) => {
            calls.push(["transaction"]);

            return closure(operations);
        },
    };

    // SAFETY: the adapter calls only the single-key `get`/`put`/`delete` overloads,
    // `list(options)`, `getAlarm()`, `setAlarm(time)` and `transaction(closure)`, which
    // are exactly the ones this double implements.
    const storage = durableObjectStorage(native as NativeDurableObjectStorage);

    return { storage, calls, listed };
}

describe("native Durable Object storage adapter", () => {
    it("turns missing keys and alarms into None and passes every call through", async () => {
        const { storage, calls, listed } = adaptedDouble();

        expect(await storage.get("missing")).toEqual(Option.none());
        expect(await storage.get("present")).toEqual(
            Option.some({ id: "a", decision: "rejected" }),
        );
        expect(await storage.getAlarm()).toEqual(Option.none());
        await storage.setAlarm(1_000);
        expect(await storage.getAlarm()).toEqual(Option.some(1_000));
        await storage.put("written", { revision: 2 });
        expect(await storage.delete("written")).toBe(true);
        expect(await storage.list(LIST_OPTIONS)).toBe(listed);

        expect(calls).toEqual([
            ["get", "missing"],
            ["get", "present"],
            ["getAlarm"],
            ["setAlarm", 1_000],
            ["getAlarm"],
            ["put", "written", { revision: 2 }],
            ["delete", "written"],
            ["list", LIST_OPTIONS],
        ]);
    });

    it("wraps the transaction storage the same way", async () => {
        const { storage, calls } = adaptedDouble();

        const seen = await storage.transaction(async (transaction) => {
            await transaction.put("inside", "value");

            return [await transaction.get("inside"), await transaction.get("absent")];
        });

        expect(seen).toEqual([Option.some("value"), Option.none()]);
        expect(calls).toEqual([
            ["transaction"],
            ["put", "inside", "value"],
            ["get", "inside"],
            ["get", "absent"],
        ]);
    });
});
