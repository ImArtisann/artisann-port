import { waapi } from "animejs";
import * as Schema from "effect/Schema";
import { orientStacks } from "./residents.ts";
import { height, openingElevation, projectSurfaces, View, width } from "./scene.ts";

const surfaces = projectSurfaces();

const motion = matchMedia("(prefers-reduced-motion: reduce)");

const isElement = Schema.is(Schema.instanceOf(HTMLElement));

const isView = Schema.is(View);

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

const CameraCommand = Schema.Literals([
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "TurnLeft",
    "TurnRight",
    "+",
    "=",
    "-",
    "Home",
    "0",
]);

type CameraCommand = typeof CameraCommand.Type;

const directions = {
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
} as const;

function isDirection(command: CameraCommand): command is keyof typeof directions {
    return command in directions;
}

const isCameraCommand = Schema.is(CameraCommand);

class Camera {
    private x = width / 2;
    private y = height / 2;
    private zoom = 1;
    private angle = 0;
    private frame = 0;
    private elevation = openingElevation;
    private readonly shown = {
        x: this.x,
        y: this.y,
        zoom: this.zoom,
        angle: this.angle,
        elevation: this.elevation,
    };
    private lastTime = 0;
    private fit = 1;
    private w = 0;
    private h = 0;
    private readonly world: HTMLElement;
    private readonly scene: HTMLElement;
    private readonly planes: NodeListOf<HTMLElement>;

    constructor(scene: HTMLElement, world: HTMLElement) {
        this.scene = scene;
        this.world = world;
        this.planes = world.querySelectorAll<HTMLElement>(".plane");

        for (const [index, plane] of this.planes.entries()) {
            const zIndex = surfaces[index]?.zIndex;

            if (zIndex) plane.style.zIndex = zIndex;
        }

        this.project();
    }

    private project() {
        const { angle, elevation } = this.shown;
        const yaw = ((angle - 45) * Math.PI) / 180;
        this.world.style.setProperty("--turn", `${angle}deg`);
        this.world.style.setProperty("--elevation", `${elevation}deg`);
        // Fit the far wall and the front floor trim at the steepest pitch.
        const tilt = (elevation * Math.PI) / 180;
        const extent = 710 * Math.sin(tilt) + 316 * Math.cos(tilt);
        this.world.style.setProperty("--room-fit", String(Math.min(1, height / (2 * extent))));

        for (const [index, plane] of this.planes.entries()) {
            const facing = surfaces[index]?.facing;

            if (facing !== undefined) {
                const hidden = Math.cos(yaw + facing) < 0.00001;

                if (hidden && plane === document.activeElement) {
                    this.scene.querySelector("summary")?.focus({ preventScroll: true });
                }

                if (plane.hidden !== hidden) {
                    plane.hidden = hidden;
                }
            }
        }
    }

    orbit(horizontal: number, vertical: number) {
        const angle = this.angle + horizontal;
        const elevation = clamp(this.elevation + vertical, 21, 43);

        if (this.angle === angle && this.elevation === elevation) {
            return;
        }

        this.angle = angle;
        this.elevation = elevation;
        this.draw();
    }

    dispose() {
        cancelAnimationFrame(this.frame);
    }

    resize() {
        const initial = this.w === 0;
        this.w = this.scene.clientWidth;
        this.h = this.scene.clientHeight;
        this.fit = Math.min(this.w / width, this.h / height);

        if (initial) {
            this.home();
        } else {
            this.draw();
        }
    }

    private home() {
        this.angle = Math.round(this.shown.angle / 360) * 360;
        this.elevation = openingElevation;
        this.zoom = this.w < this.h ? clamp((0.76 * this.h) / (height * this.fit), 1, 1.25) : 1;
        this.x = width / 2 + width * (1 - 1 / this.zoom) * 0.28;
        this.y = height / 2;

        if (this.lastTime === 0) {
            this.shown.x = this.x;
            this.shown.zoom = this.zoom;
        }

        this.draw();
    }

    private draw() {
        const scale = this.fit * this.zoom;
        const dx = Math.min((this.w * 0.28) / scale, width * 0.3);
        const dy = Math.min((this.h * 0.28) / scale, height * 0.3);
        this.x = clamp(this.x, dx, width - dx);
        this.y = clamp(this.y, dy, height - dy);

        if (this.frame === 0) {
            this.lastTime = performance.now();
            this.frame = requestAnimationFrame(this.render);
        }
    }

