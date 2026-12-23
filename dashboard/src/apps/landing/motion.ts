import { useEffect, type RefObject } from "react";

import { mountGlassWorld } from "./glass-world";
import { mountLiquidGlass } from "./liquid-glass";

/** Whether the visitor asked for less motion. */
export function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/**
 * The landing's motion layer: the glass world starts behind the page, the `[data-lg]` navigation gets
 * the one filter that refracts real page content, and `html.js-motion` turns on the CSS entrances, so
 * content stays visible without JavaScript.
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
      // The phone buy bar shows between the hero and the closing call, which have their own buttons.
      const rest = html.scrollHeight - window.scrollY - window.innerHeight;
      html.toggleAttribute("data-buy-bar", window.scrollY > window.innerHeight * 0.9 && rest > window.innerHeight * 1.3);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    cleanups.push(() => {
      window.removeEventListener("scroll", onScroll);
      html.removeAttribute("data-scrolled");
      html.removeAttribute("data-buy-bar");
    });

    cleanups.push(mountLiquidGlass(node));

    const canvas = node.querySelector<HTMLCanvasElement>("canvas.world");
    if (canvas !== null) cleanups.push(mountGlassWorld(canvas, node, reducedMotion()));

    if (!reducedMotion()) {
      html.classList.add("js-motion");
      cleanups.push(() => html.classList.remove("js-motion"));
    }

    return () => cleanups.forEach((cleanup) => cleanup());
  }, [rootRef]);
}
