import { animate, createTimer, type Timer } from "animejs";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { furnitureMask } from "./furniture.ts";
import { stride } from "./gait.ts";
import { at, depth, openingElevation } from "./scene.ts";
import { sprite } from "./sprites.ts";
import { carve, density, type Pixels, type Projection } from "./stack.ts";

type Cat = "Milo" | "Luna";

const samples = {
    "Jake-working": 3,
    "Jake-keys": 3,
    "Jake-mouse": 3,
    Aeron: 4,
    "Cat-Tree": 3,
    Purifier: 8,
    Iron: 6,
    Teemo: 12,
    Photo: 6,
    Skyline: 10,
    "Keychron-M7-8K": 4,
};

export type Fixture = keyof typeof samples;

export const CatPose = Schema.Literals([
    "Milo-sit",
    "Milo-walk",
    "Milo-sleep",
    "Luna-sit",
    "Luna-walk",
    "Luna-sleep",
    "Luna-belly",
    "Milo-Luna-cuddle",
    "Milo-Luna-nap",
]);

export const Visit = Schema.Struct({ pose: CatPose, perched: Schema.Boolean });

export type Visit = typeof Visit.Type;

type Figure = typeof CatPose.Type | Fixture;

function isFixture(name: Figure): name is Fixture {
    return Record.has<string, number>(samples, name);
}

type Point = readonly [x: number, y: number];

const floor: Arr.NonEmptyReadonlyArray<Point> = [
    [361, 868],
    [507, 923],
    [645, 828],
    [653, 992],
    [743, 1100],
    [793, 909],
    [869, 1006],
    [962, 886],
    [1065, 919],
    [924, 754],
    [548, 843],
    [818, 789],
];

const perches = {
    Milo: { point: [1124, 504], elevation: 261 },
    Luna: { point: [1097, 617], elevation: 179 },
} as const;

const landing = { Milo: [1032, 797], Luna: [1010, 832] } as const;

const models = new Map<Figure, Projection>();

class SpriteError extends Schema.TaggedError<SpriteError, { readonly brand: unique symbol }>()(
    "SpriteError",
    {
        figure: Schema.String,
        part: Schema.String,
        cause: Schema.optionalKey(Schema.Defect()),
    },
) {}

const readView = Effect.fn("Studio.readView")(function* (name: Figure, view: string) {
    const image = new Image();

    const file =
        name === "Aeron"
            ? view === "top"
                ? "Aeron-top-curved"
                : `Herman-Miller-Aeron-${view}`
            : `${name}-${view}`;

    image.src = sprite(`${file}.webp`);
    yield* Effect.tryPromise({
        try: () => image.decode(),
        catch: (cause) => SpriteError.make({ figure: name, part: view, cause }),
    });
    const scale = isFixture(name) ? samples[name] : 5;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(image.naturalWidth / scale);
    canvas.height = Math.round(image.naturalHeight / scale);
    const { width, height } = canvas;
    const context = canvas.getContext("2d");

    if (context === null) {
        return yield* SpriteError.make({ figure: name, part: "canvas" });
    }

    context.imageSmoothingEnabled = false;
    context.drawImage(image, 0, 0, width, height);

    return {
        width,
        height,
        data: new Uint32Array(context.getImageData(0, 0, width, height).data.buffer),
    } satisfies Pixels;
});

const painters = new WeakMap<HTMLCanvasElement, (turn: number, elevation: number) => void>();

const steps = 12;

export function orientStacks(world: HTMLElement, turn: number, elevation: number) {
    for (const canvas of world.querySelectorAll("canvas")) {
        if (canvas.hidden === false) {
            painters.get(canvas)?.(turn, elevation);
        }
    }
}

