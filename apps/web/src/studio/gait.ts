const hip = 18;

const tailRoot = 29;

const reach = 9;

const tau = 2 * Math.PI;

// Each planted foot travels back by twice its reach during half a cycle.
export const stride = 4 * reach * 0.91;

/** Move the solid voxels, not their screen pixels. Overlapping legs then use
 * the same visibility pass as the body, even when viewed end-on. */
export function strideOffsets(
    phase: number,
    width: number,
    depth: number,
    height: number,
    pitchWidth: number,
) {
    const area = pitchWidth * depth;
    const offsets = new Int32Array(4 * hip + height);
    const travel = new Int8Array(4 * hip);

    for (let leg = 0; leg < 4; leg++) {
        const fore = leg >= 2;
        const right = leg % 2 === 1;
        const beat = (phase + (right ? 0.5 : 0) + (fore ? 0 : 0.4)) % 1;
        const sweep = beat < 0.5 ? 1 - 4 * beat : Math.cos(tau * beat);
        const lift = beat < 0.5 ? 0 : -4 * Math.sin(tau * beat);
        const forward = reach * sweep + (fore === right ? -6 : 6);

        for (let z = 0; z < hip; z++) {
            const weight = Math.min(1, (hip - z) / 15);
            travel[leg * hip + z] = Math.round(forward * weight);
            offsets[leg * hip + z] = Math.round(lift * weight) * area;
        }
    }

    for (let z = tailRoot; z < height; z++) {
        const bend = (z - tailRoot) / (height - tailRoot);
        const sway = 5 * bend * Math.sin(tau * phase - 2 * bend);
        const curl = 3 * bend * (1 + Math.cos(tau * phase - bend));
        offsets[4 * hip + z] = Math.round(sway) + Math.round(curl) * pitchWidth;
    }

    return (x: number, y: number, z: number) => {
        if (z >= hip) {
            return y < 20 && z >= tailRoot ? offsets[4 * hip + z] : 0;
        }

        // The four-view hull duplicates each profile paw on both flanks.
        const fromNose = depth - y;
        const fore = fromNose < 44;
        const right = x > width / 2;
        const split = fore ? 29 + Math.min(4, z * 0.4) : 58 + Math.min(z, 20 - z) * 0.3;

        if (fromNose < split !== (fore === right)) {
            return undefined;
        }

        const leg = (fore ? 2 : 0) + (right ? 1 : 0);

        const joint = leg * hip + z;
        const dy = travel[joint] ?? 0;

        // A row beyond the footprint would wrap into the neighbouring Z slice.
        if (y + dy < 0 || y + dy >= depth) {
            return undefined;
        }

        return (offsets[joint] ?? 0) + dy * pitchWidth;
    };
}
