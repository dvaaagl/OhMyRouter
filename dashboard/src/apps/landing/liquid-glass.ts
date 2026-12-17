/**
 * Sharp liquid glass: every element marked `data-lg` gets its own SVG refraction filter, built
 * from a displacement map drawn at the element's real size and corner radius. The flat middle of
 * the pane shows the page untouched; a band along the rim bends it inward like the edge of a
 * lens, with the three colour channels bent by slightly different amounts.
 *
 * `backdrop-filter: url()` only renders in Chromium, so other engines keep the CSS frosted
 * fallback from landing.css. Phones, reduced motion and reduced transparency skip it too.
 */

const SVG_NS = "http://www.w3.org/2000/svg";
/** Map resolution relative to the element; the filter stretches it back to full size. */
const MAP_SCALE = 0.5;

/** Whether this browser and visitor should get the refraction layer. */
export function canRefract(): boolean {
  if (typeof window === "undefined") return false;
  if (!("userAgentData" in navigator)) return false;
  const media = (query: string): boolean => window.matchMedia?.(query).matches === true;
  if (media("(prefers-reduced-transparency: reduce)") || media("(prefers-reduced-motion: reduce)")) return false;
  if (!media("(pointer: fine)") || window.innerWidth < 900) return false;
  return CSS.supports("backdrop-filter", "blur(1px)") || CSS.supports("-webkit-backdrop-filter", "blur(1px)");
}

function edgeMap(width: number, height: number, radius: number, band: number): string {
  const w = Math.max(8, Math.round(width * MAP_SCALE));
  const h = Math.max(8, Math.round(height * MAP_SCALE));
  const r = Math.min(radius * MAP_SCALE, w / 2, h / 2);
  const depth = Math.max(4, band * MAP_SCALE);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext("2d");
  if (context === null) return "";
  const image = context.createImageData(w, h);
  const cx = w / 2;
  const cy = h / 2;
  const hx = w / 2 - r;
  const hy = h / 2 - r;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const px = x + 0.5 - cx;
      const py = y + 0.5 - cy;
      const qx = Math.abs(px) - hx;
      const qy = Math.abs(py) - hy;
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      const outside = Math.hypot(ox, oy);
      // Signed distance to the rounded rectangle; negative inside.
      const distance = outside + Math.min(Math.max(qx, qy), 0) - r;
      const inset = -distance;
      let dx = 0;
      let dy = 0;
      if (inset > 0 && inset < depth) {
        let nx: number;
        let ny: number;
        if (qx > 0 && qy > 0 && outside > 0) {
          nx = (ox / outside) * Math.sign(px);
          ny = (oy / outside) * Math.sign(py);
        } else if (qx > qy) {
          nx = Math.sign(px);
          ny = 0;
        } else {
          nx = 0;
          ny = Math.sign(py);
        }
        const t = 1 - inset / depth;
        // A lens profile: almost flat inside, steep at the rim.
        const strength = 1 - Math.sqrt(1 - t * t);
        dx = -nx * strength;
        dy = -ny * strength;
      }
      const index = (y * w + x) * 4;
      image.data[index] = Math.round(128 + dx * 127);
      image.data[index + 1] = Math.round(128 + dy * 127);
      image.data[index + 2] = 128;
      image.data[index + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return canvas.toDataURL("image/png");
}

function element<K extends keyof SVGElementTagNameMap>(name: K, attributes: Record<string, string>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

function channel(source: string, result: string, keep: "r" | "g" | "b"): SVGFEColorMatrixElement {
  const rows = { r: "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0", g: "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0", b: "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" };
  return element("feColorMatrix", { in: source, type: "matrix", values: rows[keep], result });
}

function buildFilter(id: string, map: string, width: number, height: number, strength: number): SVGFilterElement {
  const filter = element("filter", { id, x: "0", y: "0", width: String(width), height: String(height), filterUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" });
  filter.append(
    element("feImage", { href: map, x: "0", y: "0", width: String(width), height: String(height), preserveAspectRatio: "none", result: "map" }),
    element("feDisplacementMap", { in: "SourceGraphic", in2: "map", scale: String(strength), xChannelSelector: "R", yChannelSelector: "G", result: "dr" }),
    element("feDisplacementMap", { in: "SourceGraphic", in2: "map", scale: String(strength * 0.94), xChannelSelector: "R", yChannelSelector: "G", result: "dg" }),
    element("feDisplacementMap", { in: "SourceGraphic", in2: "map", scale: String(strength * 0.88), xChannelSelector: "R", yChannelSelector: "G", result: "db" }),
    channel("dr", "cr", "r"),
    channel("dg", "cg", "g"),
    channel("db", "cb", "b"),
    element("feBlend", { in: "cr", in2: "cg", mode: "screen", result: "rg" }),
    element("feBlend", { in: "rg", in2: "cb", mode: "screen" }),
  );
  return filter;
}

/**
 * Attaches refraction filters to every `[data-lg]` element under `root` and keeps them sized.
 *
 * @param root The subtree to scan.
 * @returns A cleanup function that removes the filters and observers.
 */
export function mountLiquidGlass(root: HTMLElement): () => void {
  if (!canRefract()) return () => undefined;
  const svg = element("svg", { width: "0", height: "0", "aria-hidden": "true", focusable: "false" });
  svg.style.position = "absolute";
  svg.style.pointerEvents = "none";
  const defs = element("defs", {});
  svg.append(defs);
  document.body.append(svg);
  document.documentElement.dataset.refract = "on";

  const nodes = Array.from(root.querySelectorAll<HTMLElement>("[data-lg]"));
  const sizes = new Map<HTMLElement, string>();
  const build = (node: HTMLElement, index: number): void => {
    const width = Math.round(node.offsetWidth);
    const height = Math.round(node.offsetHeight);
    if (width === 0 || height === 0) return;
    const key = `${width}x${height}`;
    if (sizes.get(node) === key) return;
    sizes.set(node, key);
    const radius = Number.parseFloat(getComputedStyle(node).borderTopLeftRadius) || 0;
    const band = Number(node.dataset.lgBand ?? "") || Math.min(28, Math.max(12, Math.min(width, height) * 0.22));
    const strength = Number(node.dataset.lgStrength ?? "") || band * 1.6;
    const id = `lg-${index}`;
    defs.querySelector(`#${id}`)?.remove();
    defs.append(buildFilter(id, edgeMap(width, height, radius, band), width, height, strength));
    node.style.setProperty("--lg-filter", `url(#${id})`);
  };
  nodes.forEach(build);
  // Maps are rebuilt once a size settles, never per frame of a resize.
  const pending = new Set<HTMLElement>();
  let timer = 0;
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) pending.add(entry.target as HTMLElement);
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      pending.forEach((node) => build(node, nodes.indexOf(node)));
      pending.clear();
    }, 160);
  });
  nodes.forEach((node) => observer.observe(node));
  return () => {
    window.clearTimeout(timer);
    observer.disconnect();
    nodes.forEach((node) => node.style.removeProperty("--lg-filter"));
    svg.remove();
    delete document.documentElement.dataset.refract;
  };
}