export const pose = Effect.fn("Studio.pose")(function* (
    canvas: HTMLCanvasElement,
    name: Figure,
    degrees: number,
) {
    let model = models.get(name);

    if (model === undefined) {
        const views = yield* Effect.all(
            [
                readView(name, "top"),
                readView(name, "front"),
                readView(name, "back"),
                readView(name, "right"),
                readView(name, "left"),
            ],
            { concurrency: 5 },
        );

        model = carve(...views, furnitureMask(name));
        models.set(name, model);
    }

    const project = model;
    const context = canvas.getContext("2d");

    if (context === null) {
        return yield* SpriteError.make({ figure: name, part: "canvas" });
    }

    const frames =
        name === "Milo-walk" || name === "Luna-walk" ? new Map<number, ImageData>() : undefined;

    const camera = canvas.closest<HTMLElement>(".world")?.style;
    let heading = degrees + (Number.parseFloat(camera?.getPropertyValue("--turn") ?? "") || 0);

    let elevation =
        Number.parseFloat(camera?.getPropertyValue("--elevation") ?? "") || openingElevation;

    let current = -1;

    const paint = (step: number) => {
        if (current === step) {
            return;
        }

        current = step;
        let image = frames?.get(step);

        if (image === undefined) {
            const { width, height, data, foot } = project(
                (heading * Math.PI) / 180,
                (elevation * Math.PI) / 180,
                frames === undefined ? undefined : step / steps,
            );

            const anchor = canvas.closest<HTMLElement>(".resident") ?? canvas;
            anchor.style.setProperty("--foot", `${foot}px`);
            image = new ImageData(new Uint8ClampedArray(data.buffer), width, height);
            frames?.set(step, image);
        }

        if (canvas.width !== image.width || canvas.style.width === "") {
            canvas.width = image.width;
            canvas.style.width = `${image.width / density}px`;
        }

        if (canvas.height !== image.height || canvas.style.height === "") {
            canvas.height = image.height;
            canvas.style.height = `${image.height / density}px`;
        }

        context.putImageData(image, 0, 0);
    };

    painters.set(canvas, (turn, tilt) => {
        elevation = tilt;
        heading = degrees + turn;
        frames?.clear();
        const step = current;
        current = -1;
        paint(step);
    });
    paint(0);
    canvas.dataset.pose = name;

    return paint;
});

class RoomClock {
    private readonly active = new Set<Timer>();
    private paused = false;

    setPaused(value: boolean) {
        this.paused = value;

        for (const timer of this.active) {
            if (value) {
                timer.pause();
            } else {
                timer.play();
            }
        }
    }

    run(start: (done: () => void) => Timer) {
        return Effect.callback<void>((resume) => {
            const timer = start(() => {
                this.active.delete(timer);
                resume(Effect.void);
            });

            this.active.add(timer);

            if (this.paused) {
                timer.pause();
            }

            return Effect.sync(() => {
                this.active.delete(timer);
                timer.cancel();
            });
        });
    }

    rest(seconds: number) {
        return this.run((onComplete) => createTimer({ duration: seconds * 1000, onComplete }));
    }
}

class Resident {
    readonly anchor = document.createElement("div");
    readonly bubble = document.createElement("span");
    readonly canvas = document.createElement("canvas");
    readonly name: Cat;
    readonly clock: RoomClock;
    x: number;
    y: number;
    elevation = 0;
    destination?: Point;
    inTree = false;

    constructor(name: Cat, start: Point, clock: RoomClock, visit: (value: Visit) => void) {
        this.clock = clock;
        this.name = name;
        [this.x, this.y] = start;
        this.anchor.className = "resident";
        this.bubble.className = "cat-name";
        this.bubble.setAttribute("aria-hidden", "true");
        this.bubble.style.backgroundImage = `url(${sprite("Note-cat.webp")})`;
        this.bubble.textContent = name;
        this.anchor.append(this.canvas, this.bubble);
        this.canvas.className = "cat";
        this.canvas.tabIndex = 0;
        this.canvas.setAttribute("role", "button");
        this.canvas.setAttribute("aria-label", name);
        this.canvas.addEventListener("click", () => {
            const pose = this.canvas.dataset.pose;

            if (Schema.is(CatPose)(pose)) {
                visit({ pose, perched: this.canvas.dataset.location === "tree" });
            }
        });
        this.canvas.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();

                if (!event.repeat) {
                    this.canvas.click();
                }
            }
        });
        this.place();
    }

    place(bob = 0) {
        const x = (this.x - 754) / 2;
        const y = this.y - 540 + this.elevation;
        this.anchor.style.transform = `var(--projection) ${at(x - y, x + y, this.elevation - bob)} var(--billboard) scale(.91) var(--base)`;
        this.anchor.style.zIndex = this.elevation > 0 ? depth(-53, 427, 1200) : depth(x - y, x + y);
    }
}

