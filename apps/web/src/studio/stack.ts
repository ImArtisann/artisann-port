import * as Option from "effect/Option";
import { type Mask, Surface } from "./furniture.ts";
import { strideOffsets } from "./gait.ts";

export interface Pixels {
    readonly width: number;
    readonly height: number;
    readonly data: Uint32Array<ArrayBuffer>;
}

export type Projection = (
    orientation: { readonly headingRadians: number; readonly elevationRadians: number },
    step?: number,
) => Pixels & { readonly foot: number };

// Two samples per axis keep a stable pixel centre as the footprint rotates.
export const density = 2;

interface Run {
    readonly bottom: number;
    top: number;
    next?: Run;
}

function sample({ data }: Pixels) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

    return (index: number) => view.getUint32(index * 4, true);
}

const solid = (pixel: number) => pixel >>> 24 >= 128;

// How far each orthographic source can see before a nearer part hides it.
function visibility(size: number) {
    const bounds = new DataView(new ArrayBuffer(size * 4));

    return {
        include(index: number, position: number) {
            const offset = index * 4;

            if (bounds.getUint16(offset + 2) === 0) {
                bounds.setUint16(offset, position);
            }

            bounds.setUint16(offset + 2, position + 1);
        },
        distance(index: number, position: number, positive: boolean) {
            const offset = index * 4;

            return positive
                ? bounds.getUint16(offset + 2) - position - 1
                : position - bounds.getUint16(offset);
        },
    };
}

interface WalkFrame {
    readonly columns: Run[];
    readonly width: number;
    readonly source: Uint32Array;
    readonly step: number;
}

function walkFrame(
    columns: Run[],
    width: number,
    depth: number,
    height: number,
    step: number,
    previous?: WalkFrame,
) {
    const padding = 5;
    const span = width + padding * 2;
    const area = span * depth;
    const shift = strideOffsets(step, width, depth, height, span);
    const source = previous?.source.fill(0) ?? new Uint32Array(area * height);
    const moving = previous?.columns ?? [];
    moving.length = 0;
    moving.length = area;

    for (let i = 0; i < columns.length; i++) {
        const x = i % width;
        const y = Math.floor(i / width);
        const base = y * span + x + padding;

        for (let run = columns[i]; run !== undefined; run = run.next) {
            for (let z = run.bottom; z < run.top; z++) {
                const offset = shift(x, y, z);

                if (offset !== undefined) {
                    source[z * area + base + offset] = z * columns.length + i + 1;
                }
            }
        }
    }

    for (let i = 0; i < area; i++) {
        let z = height;

        while (z > 0) {
            if (source[(z - 1) * area + i] === 0) {
                z--;
                continue;
            }

            const top = z;

            do {
                z--;
            } while (z > 0 && source[(z - 1) * area + i] !== 0);

            const run: Run = { bottom: z, top };
            const above = moving[i];

            if (above !== undefined) {
                run.next = above;
            }

            moving[i] = run;
        }
    }

    return { columns: moving, width: span, source, step };
}

function checkViews(top: Pixels, front: Pixels, back: Pixels, right: Pixels, left: Pixels) {
    if (
        front.width !== top.width ||
        back.width !== top.width ||
        back.height !== front.height ||
        right.width !== top.height ||
        left.width !== top.height ||
        right.height !== front.height ||
        left.height !== front.height
    ) {
        throw new Error("The orthographic sprite dimensions do not match.");
    }
}

function faceColor(
    near: (index: number) => number,
    nearIndex: number,
    far: (index: number) => number,
    farIndex: number,
) {
    const color = near(nearIndex);

    return solid(color) ? color : far(farIndex);
}

/** The right profile faces left. Only covered parts can extend outside the
 * top silhouette, and they still need support from both horizontal axes. */
