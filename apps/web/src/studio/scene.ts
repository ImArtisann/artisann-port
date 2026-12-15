import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import * as Predicate from "effect/Predicate";
import { sprite, type SpriteFile } from "./sprites.ts";

export const View = Schema.Literals([
    "portfolio",
    "music",
    "cork",
    "domains",
    "shelf",
    "lab",
    "desk",
    "vinyl",
]);

export type View = typeof View.Type;

export const width = 1492;

export const height = 1287;

export const openingElevation = 30;

export const labels: Record<View, string> = {
    portfolio: "Portfolio",
    music: "YouTube Music",
    cork: "Visitor notes",
    domains: "Domains",
    shelf: "Bookshelf",
    lab: "Home lab",
    desk: "Desk setup",
    vinyl: "Vinyl collection",
};

// Pencil's back corner is (754, 540). At the opening angle a point projects to
// (754 + x + y, 540 + (y - x) / 2 - z). The desk runs along x, the lab along y.
export const at = (x: number, y: number, z: number, heading = 0) =>
    `translate3d(${x}px,${y}px,${z}px) rotateZ(${heading}deg)`;

// Keep the pieces of a furnishing together in the depth order. Small offsets
// sort the pieces within it (legs, tabletop, then objects resting on top).
export function depth(x: number, y: number, tier = 0, dx = 0, dy = 0) {
    return `calc(${2000000 + tier} + var(--sin) * ${x * 2048 + dx} + var(--cos) * ${y * 2048 + dy})`;
}

const upright = " rotateX(-90deg)";

const slope = (Math.atan(0.5) * 180) / Math.PI;

const room = "Studio-wall-vinyl.webp";

// The Acer monitor's front face, where the cover of the song Jake is playing shows.
const musicScreen = "Studio-Music.webp";

// Depth tiers within a furnishing, by height above its tabletop.
export const tiers = { below: 0, flush: 500, raised: 550, resting: 1000 } as const;

/** A piece of furniture that groups its planes and fixtures in the depth order. */
export interface Furnishing {
    readonly view: View;
    readonly x: number;
    readonly y: number;
    readonly tableHeight: number;
}

export const furnishings = {
    shelf: { view: "shelf", x: -426, y: 22, tableHeight: 305 },
    desk: { view: "desk", x: -174, y: 62, tableHeight: 134 },
    lab: { view: "lab", x: -43, y: 573, tableHeight: 152 },
} as const satisfies Record<string, Furnishing>;

type WallSide = "left" | "right";

// How far a wall piece stands off the wall: the wall itself, art hung on it, or a pin in the board.
const insets = { wall: 0, hung: 1, pinned: 2 } as const;

type Texture =
    | SpriteFile
    | {
          readonly backgroundImage: string;
          readonly backgroundSize: string;
          readonly backgroundPosition: string;
      };

function crop(
    file: SpriteFile,
    sheetWidth: number,
    sheetHeight: number,
    x: number,
    y: number,
    width: number,
    height: number,
) {
    return {
        backgroundImage: `url(${sprite(file)})`,
        backgroundSize: `${(sheetWidth / width) * 100}% ${(sheetHeight / height) * 100}%`,
        // CSS positions are percentages of the space left after scaling the sheet.
        backgroundPosition: `${sheetWidth === width ? 0 : (x / (sheetWidth - width)) * 100}% ${sheetHeight === height ? 0 : (y / (sheetHeight - height)) * 100}%`,
    };
}

function plane(
    transform: string,
    w: number,
    h: number,
    texture?: Texture,
    view?: View,
    clipPath = "none",
) {
    const sheet = Predicate.isString(texture) ? crop(texture, w, h, 0, 0, w, h) : texture;

    const style = {
        transform: `var(--projection) ${transform}`,
        width: `${w}px`,
        height: `${h}px`,
        clipPath,
    };

    const face = {
        view,
        transform,
        w,
        h,
        screen: texture === musicScreen,
    };

    if (sheet === undefined) {
        return { ...face, style };
    }

    return { ...face, style: { ...style, ...sheet } };
}

// Where a wall piece sits in Pencil's flat room drawing: its top-left corner and size.
type Rect = readonly [x: number, y: number, w: number, h: number];

// Undo the baked-in isometric shear before rotating the wall artwork.
function wall(
    side: WallSide,
    [x, y, w, h]: Rect,
    file: Texture,
    layer: keyof typeof insets,
    clip?: string,
) {
    const along = x - 754;
    const inset = insets[layer];

    const origin =
        side === "right"
            ? at(-inset, along, 540 - y + along / 2, 90)
            : at(along, inset, 540 - y - along / 2);

    return plane(
        `${origin}${upright} skewY(${side === "right" ? -slope : slope}deg)`,
        w,
        h,
        file,
        undefined,
        clip,
    );
}

const pins = [
    [12, 21],
    [33, 34],
    [16, 51],
    [38, 66],
    [11, 86],
    [31, 94],
    [68, 52],
    [90, 59],
    [77, 82],
    [113, 85],
    [103, 123],
    [121, 136],
    [66, 114],
] as const;

