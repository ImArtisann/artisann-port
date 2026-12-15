const reduced = matchMedia("(prefers-reduced-motion: reduce)");

// Which cat of a pair is being petted; the stylesheet picks its sprite by `--side`.
type Side = "left" | "right";

const sideIndex = { left: "0", right: "1" } as const satisfies Record<Side, string>;

// A new touch restarts the purr; continuing one only keeps it going.
type Touch = "press" | "continue";

class PetPortrait extends HTMLElement {
    private frame = 0;
    private controller?: AbortController;

    connectedCallback() {
        const controller = new AbortController();
        this.controller = controller;
        const { signal } = controller;
        const paired = this.hasAttribute("data-pair");
        const sleepy = this.hasAttribute("data-sleeping");
        const beat = sleepy ? 110 : 78;
        let side: Side = "left";
        let started = 0;
        let contact = 0;
        let lastPose = -1;

        const point = (event: PointerEvent) => {
            const rect = this.getBoundingClientRect();
            const x = Math.max(0, Math.min(1, (event.clientX - rect.x) / rect.width));
            const y = Math.max(0, Math.min(1, (event.clientY - rect.y) / rect.height));
            this.style.setProperty("--paw-x", `${x * 100}%`);
            this.style.setProperty("--paw-y", `${y * 100}%`);

            if (
                paired &&
                (event.type === "pointerdown" || this.hasPointerCapture(event.pointerId))
            ) {
                side = x < 0.5 ? "left" : "right";
            }
        };

        const draw = (now: number) => {
            const elapsed = now - started;
            const release = now - contact;
            let frame = 3;

            if (!reduced.matches) {
                if (elapsed < beat * 2) {
                    frame = elapsed < beat ? 1 : 2;
                } else if (release < beat * 3) {
                    frame = Math.cos(elapsed / beat) < 0 ? 4 : 3;
                } else {
                    frame = Math.max(0, 4 - Math.floor((release - beat * 3) / beat));
                }
            }

            if (frame !== lastPose) {
                this.style.setProperty("--frame", String(frame));
                lastPose = frame;
            }

            if (release < beat * 7) {
                this.frame = requestAnimationFrame(draw);
            } else {
                this.frame = 0;
                this.classList.remove("purring");
                this.style.removeProperty("--frame");
            }
        };

        const stroke = (touch: Touch) => {
            const changed = this.style.getPropertyValue("--side") !== sideIndex[side];
            this.style.setProperty("--side", sideIndex[side]);
            contact = performance.now();

            if (this.frame !== 0) {
                if (touch === "press" || changed || contact - started > beat * 6) {
                    started = contact;

                    for (const pulse of this.querySelector(".purr")?.getAnimations() ?? []) {
                        pulse.currentTime = 0;
                    }
                }

                return;
            }

            started = contact;
            lastPose = -1;
            this.classList.add("purring");
            this.frame = requestAnimationFrame(draw);
        };

        this.addEventListener(
            "pointerdown",
            (event) => {
                if (!event.isPrimary || event.button !== 0) {
                    return;
                }

                point(event);
                this.setPointerCapture(event.pointerId);
                stroke("press");
            },
            { signal },
        );
        this.addEventListener(
            "pointermove",
            (event) => {
                if (!event.isPrimary) {
                    return;
                }

                point(event);

                if (this.hasPointerCapture(event.pointerId)) {
                    stroke("continue");
                }
            },
            { signal },
        );

        const restHand = () => {
            this.style.removeProperty("--paw-x");
            this.style.removeProperty("--paw-y");
        };

        this.addEventListener("pointerleave", restHand, { signal });
        this.addEventListener(
            "keydown",
            (event) => {
                if (paired && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
                    side = event.key === "ArrowLeft" ? "left" : "right";
                    this.style.setProperty("--side", sideIndex[side]);
                } else if (event.key === "Enter" || event.key === " ") {
                    stroke(event.repeat ? "continue" : "press");
                } else {
                    return;
                }

                restHand();
                event.preventDefault();
            },
            { signal },
        );
        this.addEventListener(
            "click",
            (event) => {
                if (event.detail === 0) {
                    stroke("press");
                }
            },
            { signal },
        );
    }

    disconnectedCallback() {
        this.controller?.abort();
        cancelAnimationFrame(this.frame);
        this.frame = 0;
    }
}

customElements.define("pet-portrait", PetPortrait);