const travel = Effect.fn("Cats.travel")(function* (
    cat: Resident,
    destination: Point,
    jump: boolean = false,
) {
    const [x, y] = destination;
    const startX = cat.x;
    const startY = cat.y;
    const startZ = cat.elevation;
    const endZ = jump && !cat.inTree ? perches[cat.name].elevation : 0;
    const dx = x - startX;
    const dy = y - startY;
    // Invert the room's 2:1 isometric projection so heading and pace follow
    // ground distance, including when the end of a jump is above the floor.
    const run = 2 * (dy + endZ - startZ);
    const distance = Math.hypot(dx, run);

    if (distance === 0 && startZ === endZ) {
        return;
    }

    cat.destination = destination;
    cat.canvas.dataset.location = jump ? "jump" : "floor";

    const paint = yield* pose(
        cat.canvas,
        `${cat.name}-walk`,
        (Math.atan2(-dx, run) * 180) / Math.PI,
    );

    const duration = jump ? 520 : Math.max(400, distance * 11 + 150);
    const ramp = Math.min(0.25, 150 / duration);

    const ease = (t: number) => {
        const edge = Math.min(t, 1 - t);
        const progress = (edge < ramp ? (edge * edge) / (2 * ramp) : edge - ramp / 2) / (1 - ramp);

        return t < 0.5 ? progress : 1 - progress;
    };

    const path = { progress: 0 };
    yield* cat.clock.run((done) =>
        animate(path, {
            progress: 1,
            duration,
            ease: jump ? "inOutQuad" : ease,
            onUpdate: () => {
                const t = path.progress;
                cat.x = startX + dx * t;
                cat.y = startY + dy * t;
                cat.elevation = startZ + (endZ - startZ) * t;

                if (jump) {
                    cat.place(-42 * Math.sin(t * Math.PI));
                } else {
                    const phase = ((distance * t) / stride) % 1;
                    paint(Math.floor(steps * phase));
                    cat.place(-1.4 * Math.sin(phase * 2 * Math.PI) ** 2);
                }
            },
            onComplete: () => {
                cat.place();
                done();
            },
        }),
    );
    delete cat.destination;
});

const descend = Effect.fn("Cats.descend")(function* (cat: Resident) {
    if (cat.inTree) {
        yield* travel(cat, landing[cat.name], true);
        cat.inTree = false;
    }
});

const rest = Effect.fn("Cats.rest")(function* (cat: Resident, sleeping: boolean) {
    const belly = sleeping && !cat.inTree && cat.name === "Luna" && (yield* Random.nextBoolean);
    const name: Figure = belly ? "Luna-belly" : `${cat.name}-${sleeping ? "sleep" : "sit"}`;
    yield* pose(cat.canvas, name, belly ? 88 : (yield* Random.nextBoolean) ? 12 : -12);
    cat.canvas.dataset.location = cat.inTree ? "tree" : "floor";

    const seconds = sleeping
        ? yield* Random.nextIntBetween(35, 76)
        : yield* Random.nextIntBetween(16, 36);

    yield* cat.clock.rest(seconds);
});

