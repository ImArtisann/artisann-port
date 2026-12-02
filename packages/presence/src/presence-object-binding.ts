import {
    PRESENCE_OBJECT_NAME,
    type PresenceNamespace,
    type PresencePort,
} from "./presence-service.ts";

/**
 * One wrap of the native namespace at the composition root. Each call resolves a fresh
 * stub, because a stub that saw an exception may stay broken.
 */
export function presenceObjectBinding(namespace: PresenceNamespace): PresencePort {
    const object = () => namespace.get(namespace.idFromName(PRESENCE_OBJECT_NAME));

    return {
        getSnapshot: () => object().getSnapshot(),
        publishSnapshot: (snapshot) => object().publishSnapshot(snapshot),
        openSocket: (request) => object().fetch(request),
    };
}
