// Registration in native art pixels, after sampling the Pencil exports.
// A silhouette alone pairs every caster, post or opening with every other one
// at the same height. These masks disambiguate those overlaps, not the artwork.
export const Surface = {
    empty: 0,
    hull: 1,
    covered: 2,
    front: 3,
    backrest: 4,
    carpet: 5,
    basket: 6,
    head: 7,
    shirt: 8,
    frame: 9,
} as const;

export type Surface = (typeof Surface)[keyof typeof Surface];

export type Mask = (x: number, y: number, row: number, z: number) => Surface;

function wheelbase(x: number, y: number, z: number) {
    const radius = Math.hypot(x, y);

    if (radius > 55) {
        return Surface.empty;
    }

    if (x < 5 && Math.abs(y) < 5 && z > 8) {
        return Surface.covered;
    }

    // Fold the two symmetric pairs onto the right half. The front view gives
    // the spoke endpoints' x coordinates; the profile supplies their depths.
    const distance =
        y < -2 ? Math.abs(40 * x + 28 * y) / 49 : y > x ? x : Math.abs(15 * x - 47 * y) / 49;

    const caster = radius > 43 && z < 16;
    const spoke = Math.abs(z - (23 - radius * 0.21)) < 4;

    return distance < 4.7 && (caster || spoke) ? Surface.covered : Surface.empty;
}

const aeron: Mask = (x, y, row, z) => {
    const lateral = Math.abs(x - 53.5);

    if (z < 27) {
        return wheelbase(lateral, y - 55, z);
    }

    if (row < 80) {
        if (lateral >= 39 && row > 47) {
            return y >= 30 ? Surface.hull : Surface.empty;
        }

        return y <= Math.min(32, 18 + row * 0.32) ? Surface.backrest : Surface.empty;
    }

    if (row >= 94 && row <= 109 && lateral > 21 && y > 43 && y < 63) {
        return Surface.empty;
    }

    return Surface.hull;
};

// The working forearms are separate stacks. Keep the chair pads below them.
function torsoAndPads(lateral: number, y: number, row: number) {
    if (y > 69) return Surface.empty;

    if (lateral >= 30) {
        return row >= 115 && y >= 37 && lateral >= 39 ? Surface.covered : Surface.empty;
    }

    return y < 62 ? Surface.shirt : Surface.empty;
}

function seatBack(lateral: number, row: number) {
    const backWidth = Math.min(39, 40 - (row - 70) * 0.18);

    return row >= 64 && lateral <= backWidth ? Surface.frame : Surface.empty;
}

const seated: Mask = (x, y, row, z) => {
    const lateral = Math.abs(x - 53.5);

    if (row < 39) {
        return Surface.head;
    }

    if (row >= 149 && y >= 94) {
        return lateral >= 8 && lateral < 33 ? Surface.hull : Surface.empty;
    }

    if (z < 27) {
        return wheelbase(lateral, y - 51, z);
    }

    if (row >= 151) {
        return y <= 77 ? Surface.covered : Surface.empty;
    }

    if (y < 24 && row < 141) {
        return seatBack(lateral, row);
    }

    if (row < 91 && lateral > 14) {
        return Surface.shirt;
    }

    return row >= 91 && row < 130 ? torsoAndPads(lateral, y, row) : Surface.hull;
};

function upperPerch(x: number, y: number, row: number) {
    if (row < 66) {
        return x >= 64 && x <= 76 ? Surface.covered : Surface.empty;
    }

    if (x >= 66) return Surface.carpet;

    const radius = 24 - Math.max(0, row - 75) ** 2 / 12;

    return row >= 71 && row < 90 && Math.hypot(x - 23.5, y - 38) < radius
        ? Surface.basket
        : Surface.empty;
}

function lowerPerch(x: number, y: number, row: number) {
    if (x >= 91 && y >= 59) return Surface.covered;

    if (row >= 120 && row <= 124 && y < 33) return Surface.carpet;

    if (row < 120 && x >= 67 && x <= 78 && y >= 8 && y <= 19) return Surface.covered;

    if (row >= 135 && row < 173 && x >= 59 && y <= 48) return Surface.carpet;

    return Surface.empty;
}

function ramp(x: number, y: number, row: number) {
    return x >= 36 && x <= 64 && Math.abs(54 + (row - 178) * 0.45 - y) < 4;
}

const tree: Mask = (x, y, row) => {
    if (row < 16) {
        return Surface.hull;
    }

    if (row >= 220 || (row >= 173 && row < 178)) {
        return Surface.carpet;
    }

    const post = (x >= 38 && x <= 49) || (x >= 89 && x <= 100);

    if (post && y >= 8 && y <= 19) {
        return row >= 178 ? Surface.frame : Surface.front;
    }

    if (row <= 105) return upperPerch(x, y, row);

    if (row >= 178 && ramp(x, y, row)) return Surface.front;

    return lowerPerch(x, y, row);
};

export const furnitureMasks = { Aeron: aeron, "Jake-working": seated, "Cat-Tree": tree };