export function carve(
    top: Pixels,
    front: Pixels,
    back: Pixels,
    right: Pixels,
    left: Pixels,
    mask?: Mask,
): Projection {
    checkViews(top, front, back, right, left);

    const { width, height: depth } = top;
    const { height } = front;
    const columns: Run[] = [];
    const area = width * depth;
    columns.length = area;

    const materials = mask === undefined ? undefined : new Uint8Array(area * height);
    const faces = visibility(width * height);
    const sides = visibility(depth * height);
    const fromTop = sample(top);
    const fromFront = sample(front);
    const fromBack = sample(back);
    const fromLeft = sample(left);
    const fromRight = sample(right);

    function materialAt(x: number, y: number, z: number, overhead: boolean) {
        const row = height - 1 - z;
        const facing = solid(fromFront(row * width + x));
        const behind = solid(fromBack((row + 1) * width - x - 1));

        if (!facing && !behind) return Surface.empty;

        const west = solid(fromLeft(row * depth + y));
        const east = solid(fromRight((row + 1) * depth - y - 1));

        if (!west && !east) return Surface.empty;

        const material = mask?.(x, y, row, z) ?? Surface.hull;

        if (material === Surface.hull || material === Surface.head) {
            return overhead && facing && behind && west && east ? material : Surface.empty;
        }

        return material;
    }

    for (let y = 0; y < depth; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            const overhead = solid(fromTop(i));
            let run = columns[i];

            if (mask === undefined && !overhead) {
                continue;
            }

            for (let z = 0; z < height; z++) {
                const material = materialAt(x, y, z, overhead);

                if (material === Surface.empty) continue;

                if (materials !== undefined) {
                    materials[z * area + i] = material;
                }

                const row = height - 1 - z;
                faces.include(row * width + x, y);
                sides.include(row * depth + y, x);

                if (run?.top === z) {
                    run.top++;
                } else {
                    const next = { bottom: z, top: z + 1 };

                    if (run === undefined) {
                        columns[i] = next;
                    } else {
                        run.next = next;
                    }

                    run = next;
                }
            }
        }
    }

    function capColor(material: Surface, index: number, x: number, y: number, run: Run) {
        // The upper perch hides part of the carpet and basket in the top view.
        if (material === Surface.carpet) return fromTop((7 + (y % 20)) * width + 41 + (x % 54));

        if (material === Surface.basket) return fromTop(y * width + Math.min(x, 47 - x));

        if (
            run.next === undefined &&
            (material === Surface.hull ||
                material === Surface.backrest ||
                material === Surface.head ||
                material === Surface.frame)
        ) {
            const color = fromTop(index);

            if (solid(color)) return color;
        }

        return undefined;
    }

    let walking = Option.none<WalkFrame>();

    return ({ headingRadians, elevationRadians }, step) => {
        let frame = Option.getOrUndefined(walking);

        if (step !== undefined && step !== frame?.step) {
            frame = walkFrame(columns, width, depth, height, step, frame);
            walking = Option.some(frame);
        } else if (step === undefined) {
            frame = undefined;
        }

        const grid = frame?.columns ?? columns;
        const gridWidth = frame?.width ?? width;
        const cos = Math.cos(headingRadians);
        const sin = Math.sin(headingRadians);
        const pitch = density * Math.sin(elevationRadians);
        const lift = density * Math.cos(elevationRadians);
        const span = density * Math.ceil(Math.abs(cos) * gridWidth + Math.abs(sin) * depth - 1e-8);

        const size =
            density *
            Math.ceil(
                ((Math.abs(sin) * gridWidth + Math.abs(cos) * depth) * pitch + height * lift) /
                    density -
                    1e-8,
            );

        const data = new Uint32Array(span * size);
        const profileWeight = Math.abs(sin) - Math.abs(cos);
        const foot = (height * lift) / 2;
        const ground = (size - 1) / 2 + foot;
        const sx = sin >= 0 ? 1 : -1;
        const sy = cos >= 0 ? 1 : -1;
        const stepX = 1 / Math.max(Math.abs(sin), 1e-10);
        const stepY = 1 / Math.max(Math.abs(cos), 1e-10);

        function useProfile(material: Surface, frontDepth: number, sideDepth: number) {
            switch (material) {
                case Surface.front:
                case Surface.basket:
                case Surface.frame:
                case Surface.shirt:
                    return false;
                case Surface.backrest:
                    return frontDepth >= 3 && Math.abs(cos) < 0.25;
                default:
                    // A curved cheek alternates X/Y exits. Sample the closest surface
                    // instead of striping two different faces.
                    return Math.min(3, sideDepth) - Math.min(3, frontDepth) < 3 * profileWeight;
            }
        }

        function texture(x: number, y: number, level: number, cap?: Run) {
            let i = y * gridWidth + x;
            let z = level;
            let columnX = x;
            let columnY = y;

            if (frame !== undefined) {
                const source = (frame.source[level * grid.length + i] ?? 0) - 1;
                i = source % area;
                z = Math.floor(source / area);
                columnX = i % width;
                columnY = Math.floor(i / width);
            }

            // SAFETY: materialAt writes only Mask results into this packed byte grid.
            const material = (materials?.[z * area + i] ?? Surface.hull) as Surface;

            if (cap !== undefined) {
                const color = capColor(material, i, x, y, cap);

                if (color !== undefined) return color;
            }

            const row = height - 1 - z;
            const column = row * width + columnX;
            const profile = row * depth + columnY;
            const frontDepth = faces.distance(column, columnY, sy > 0);
            const sideDepth = sides.distance(profile, columnX, sx > 0);

            if (useProfile(material, frontDepth, sideDepth)) {
                const r = (row + 1) * depth - columnY - 1;

                return sx > 0
                    ? faceColor(fromRight, r, fromLeft, profile)
                    : faceColor(fromLeft, profile, fromRight, r);
            }

            const b = (row + 1) * width - columnX - 1;
            const forward = material === Surface.shirt || (material !== Surface.frame && sy > 0);

            return forward
                ? faceColor(fromFront, column, fromBack, b)
                : faceColor(fromBack, b, fromFront, column);
        }

        function drawColumn(
            dx: number,
            x: number,
            y: number,
            entry: number,
            exit: number,
            ahead?: Run,
        ) {
            const base = ground + pitch * exit;

            for (let run = grid[y * gridWidth + x]; run !== undefined; run = run.next) {
                const cap = Math.ceil(base - run.top * lift);
                const start = Math.ceil(ground + pitch * entry - run.top * lift);
                let bottom = run.bottom;

                while (ahead !== undefined && ahead.top <= bottom) ahead = ahead.next;

                if (ahead !== undefined && ahead.bottom <= bottom) {
                    bottom = Math.min(ahead.top, run.top);
                }

                let lastLevel = -1;

                for (let dy = Math.ceil(base - bottom * lift) - 1; dy >= start; dy--) {
                    const level = dy < cap ? run.top - 1 : Math.ceil((base - dy) / lift) - 1;
                    const pixel = dy * span + dx;

                    // Reuse identical subpixels only up to the top texture boundary.
                    if (lastLevel === level && dy !== cap - 1) {
                        data[pixel] = data[pixel + span] ?? 0;
                        continue;
                    }

                    lastLevel = level;
                    data[pixel] = texture(x, y, level, dy < cap ? run : undefined);
                }
            }
        }

        // Walk the footprint grid back to front along each screen column. A run
        // contributes its horizontal cap and the vertical face at the ray's exit.
        // Shared boundaries round once, so oblique views can't skip thin layers.
        function castRay(dx: number) {
            const u = (dx - (span - 1) / 2) / density;
            const ox = gridWidth / 2 + cos * u;
            const oy = depth / 2 - sin * u;

            let entry = Math.max(
                (sx > 0 ? -ox : ox - gridWidth) * stepX,
                (sy > 0 ? -oy : oy - depth) * stepY,
            );

            let x = Math.floor(ox + sin * (entry + 1e-8));
            let y = Math.floor(oy + cos * (entry + 1e-8));
            let nextX = (sx > 0 ? x + 1 - ox : ox - x) * stepX;
            let nextY = (sy > 0 ? y + 1 - oy : oy - y) * stepY;

            while (x >= 0 && x < gridWidth && y >= 0 && y < depth) {
                const cell = y * gridWidth + x;
                const exit = Math.min(nextX, nextY);
                const across = nextX < nextY;
                const ahead = across ? grid[cell + sx] : grid[cell + sy * gridWidth];
                const wraps = across && (x + sx < 0 || x + sx >= gridWidth);
                drawColumn(dx, x, y, entry, exit, wraps ? undefined : ahead);

                entry = exit;

                if (across) {
                    x += sx;
                    nextX += stepX;
                } else {
                    y += sy;
                    nextY += stepY;
                }
            }
        }

        for (let dx = 0; dx < span; dx++) castRay(dx);

        return { width: span, height: size, data, foot: foot / density };
    };
}
