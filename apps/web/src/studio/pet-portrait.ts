const reduced = matchMedia("(prefers-reduced-motion: reduce)");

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
        let side = 0;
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
                side = x < 0.5 ? 0 : 1;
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

        const stroke = (press = true) => {
            const changed = this.style.getPropertyValue("--side") !== String(side);
            this.style.setProperty("--side", String(side));
            contact = performance.now();

            if (this.frame !== 0) {
                if (press || changed || contact - started > beat * 6) {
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
                stroke();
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
                    stroke(false);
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
                    side = event.key === "ArrowLeft" ? 0 : 1;
                    this.style.setProperty("--side", String(side));
                } else if (event.key === "Enter" || event.key === " ") {
                    stroke(!event.repeat);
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
                    stroke();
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