    private readonly render = (now: number) => {
        const amount = motion.matches ? 1 : 1 - Math.exp(-Math.max(8, now - this.lastTime) / 48);
        this.lastTime = now;
        const shown = this.shown;
        const turn = shown.angle !== this.angle || shown.elevation !== this.elevation;
        let moving = false;

        for (const key of ["angle", "elevation", "x", "y", "zoom"] as const) {
            const delta = this[key] - shown[key];

            if (amount === 1 || Math.abs(delta) < (key === "zoom" ? 0.0003 : 0.04)) {
                shown[key] = this[key];
            } else {
                shown[key] += delta * amount;
                moving = true;
            }
        }

        if (turn) {
            this.project();
            orientStacks(this.world, shown.angle, shown.elevation);
        }

        const scale = this.fit * shown.zoom;
        const left = Math.round(this.w / 2 - shown.x * scale);
        const top = Math.round(this.h / 2 - shown.y * scale);
        this.world.style.transform = `translate(${left}px, ${top}px) scale(${scale})`;
        this.world.style.setProperty("--scale", String(scale));
        this.frame = moving ? requestAnimationFrame(this.render) : 0;
    };

    pan(dx: number, dy: number) {
        this.x += dx / (this.fit * this.zoom);
        this.y += dy / (this.fit * this.zoom);
        this.draw();
    }

    magnify(factor: number, x = this.w / 2, y = this.h / 2) {
        const next = clamp(this.zoom * factor, 0.8, Math.max(1, 2.6 / this.fit));
        const delta = (1 / this.zoom - 1 / next) / this.fit;
        this.x += (x - this.w / 2) * delta;
        this.y += (y - this.h / 2) * delta;
        this.zoom = next;
        this.draw();
    }

    // Arrows either turn the viewing angle or pan the camera across the room.
    command(command: CameraCommand, arrows: "orbit" | "pan") {
        if (isDirection(command)) {
            const [dx, dy] = directions[command];

            if (arrows === "pan") {
                this.pan(dx * 55, dy * 55);
            } else {
                this.orbit(dx * 15, -dy * 6);
            }
        } else if (command === "TurnLeft" || command === "TurnRight") {
            this.orbit(command === "TurnLeft" ? -15 : 15, 0);
        } else if (command === "+" || command === "=") {
            this.magnify(1.3);
        } else if (command === "-") {
            this.magnify(1 / 1.3);
        } else {
            this.home();
        }
    }

    reveal(button: HTMLElement) {
        const box = button.getBoundingClientRect();

        if (box.left < 0 || box.top < 0 || box.right > this.w || box.bottom > this.h) {
            this.pan(box.left + box.width / 2 - this.w / 2, box.top + box.height / 2 - this.h / 2);
        }
    }
}

