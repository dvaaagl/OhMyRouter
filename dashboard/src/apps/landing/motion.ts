import { useEffect, type RefObject } from "react";

import { mountLiquidGlass } from "./liquid-glass";

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/**
 * The landing's motion layer: `[data-reveal]` blocks rise into focus once when they enter the
 * viewport (the hidden state only applies after `html.js-motion` is set,
 * so content stays visible without JavaScript), the header tightens after the first scroll, and
 * `[data-lg]` panes get their refraction filters.
 *
 * @param rootRef The landing root element.
 */
export function useLandingMotion(rootRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const node = rootRef.current;
    if (node === null) return;
    const html = document.documentElement;
    const cleanups: Array<() => void> = [];

    const onScroll = (): void => {
      if (window.scrollY > 24) html.setAttribute("data-scrolled", "");
      else html.removeAttribute("data-scrolled");
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    cleanups.push(() => {
      window.removeEventListener("scroll", onScroll);
      html.removeAttribute("data-scrolled");
    });

    cleanups.push(mountLiquidGlass(node));

    // A soft light follows the pointer across `[data-sheen]` surfaces, like a lamp moving over glass.
    if (window.matchMedia?.("(pointer: fine)").matches === true && !reducedMotion()) {
      let frame = 0;
      let last: { readonly target: HTMLElement; readonly x: number; readonly y: number } | null = null;
      const paint = (): void => {
        frame = 0;
        if (last === null) return;
        const box = last.target.getBoundingClientRect();
        last.target.style.setProperty("--mx", `${Math.round(last.x - box.left)}px`);
        last.target.style.setProperty("--my", `${Math.round(last.y - box.top)}px`);
      };
      const onMove = (event: PointerEvent): void => {
        const target = (event.target as Element | null)?.closest?.<HTMLElement>("[data-sheen]") ?? null;
        if (target === null) return;
        last = { target, x: event.clientX, y: event.clientY };
        if (frame === 0) frame = window.requestAnimationFrame(paint);
      };
      node.addEventListener("pointermove", onMove, { passive: true });
      cleanups.push(() => {
        node.removeEventListener("pointermove", onMove);
        window.cancelAnimationFrame(frame);
      });
    }

    // Without IntersectionObserver nothing could reveal, so the page stays static and fully visible.
    if (!reducedMotion() && typeof IntersectionObserver === "function") {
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
        { rootMargin: "0px 0px -10% 0px", threshold: 0.08 },
      );
      const watched = new WeakSet<Element>();
      // Package slips render after the store loads, so late nodes are picked up too.
      const scan = (): void => {
        node.querySelectorAll("[data-reveal]").forEach((item) => {
          if (watched.has(item)) return;
          watched.add(item);
          revealer.observe(item);
        });
      };
      scan();
      const mutations = new MutationObserver(scan);
      mutations.observe(node, { childList: true, subtree: true });
      cleanups.push(() => {
        mutations.disconnect();
        revealer.disconnect();
      });
    }

    return () => cleanups.forEach((cleanup) => cleanup());
  }, [rootRef]);
}