const shell = [
    plane(
        "matrix(.5,.5,-1,1,0,0) translate(-732px,-513px)",
        1448,
        1243,
        room,
        undefined,
        "polygon(732px 512px,1434px 863px,716px 1222px,14px 871px)",
    ),
    ...Arr.map(
        [at(-716, 700, 0), at(0, 700, 0, -90), at(0, 0, 0, 180), at(-716, 0, 0, 90)],
        (edge, i) =>
            plane(
                `${edge}${upright} skewY(${-slope}deg)`,
                i % 2 === 0 ? 716 : 700,
                i % 2 === 0 ? 381 : 373,
                crop(room, 1448, 1243, 0, 862, 716, 381),
                undefined,
                "polygon(0 0,100% 93.96%,100% 100%,0 6.04%)",
            ),
    ),
    wall(
        "left",
        [22, 27, 732, 880],
        crop(room, 1448, 1243, 0, 0, 732, 880),
        "wall",
        "polygon(0 366px,100% 0,100% 514px,16px 872px,0 864px)",
    ),
    wall(
        "right",
        [754, 27, 716, 872],
        crop(room, 1448, 1243, 732, 0, 716, 872),
        "wall",
        "polygon(0 0,100% 358px,100% 852px,700px 864px,0 514px)",
    ),
    wall("left", [81, 405, 159, 470], "Studio-door-6.webp", "hung"),
    plane(at(-519, 2, 481) + upright, 186, 151, "Jake-neon.webp"),
    wall("right", [980, 261, 159, 470], "Studio-door-7.webp", "hung"),
    ...Arr.flatMap([208, 277, 345], (y, row) =>
        Arr.makeBy(5, (i) =>
            wall(
                "left",
                [427 + i * 58, y - i * 29, 56, 91],
                `Vinyl-${row * 5 + i + 1}.webp`,
                "hung",
            ),
        ),
    ),
    wall("right", [798, 183, 150, 198], "Pinboard-0.webp", "hung"),
    ...Arr.map(pins, ([x, y], i) =>
        wall("right", [798 + x, 183 + y, 22, 36], `Pinboard-${i + 1}.webp`, "pinned"),
    ),
    wall("right", [1234, 350, 174, 229], "Whiteboard-iso.webp", "hung"),
    plane(at(-330, 2, 452) + upright, 296, 207, undefined, "vinyl"),
    plane(at(-3, 44, 379, 90) + upright, 150, 124, undefined, "cork"),
    plane(at(-2, 480, 430, 90) + upright, 174, 142, undefined, "domains"),
];

// All faces use the original front/back/side/top exports. The origin is the
// upper rear left corner; back-face culling also cuts away the near walls.
function box(
    origin: string,
    w: number,
    d: number,
    h: number,
    faces: { top: Texture; front: Texture; back: Texture; right: Texture; left?: Texture },
    view?: View,
) {
    return [
        plane(origin, w, d, faces.top, view),
        plane(`${origin} ${at(0, d, 0)}${upright}`, w, h, faces.front, view),
        plane(`${origin} ${at(w, 0, 0, 180)}${upright}`, w, h, faces.back, view),
        plane(`${origin} ${at(w, d, 0, -90)}${upright}`, d, h, faces.right, view),
        plane(`${origin} ${at(0, 0, 0, 90)}${upright}`, d, h, faces.left ?? faces.right, view),
    ];
}

function kit(
    name: string,
    origin: string,
    w: number,
    d: number,
    h: number,
    view?: View,
    front: SpriteFile = `${name}-front.webp`,
) {
    return box(
        origin,
        w,
        d,
        h,
        {
            top: `${name}-top.webp`,
            front,
            back: `${name}-back.webp`,
            right: `${name}-right.webp`,
        },
        view,
    );
}

const shelf = box(
    at(-476, 2, 305),
    100,
    39,
    305,
    {
        top: "Bookcase-top.webp",
        front: crop("Shelf-Loaded.webp", 528, 1152, 68, 60, 388, 1028),
        left: "Bookcase-left.webp",
        right: "Bookcase-right.webp",
        back: "Bookcase-back.webp",
    },
    "shelf",
);