function navigate(scene: HTMLElement, signal: AbortSignal) {
    const world = scene.querySelector<HTMLElement>(".world");
    const viewport = scene.querySelector<HTMLElement>(".viewport");
    const menu = scene.querySelector("details");

    if (world === null || viewport === null || menu === null) {
        throw new Error("Missing room controls.");
    }

    const camera = new Camera(scene, world);
    const resize = new ResizeObserver(() => camera.resize());
    resize.observe(scene);
    camera.resize();
    const pointers = new Map<number, PointerEvent>();
    let dragged = false;
    let panning = false;
    let startX = 0;
    let startY = 0;
    let repeat = 0;

    const groups = new Map<View, HTMLElement[]>();

    for (const face of world.querySelectorAll<HTMLElement>("[data-view], [data-face]")) {
        const view = face.dataset.view ?? face.dataset.face;

        if (!isView(view)) {
            continue;
        }

        const group = groups.get(view);

        if (group !== undefined) {
            group.push(face);
        } else {
            groups.set(view, [face]);
        }
    }

    const none: HTMLElement[] = [];
    let highlighted = none;

    const highlight = (view?: View) => {
        const next = view === undefined ? none : (groups.get(view) ?? none);

        if (next === highlighted) {
            return;
        }

        for (const face of highlighted) {
            face.classList.remove("lit");
        }

        highlighted = next;

        for (const face of next) {
            face.classList.add("lit");
        }
    };

    const preview = (event: Event) => {
        const face = isElement(event.target)
            ? event.target.closest<HTMLElement>("[data-view], [data-face]")
            : null;

        const view = face?.dataset.view ?? face?.dataset.face;

        highlight(isView(view) ? view : undefined);
    };

    scene.addEventListener(
        "pointerover",
        (event) => {
            if (event.pointerType !== "touch" && pointers.size === 0) {
                preview(event);
            }
        },
        { signal },
    );
    scene.addEventListener("pointerleave", () => highlight(), { signal });
    scene.addEventListener(
        "focusin",
        (event) => {
            if (isElement(event.target) && event.target.matches(":focus-visible")) {
                if (world.contains(event.target)) {
                    camera.reveal(event.target);
                }

                preview(event);
            }
        },
        { signal },
    );
    scene.addEventListener("focusout", () => highlight(), { signal });
    window.addEventListener(
        "click",
        (event) => {
            if (!isElement(event.target) || !scene.contains(event.target)) {
                return;
            }

            highlight();

            const target = event.target.closest<HTMLElement>(
                ".target, .face, .cat, .chair, .fixture",
            );

            if (target === null) {
                scene.style.removeProperty("transform-origin");

                return;
            }

            const box = target.getBoundingClientRect();
            scene.style.transformOrigin = `${box.left + box.width / 2}px ${box.top + box.height / 2}px`;
        },
        { signal, capture: true },
    );

    window.addEventListener(
        "keydown",
        (event) => {
            if (scene.inert || event.ctrlKey || event.metaKey || event.altKey) {
                return;
            }

            if (event.key === "Escape") {
                menu.open = false;
            }

            if (isCameraCommand(event.key)) {
                camera.command(event.key, event.shiftKey ? "pan" : "orbit");
                event.preventDefault();
            }
        },
        { signal },
    );
    window.addEventListener(
        "pointerdown",
        (event) => {
            if (!event.composedPath().includes(menu)) {
                menu.open = false;
            }
        },
        { signal },
    );
    menu.querySelector("nav")?.addEventListener(
        "click",
        () => {
            menu.open = false;
        },
        { signal },
    );

    viewport.addEventListener(
        "pointerdown",
        (event) => {
            if (event.button !== 0 || pointers.size >= 2) {
                return;
            }

            startX = event.clientX;
            startY = event.clientY;
            dragged = pointers.size > 0;
            panning = event.shiftKey;
            pointers.set(event.pointerId, event);

            if (isElement(event.target)) {
                event.target.setPointerCapture(event.pointerId);
            }
        },
        { signal },
    );
    viewport.addEventListener(
        "pointermove",
        (event) => {
            const prev = pointers.get(event.pointerId);

            if (prev === undefined) {
                return;
            }

            const x = event.clientX;
            const y = event.clientY;

            if (!dragged && Math.hypot(x - startX, y - startY) < 5) {
                return;
            }

            if (!dragged) {
                highlight();

                // A face can turn away and disappear while the pointer is still down.
                if (isElement(event.target) && event.target.hasPointerCapture(event.pointerId)) {
                    viewport.setPointerCapture(event.pointerId);
                }
            }

            dragged = true;
            viewport.classList.add("dragging");
            pointers.set(event.pointerId, event);

            if (pointers.size === 1) {
                if (panning) {
                    camera.pan(prev.clientX - x, prev.clientY - y);
                } else {
                    camera.orbit((prev.clientX - x) * 0.45, (prev.clientY - y) * 0.22);
                }

                return;
            }

            for (const other of pointers.values()) {
                if (other === event) {
                    continue;
                }

                const ox = other.clientX;
                const oy = other.clientY;
                const before = Math.hypot(prev.clientX - ox, prev.clientY - oy);
                camera.pan((prev.clientX - x) / 2, (prev.clientY - y) / 2);

                if (before > 0) {
                    camera.magnify(Math.hypot(x - ox, y - oy) / before, (x + ox) / 2, (y + oy) / 2);
                }
            }
        },
        { signal },
    );

    const release = (event: PointerEvent) => {
        pointers.delete(event.pointerId);

        if (pointers.size === 0) {
            viewport.classList.remove("dragging");
        }
    };

    viewport.addEventListener(
        "lostpointercapture",
        (event) => {
            if (!viewport.hasPointerCapture(event.pointerId)) {
                release(event);
            }
        },
        { signal },
    );
    viewport.addEventListener("pointercancel", release, { signal });
    viewport.addEventListener("pointerup", release, { signal });
    // Effect UI delegates clicks in capture on the app root, before the viewport.
    window.addEventListener(
        "click",
        (event) => {
            if (dragged && event.detail !== 0 && event.composedPath().includes(viewport)) {
                event.stopPropagation();
            }
        },
        { signal, capture: true },
    );
    viewport.addEventListener(
        "wheel",
        (event) => {
            event.preventDefault();
            const pixels = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
            camera.magnify(
                Math.exp(-clamp(pixels, -150, 150) * 0.0025),
                event.clientX,
                event.clientY,
            );
        },
        { signal, passive: false },
    );

    function stop() {
        window.clearTimeout(repeat);
    }

    window.addEventListener("blur", stop, { signal });

    for (const button of scene.querySelectorAll<HTMLButtonElement>("[data-camera]")) {
        const key = button.dataset.camera;

        if (!isCameraCommand(key)) {
            continue;
        }

        const activate = () => camera.command(key, "pan");
        let held = false;

        button.addEventListener(
            "click",
            (event) => {
                if (!held || event.detail === 0) {
                    activate();
                }
            },
            { signal },
        );

        if (!isDirection(key) && key !== "TurnLeft" && key !== "TurnRight") {
            continue;
        }

        button.addEventListener(
            "pointerdown",
            (event) => {
                if (event.button !== 0 || !event.isPrimary) {
                    return;
                }

                held = false;
                stop();
                button.setPointerCapture(event.pointerId);
                repeat = window.setTimeout(() => {
                    held = true;
                    activate();
                    repeat = window.setInterval(activate, 105);
                }, 350);
            },
            { signal },
        );
        button.addEventListener("pointerup", stop, { signal });
        button.addEventListener("pointercancel", stop, { signal });
        button.addEventListener("lostpointercapture", stop, { signal });
    }

    signal.addEventListener("abort", () => {
        stop();
        resize.disconnect();
        camera.dispose();
    });
}