const wander = Effect.fn("Cats.wander")(function* (cat: Resident, other: Resident) {
    const turns = yield* Random.nextIntBetween(1, 3);

    for (let i = 0; i < turns; i++) {
        yield* descend(cat);
        const choice = yield* Random.nextIntBetween(0, 4);

        if (choice === 0) {
            yield* travel(cat, landing[cat.name]);
            yield* travel(cat, perches[cat.name].point, true);
            cat.inTree = true;
        } else if (choice !== 1 || Math.abs(other.x - cat.x) < 70) {
            // Reserve the other cat’s landing spot while its walking pose is still loading.
            const targetX = other.destination?.[0] ?? other.x;
            const targetY = other.destination?.[1] ?? other.y;

            const open = Arr.filter(
                floor,
                ([x, y]) =>
                    Math.hypot(targetX - x, targetY - y) > 110 &&
                    Math.hypot(cat.x - x, cat.y - y) > 120,
            );

            const destination = yield* Random.choice(open);
            yield* travel(cat, destination);
        }

        const sleeping = yield* Random.nextBoolean;
        yield* rest(cat, sleeping);
    }
});

export function residents(world: HTMLElement, visit: (value: Visit) => void) {
    const scene = world.closest<HTMLElement>("studio-scene");

    if (scene === null) {
        throw new Error("Missing room for cats.");
    }

    const clock = new RoomClock();
    const milo = new Resident("Milo", [563, 838], clock, visit);
    const luna = new Resident("Luna", [885, 934], clock, visit);
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => clock.setPaused(scene.inert || document.hidden || reduced.matches);
    const observer = new MutationObserver(sync);
    observer.observe(scene, { attributes: true, attributeFilter: ["inert"] });
    document.addEventListener("visibilitychange", sync);
    reduced.addEventListener("change", sync);
    sync();
    world.append(milo.anchor, luna.anchor);

    const together = Effect.gen(function* () {
        const [x, y] = yield* Random.choice(floor);
        yield* Effect.all(
            [
                descend(milo).pipe(Effect.andThen(travel(milo, [x - 21, y]))),
                descend(luna).pipe(Effect.andThen(travel(luna, [x + 21, y]))),
            ],
            { concurrency: 2 },
        );
        const cuddling = yield* Random.nextBoolean;
        yield* pose(milo.canvas, cuddling ? "Milo-Luna-cuddle" : "Milo-Luna-nap", 0);

        if (document.activeElement === luna.canvas) {
            milo.canvas.focus({ preventScroll: true });
        }

        luna.canvas.hidden = true;
        milo.canvas.setAttribute(
            "aria-label",
            cuddling ? "Milo and Luna cuddling" : "Milo and Luna napping",
        );
        milo.bubble.textContent = "Milo & Luna";
        milo.x = x;
        milo.place();
        const seconds = yield* Random.nextIntBetween(40, 81);
        yield* clock.rest(seconds);
        yield* Effect.all([pose(milo.canvas, "Milo-sit", 12), pose(luna.canvas, "Luna-sit", -12)], {
            concurrency: 2,
        });
        milo.x = x - 26;
        luna.x = x + 26;
        milo.place();
        luna.place();
        milo.canvas.setAttribute("aria-label", "Milo");
        milo.bubble.textContent = milo.name;
        luna.canvas.hidden = false;
    });

    const cycle = Effect.gen(function* () {
        yield* Effect.all([wander(milo, luna), wander(luna, milo)], { concurrency: 2 });

        if ((yield* Random.next) < 0.42) {
            yield* together;
        }
    });

    return Effect.gen(function* () {
        yield* Effect.all(
            [pose(milo.canvas, "Milo-sit", -12), pose(luna.canvas, "Luna-sleep", 10)],
            { concurrency: 2 },
        );

        yield* clock.rest(14);

        return yield* Effect.forever(cycle);
    }).pipe(
        Effect.ensuring(
            Effect.sync(() => {
                observer.disconnect();
                document.removeEventListener("visibilitychange", sync);
                reduced.removeEventListener("change", sync);
                milo.anchor.remove();
                luna.anchor.remove();
            }),
        ),
    );
}