const desk = [
    ...box(
        at(-334, 1, 134),
        320,
        122,
        6,
        {
            top: "e7-top.webp",
            front: crop("e7-front.webp", 852, 360, 0, 0, 852, 14),
            back: crop("e7-back.webp", 852, 360, 0, 0, 852, 14),
            right: crop("e7-right.webp", 360, 360, 0, 0, 360, 14),
        },
        "desk",
    ),
    ...Arr.flatMap([-318, -44], (x) => [
        ...Arr.flatMap([21, 90], (y) => {
            const leg = crop("e7-front.webp", 852, 360, 42, 14, 36, 346);

            return box(
                at(x, y, 128),
                13,
                12,
                128,
                { front: leg, back: leg, right: leg, top: "e7-top.webp" },
                "desk",
            );
        }),
        ...box(at(x, 6, 8), 13, 111, 8, {
            front: crop("e7-front.webp", 852, 360, 40, 338, 40, 22),
            back: crop("e7-back.webp", 852, 360, 40, 338, 40, 22),
            top: crop("e7-right.webp", 360, 360, 16, 340, 328, 10),
            right: crop("e7-right.webp", 360, 360, 16, 340, 328, 20),
        }),
    ]),
    plane(at(-252, 40, 134.5), 144, 80, "Mat-top.webp", "desk"),
    ...kit("Keychron-Q6-Max", at(-246, 65, 142), 88, 27, 7, "desk"),
    ...kit("Walnut-Wrist-Rest", at(-246, 93, 138), 88, 16, 3, "desk"),
    ...kit("MacBook-Closed", at(-326, 50, 140), 53, 40, 5, "desk"),
    ...kit("HP-Thunderbolt-120W-G4", at(-257, 32, 145), 17, 17, 11, "desk"),
    ...kit("YU2-Left", at(-281, 27, 164), 20, 22, 30, "desk"),
    ...kit("YU2-Right", at(-115, 23, 164), 20, 22, 30, "desk"),
    ...Arr.flatMap([-208, -116], (x) => [
        plane(at(x, 15, 207) + upright, 52, 76, "HUANUO-Arm-front.webp"),
        plane(at(x + 52, 14, 207, 180) + upright, 52, 76, "HUANUO-Arm-back.webp"),
    ]),
    ...kit("MSI-MAG401QR", at(-254, 23, 232), 148, 7, 77, "portfolio", "Zen-github.webp"),
    ...kit("Acer-KG251Q", at(-102, 26, 222, 34), 87, 5, 61, "music", musicScreen),
];

const lab = [
    ...box(
        at(-3, 491, 152, 90),
        164,
        80,
        5,
        {
            top: "Lab-right-bench-top.webp",
            front: crop("Lab-right-bench-detail.webp", 672, 496, 0, 0, 672, 16),
            back: crop("Lab-right-bench-back.webp", 504, 372, 0, 0, 504, 12),
            right: crop("Lab-right-bench-right.webp", 246, 372, 0, 0, 246, 12),
        },
        "lab",
    ),
    ...Arr.flatMap([501, 636], (y) =>
        Arr.flatMap([-10, -69], (x) => {
            const leg = crop("Lab-right-bench-detail.webp", 672, 496, 44, 16, 32, 480);

            return box(
                at(x, y, 147, 90),
                8,
                8,
                147,
                { top: "Lab-right-bench-top.webp", front: leg, back: leg, right: leg },
                "lab",
            );
        }),
    ),
    ...box(
        at(-13, 554, 108, 90),
        78,
        64,
        108,
        {
            top: crop("Lab-right-bench-back.webp", 504, 372, 72, 108, 236, 12),
            front: crop("Lab-right-bench-detail.webp", 672, 496, 260, 144, 320, 352),
            back: crop("Lab-right-bench-back.webp", 504, 372, 69, 108, 240, 264),
            left: crop("Lab-right-bench-left.webp", 246, 372, 13, 108, 211, 264),
            right: crop("Lab-right-bench-right.webp", 246, 372, 22, 108, 211, 264),
        },
        "lab",
    ),
    plane(at(-16, 538, 153, 90), 87, 55, "Mat-top.webp", "lab"),
];

function tierFor(heightAboveTable: number) {
    if (heightAboveTable < 0) {
        return tiers.below;
    }

    if (heightAboveTable === 0) {
        return tiers.flush;
    }

    return heightAboveTable < 2 ? tiers.raised : tiers.resting;
}

const artwork = Arr.flatMap(
    [
        { planes: shell, group: undefined },
        { planes: shelf, group: furnishings.shelf },
        { planes: desk, group: furnishings.desk },
        { planes: lab, group: furnishings.lab },
    ],
    ({ planes, group }) => Arr.map(planes, (face) => ({ ...face, group })),
);

// Only the top of each object (always visible from above), or the face of
// a wall decoration, is a keyboard stop. The other faces share its action.
const destinations = new Set<View>();

export const surfaces = Arr.map(artwork, (face) => {
    const primary = face.view !== undefined && !destinations.has(face.view);

    if (face.view !== undefined) {
        destinations.add(face.view);
    }

    return { ...face, primary };
});

// CSS transforms can only be resolved by the browser, after the Worker has rendered the room.
export function projectSurfaces() {
    return Arr.map(surfaces, (face) => {
        const matrix = new DOMMatrixReadOnly(face.transform);
        const facing = matrix.m23 === 0 ? undefined : Math.atan2(matrix.m12, matrix.m11);

        if (face.group === undefined) return { facing, zIndex: "" };

        const { x, y, tableHeight } = face.group;
        const center = matrix.transformPoint({ x: face.w / 2, y: face.h / 2 });
        const tier = tierFor(matrix.m43 - tableHeight);

        return { facing, zIndex: depth(x, y, tier, center.x - x, center.y - y) };
    });
}