class StudioScene extends HTMLElement {
    private controller?: AbortController;
    private origin?: HTMLElement;

    set inspecting(value: boolean) {
        if (value === this.inert) {
            return;
        }

        if (value) {
            this.leaveRoom();
        } else {
            this.returnToRoom();
        }
    }

    // Remembers what opened the close-up so closing it can hand focus back.
    private leaveRoom() {
        const focused =
            this.querySelector<HTMLElement>(".target:focus, .cat:focus") ??
            this.querySelector<HTMLElement>("summary");

        if (focused !== null) {
            this.origin = focused;
        }

        this.inert = true;
    }

    private returnToRoom() {
        this.inert = false;
        this.origin?.focus({ preventScroll: true });

        if (!motion.matches) {
            waapi.animate(this, {
                transform: ["scale(1.12)", "scale(1)"],
                duration: 260,
                ease: "outCubic",
            });
        }
    }

    connectedCallback() {
        queueMicrotask(() => {
            if (!this.isConnected || this.controller !== undefined) {
                return;
            }

            this.controller = new AbortController();
            navigate(this, this.controller.signal);
        });
    }

    disconnectedCallback() {
        this.controller?.abort();
        delete this.controller;
    }
}

class StudioPov extends HTMLElement {
    static get observedAttributes() {
        return ["class"];
    }

    attributeChangedCallback(_name: string, previous: MutationRecord["oldValue"]) {
        if (previous !== "desk") {
            return;
        }

        queueMicrotask(() => {
            this.querySelector<HTMLElement>(".back")?.focus({ preventScroll: true });
            const desk = this.querySelector<HTMLElement>(".workstation");

            if (desk !== null && !motion.matches) {
                desk.style.transformOrigin = this.classList.contains("portfolio")
                    ? "41.5% 31%"
                    : "83.4% 30%";
                waapi.animate(desk, {
                    transform: ["scale(.78)", "scale(1)"],
                    duration: 270,
                    ease: "outExpo",
                });
            }
        });
    }

    connectedCallback() {
        queueMicrotask(() => {
            if (!this.isConnected) {
                return;
            }

            const desk = this.querySelector(".desk-scroll");

            if (desk !== null) {
                desk.scrollLeft = (desk.scrollWidth - desk.clientWidth) / 2;
            }

            (
                this.querySelector<HTMLElement>(".pet") ?? this.querySelector<HTMLElement>(".back")
            )?.focus({ preventScroll: true });
            const scene = this.parentElement?.querySelector<HTMLElement>("studio-scene");

            if (scene !== null && scene !== undefined) {
                this.style.transformOrigin = scene.style.transformOrigin;
            }

            if (!motion.matches) {
                waapi.animate(this, {
                    transform: ["scale(.88)", "scale(1)"],
                    opacity: [0, 1],
                    duration: 300,
                    ease: "outExpo",
                });
            }
        });
    }
}

customElements.define("studio-scene", StudioScene);

customElements.define("studio-pov", StudioPov);
