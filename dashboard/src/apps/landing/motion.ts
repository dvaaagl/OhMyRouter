import { useEffect, type RefObject } from "react";

import { mountLiquidGlass } from "./liquid-glass";

function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/**
 * The page's motion layer, all in one place and all opt-out under reduced motion:
 * - `[data-reveal]` elements rise in once as they enter the viewport (content stays visible
 *   without JavaScript, because the hidden state only applies once `html.js-motion` is set);
 * - `[data-spot]` elements track the pointer through `--mx`/`--my` for their specular light;
 * - `[data-magnetic]` controls lean a little toward the pointer;
 * - `[data-tilt]` (the router map) stands up from a 3D tilt as it scrolls into view;
 * - the header tightens once the page scrolls;
 * - `[data-lg]` panes get the refraction filter where the browser can draw it.
 *
 * @param root The landing page's root element.
 */
export function useLandingMotion(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const node = root.current;
    if (node === null) return;
    const html = document.documentElement;
    const cleanups: Array<() => void> = [];
    const reduced = prefersReducedMotion();

    // Header state works with or without motion.
    const onScroll = (): void => {
      html.toggleAttribute("data-scrolled", window.scrollY > 24);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    cleanups.push(() => window.removeEventListener("scroll", onScroll));

    // Pointer light on glass.
    const onPointer = (event: PointerEvent): void => {
      const target = (event.target as Element | null)?.closest<HTMLElement>("[data-spot]");
      if (target === null || target === undefined) return;
      const rect = target.getBoundingClientRect();
      target.style.setProperty("--mx", `${event.clientX - rect.left}px`);
      target.style.setProperty("--my", `${event.clientY - rect.top}px`);
    };
    window.addEventListener("pointermove", onPointer, { passive: true });
    cleanups.push(() => window.removeEventListener("pointermove", onPointer));

    cleanups.push(mountLiquidGlass(node));

    // Without IntersectionObserver nothing could reveal, so the page stays static and fully visible.
    if (!reduced && typeof IntersectionObserver === "function") {
      html.classList.add("js-motion");
      cleanups.push(() => html.classList.remove("js-motion"));

      const revealer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            entry.target.classList.add("in");
            revealer.unobserve(entry.target);
          }
        },
        { rootMargin: "0px 0px -8% 0px", threshold: 0.12 },
      );
      // Looping micro-animations only run while their tile is on screen.
      const player = new IntersectionObserver((entries) => {
        for (const entry of entries) entry.target.classList.toggle("is-playing", entry.isIntersecting);
      });
      const watched = new WeakSet<Element>();
      // Plans and other live content render after the store loads, so new nodes are picked up too.
      const scan = (): void => {
        node.querySelectorAll("[data-reveal]").forEach((item) => {
          if (watched.has(item)) return;
          watched.add(item);
          revealer.observe(item);
        });
        node.querySelectorAll("[data-play]").forEach((item) => {
          if (watched.has(item)) return;
          watched.add(item);
          player.observe(item);
        });
      };
      scan();
      const mutations = new MutationObserver(scan);
      mutations.observe(node, { childList: true, subtree: true });
      cleanups.push(() => {
        mutations.disconnect();
        revealer.disconnect();
        player.disconnect();
      });

      if (window.matchMedia?.("(pointer: fine)").matches === true) {
        let current: HTMLElement | null = null;
        const release = (): void => {
          if (current !== null) current.style.transform = "";
          current = null;
        };
        const move = (event: PointerEvent): void => {
          const magnet = (event.target as Element | null)?.closest<HTMLElement>("[data-magnetic]") ?? null;
          if (magnet !== current) release();
          if (magnet === null) return;
          current = magnet;
          const rect = magnet.getBoundingClientRect();
          const dx = event.clientX - (rect.left + rect.width / 2);
          const dy = event.clientY - (rect.top + rect.height / 2);
          magnet.style.transform = `translate3d(${(dx * 0.18).toFixed(1)}px, ${(dy * 0.28).toFixed(1)}px, 0)`;
        };
        window.addEventListener("pointermove", move, { passive: true });
        cleanups.push(() => {
          window.removeEventListener("pointermove", move);
          release();
        });
      }

      const tilt = node.querySelector<HTMLElement>("[data-tilt]");
      if (tilt !== null && window.innerWidth >= 768) {
        let frame = 0;
        const update = (): void => {
          frame = 0;
          const rect = tilt.getBoundingClientRect();
          const view = window.innerHeight;
          // 0 while the panel's top sits at the bottom of the screen, 1 once it reaches 30% from the top.
          const progress = Math.min(1, Math.max(0, (view - rect.top) / (view * 0.7)));
          tilt.style.setProperty("--tilt", progress.toFixed(3));
        };
        const request = (): void => {
          if (frame === 0) frame = requestAnimationFrame(update);
        };
        update();
        window.addEventListener("scroll", request, { passive: true });
        window.addEventListener("resize", request);
        cleanups.push(() => {
          cancelAnimationFrame(frame);
          window.removeEventListener("scroll", request);
          window.removeEventListener("resize", request);
          tilt.style.removeProperty("--tilt");
        });
      }
    }

    return () => cleanups.forEach((cleanup) => cleanup());
  }, [root]);
}
