import { FRAGMENT_SHADER, MAX_PANES, MAX_QUIET, VERTEX_SHADER } from "./glass-shader";

/** Extra canvas above and below the viewport, so compositor scrolling never uncovers an edge. */
const OVERSCAN = 0.16;
const MAX_PIXELS = 3_200_000;
const UNIFORMS = ["uScale", "uSize", "uTop", "uTime", "uDark", "uLight", "uMark", "uPane", "uPaneInfo", "uCount", "uQuiet", "uQuietCount", "uFlow", "uBoard", "uRoutes", "uWave", "uPointer", "uDrop", "uTurn", "uFlex", "uPull", "uPulled"] as const;

/** One axis of a damped spring; loose enough to wobble when let go. */
interface Spring {
  value: number;
  speed: number;
}

function pullSpring(spring: Spring, target: number, stiffness: number, damping: number, step: number): void {
  spring.speed += ((target - spring.value) * stiffness - spring.speed * damping) * step;
  spring.value += spring.speed * step;
}

interface Presence {
  value: number;
  seen: boolean;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (shader === null) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) === true) return shader;
  if (!gl.isContextLost()) console.warn("Glass shader failed to compile", gl.getShaderInfoLog(shader));
  return null;
}

function link(gl: WebGL2RenderingContext): WebGLProgram | null {
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  const program = gl.createProgram();
  if (vertex === null || fragment === null || program === null) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  return gl.getProgramParameter(program, gl.LINK_STATUS) === true ? program : null;
}

/**
 * Draws the landing's glass world into `canvas`. Every `[data-glass]` element under `root` becomes
 * a refracting pane, every `[data-mark]` element places a glass router mark that can be pulled, and strands fade out
 * behind `[data-quiet]` text. A `[data-board]` element holds the three failover routes ("0 2 1" is
 * down, live, spare) and the strands below it follow them. The canvas lives in
 * document space and is moved with the scroll, so panes stay locked to their content.
 *
 * `html[data-gl]` is set while it runs; without WebGL2 the CSS frosted fallback stays in place.
 *
 * @param canvas The canvas inside a wrapper that spans the whole page.
 * @param root The landing root that holds the marked elements.
 * @param still Draw settled frames only when something changes (reduced motion).
 * @returns A cleanup function.
 */
export function mountGlassWorld(canvas: HTMLCanvasElement, root: HTMLElement, still: boolean): () => void {
  if (typeof WebGL2RenderingContext === "undefined") return () => undefined;
  const context = canvas.getContext("webgl2", { alpha: false, antialias: false, powerPreference: "high-performance" });
  if (context === null) return () => undefined;
  const gl = context;
  const html = document.documentElement;
  const presence = new WeakMap<Element, Presence>();
  const at = new Map<string, WebGLUniformLocation | null>();
  const panes = new Float32Array(MAX_PANES * 4);
  const info = new Float32Array(MAX_PANES * 2);
  const quiet = new Float32Array(MAX_QUIET * 4);
  const marks = new Float32Array(8);
  const light = { x: -0.55, y: -0.85, toX: -0.55, toY: -0.85 };
  const cursor = { x: 0, y: 0, on: 0 };
  const drop = { x: 0, y: 0, size: 0 };
  const wave = { x: 0, y: 0, start: -1e6 };
  const flex: Spring = { value: 0, speed: 0 };
  const pullX: Spring = { value: 0, speed: 0 };
  const pullY: Spring = { value: 0, speed: 0 };
  // A mark can be grabbed and pulled like jelly; the grabbed point is kept while it settles.
  const grab = { index: 0, on: false, x: 0, y: 0, toX: 0, toY: 0, startX: 0, startY: 0 };
  const routes = [1, 1, 1];
  let flow = 20;
  let lastTop = Number.NaN;
  let rush = 0;
  let dark = html.dataset.theme === "dark" ? 1 : 0;
  let quality = 1;
  let frame = 0;
  let last = 0;
  let clock = 0;
  let slow = 0;
  let ready = false;

  const setup = (): boolean => {
    const program = link(gl);
    if (program === null) return false;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "aPos");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    for (const name of UNIFORMS) at.set(name, gl.getUniformLocation(program, name));
    html.dataset.gl = "on";
    return true;
  };

  /** Grows an element's glass from nothing once it is well inside the viewport. */
  const settle = (element: Element, box: DOMRect, step: number, speed: number): number => {
    let entry = presence.get(element);
    if (entry === undefined) {
      entry = { value: still ? 1 : 0, seen: still };
      presence.set(element, entry);
    }
    if (!entry.seen && box.top < window.innerHeight * 0.94 && box.bottom > 0) entry.seen = true;
    if (entry.seen) entry.value += (1 - entry.value) * (1 - Math.exp(-step * speed));
    if (entry.value > 0.999) entry.value = 1;
    return entry.value;
  };

  const draw = (now: number): void => {
    const step = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    const width = html.clientWidth;
    const pageTop = root.getBoundingClientRect().top;
    if (!still) {
      clock += step;
      const velocity = Number.isNaN(lastTop) || step === 0 ? 0 : (pageTop - lastTop) / step;
      const speed = Math.abs(velocity);
      pullSpring(flex, Math.max(-13, Math.min(13, -velocity * 0.007)), 130, 11, step);
      pullSpring(pullX, grab.on ? grab.toX : 0, grab.on ? 260 : 120, grab.on ? 26 : 6, step);
      pullSpring(pullY, grab.on ? grab.toY : 0, grab.on ? 260 : 120, grab.on ? 26 : 6, step);
      rush += (Math.min(speed / 420, 5) - rush) * (1 - Math.exp(-step * 6));
      flow += step * (1 + rush);
    }
    lastTop = pageTop;
    const height = Math.min(Math.ceil(window.innerHeight * (1 + OVERSCAN * 2)), root.offsetHeight);
    const scale = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(MAX_PIXELS / (width * height))) * quality;
    const top = Math.round(Math.max(0, Math.min(-pageTop - window.innerHeight * OVERSCAN, root.offsetHeight - height)));
    const pixelWidth = Math.round(width * scale);
    const pixelHeight = Math.round(height * scale);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    canvas.style.transform = `translate3d(0, ${top}px, 0)`;

    let count = 0;
    root.querySelectorAll<HTMLElement>("[data-glass]").forEach((element) => {
      const box = element.getBoundingClientRect();
      const y = box.top - pageTop;
      if (count >= MAX_PANES || box.width === 0 || y > top + height + 60 || y + box.height < top - 60) return;
      panes.set([box.left, y, box.width, box.height], count * 4);
      info.set([Math.min(Number(element.dataset.glass) || 28, box.height / 2, box.width / 2), settle(element, box, step, 3.2)], count * 2);
      count += 1;
    });
    let hushed = 0;
    root.querySelectorAll<HTMLElement>("[data-quiet]").forEach((element) => {
      const box = element.getBoundingClientRect();
      const y = box.top - pageTop;
      if (hushed >= MAX_QUIET || y > top + height || y + box.height < top) return;
      quiet.set([box.left, y, box.width, box.height], hushed * 4);
      hushed += 1;
    });
    root.querySelectorAll<HTMLElement>("[data-mark]").forEach((element, index) => {
      if (index > 1) return;
      const box = element.getBoundingClientRect();
      marks.set([box.left + box.width / 2, box.top - pageTop + box.height / 2, box.width / 2, settle(element, box, step, 2.1)], index * 4);
    });

    const board = root.querySelector<HTMLElement>("[data-board]");
    const boardBox = board?.getBoundingClientRect();
    (board?.dataset.board ?? "1 1 1").split(" ").forEach((value, index) => {
      routes[index] = (routes[index] ?? 1) + (Number(value) - (routes[index] ?? 1)) * (still ? 1 : 1 - Math.exp(-step * 5));
    });
    // The cursor carries a drop of glass while it is near the hero mark, and the logo swallows it.
    const pointerY = cursor.y - pageTop;
    const reach = Math.hypot(cursor.x - (marks[0] ?? 0), pointerY - (marks[1] ?? 0)) / Math.max(1, marks[2] ?? 1);
    const wanted = cursor.on > 0 && !grab.on && reach < 1.75 ? 1 : 0;
    if (drop.size < 0.02) {
      drop.x = cursor.x;
      drop.y = pointerY;
    }
    drop.size += (wanted - drop.size) * (1 - Math.exp(-step * 6));
    drop.x += (cursor.x - drop.x) * (1 - Math.exp(-step * 9));
    drop.y += (pointerY - drop.y) * (1 - Math.exp(-step * 9));
    const turnHero = still ? 0 : Math.max(0, -pageTop) * 0.0013;
    const turnEnd = still ? 0 : Math.max(-1.4, Math.min(1.4, ((marks[5] ?? 0) + pageTop - window.innerHeight * 0.42) * 0.0016));

    const target = html.dataset.theme === "dark" ? 1 : 0;
    dark += (target - dark) * (still ? 1 : 1 - Math.exp(-step * 9));
    light.x += (light.toX - light.x) * (1 - Math.exp(-step * 5));
    light.y += (light.toY - light.y) * (1 - Math.exp(-step * 5));

    const loc = (name: (typeof UNIFORMS)[number]): WebGLUniformLocation | null => at.get(name) ?? null;
    gl.viewport(0, 0, pixelWidth, pixelHeight);
    gl.uniform1f(loc("uScale"), pixelHeight / height);
    gl.uniform2f(loc("uSize"), width, height);
    gl.uniform1f(loc("uTop"), top);
    gl.uniform1f(loc("uTime"), clock + 20);
    gl.uniform1f(loc("uDark"), dark);
    gl.uniform2f(loc("uLight"), light.x, light.y);
    gl.uniform4fv(loc("uMark"), marks);
    gl.uniform4fv(loc("uPane"), panes);
    gl.uniform2fv(loc("uPaneInfo"), info);
    gl.uniform1i(loc("uCount"), count);
    gl.uniform4fv(loc("uQuiet"), quiet);
    gl.uniform1i(loc("uQuietCount"), hushed);
    gl.uniform1f(loc("uFlow"), flow);
    gl.uniform2f(loc("uBoard"), (boardBox?.top ?? -1e5) - pageTop, (boardBox?.bottom ?? -1e5) - pageTop);
    gl.uniform3f(loc("uRoutes"), routes[0] ?? 1, routes[1] ?? 1, routes[2] ?? 1);
    gl.uniform3f(loc("uWave"), wave.x, wave.y, (now - wave.start) / 1000);
    gl.uniform3f(loc("uPointer"), cursor.x, pointerY, cursor.on);
    gl.uniform3f(loc("uDrop"), drop.x, drop.y, drop.size);
    gl.uniform2f(loc("uTurn"), turnHero, turnEnd);
    gl.uniform1f(loc("uFlex"), flex.value);
    gl.uniform4f(loc("uPull"), pullX.value, pullY.value, grab.x, grab.y);
    gl.uniform1f(loc("uPulled"), grab.index);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const loop = (now: number): void => {
    frame = 0;
    if (!ready) return;
    const gap = now - last;
    // A machine that keeps missing frames gets a softer canvas instead of a stuttering page.
    if (gap > 24 && gap < 200) slow += 1;
    else slow = Math.max(0, slow - 0.5);
    if (slow > 24 && quality > 0.5) {
      quality = Math.max(0.5, quality - 0.2);
      slow = 0;
    }
    draw(now);
    if (!still) frame = window.requestAnimationFrame(loop);
  };
  const wake = (): void => {
    if (frame === 0 && ready && document.visibilityState === "visible") frame = window.requestAnimationFrame(loop);
  };
  const sleep = (): void => {
    if (document.visibilityState === "visible") {
      last = performance.now();
      wake();
      return;
    }
    window.cancelAnimationFrame(frame);
    frame = 0;
  };
  const onPointer = (event: PointerEvent): void => {
    if (grab.on) {
      const unit = 100 / Math.max(1, marks[grab.index * 4 + 2] ?? 1);
      const x = (event.clientX - grab.startX) * unit;
      const y = (event.clientY - grab.startY) * unit;
      // The further it is pulled the more it resists.
      const give = 52 / (52 + Math.hypot(x, y));
      grab.toX = x * give;
      grab.toY = y * give;
    }
    if (event.pointerType !== "mouse") return;
    const x = (event.clientX / window.innerWidth) * 2 - 1;
    const y = (event.clientY / window.innerHeight) * 2 - 1;
    cursor.x = event.clientX;
    cursor.y = event.clientY;
    cursor.on = 1;
    light.toX = x * 0.9;
    light.toY = Math.min(-0.35, y * 0.7 - 0.55);
  };
  const onLeave = (): void => {
    cursor.on = 0;
  };
  const onPress = (event: PointerEvent): void => {
    wave.x = event.clientX;
    wave.y = event.clientY - root.getBoundingClientRect().top;
    wave.start = performance.now();
    const mark = event.target instanceof Element ? event.target.closest("[data-mark]") : null;
    if (mark === null) return;
    const box = mark.getBoundingClientRect();
    grab.index = [...root.querySelectorAll("[data-mark]")].indexOf(mark);
    grab.on = true;
    grab.startX = event.clientX;
    grab.startY = event.clientY;
    grab.x = ((event.clientX - box.left) / box.width) * 200 - 100;
    grab.y = ((event.clientY - box.top) / box.height) * 200 - 100;
    grab.toX = 0;
    grab.toY = 0;
  };
  const onRelease = (): void => {
    grab.on = false;
  };
  const onLost = (event: Event): void => {
    event.preventDefault();
    ready = false;
    delete html.dataset.gl;
  };
  const onRestored = (): void => {
    ready = setup();
    wake();
  };

  ready = setup();
  if (!ready) return () => undefined;
  last = performance.now();
  wake();
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);
  document.addEventListener("visibilitychange", sleep);
  const watchers: Array<{ disconnect: () => void }> = [];
  if (still) {
    window.addEventListener("scroll", wake, { passive: true });
    const size = new ResizeObserver(wake);
    size.observe(root);
    const theme = new MutationObserver(wake);
    theme.observe(html, { attributes: true, subtree: true, attributeFilter: ["data-theme", "data-board"] });
    watchers.push(size, theme);
  } else {
    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("pointerdown", onPress, { passive: true });
    window.addEventListener("pointerup", onRelease);
    window.addEventListener("pointercancel", onRelease);
    html.addEventListener("pointerleave", onLeave);
  }
  return () => {
    ready = false;
    window.cancelAnimationFrame(frame);
    canvas.removeEventListener("webglcontextlost", onLost);
    canvas.removeEventListener("webglcontextrestored", onRestored);
    document.removeEventListener("visibilitychange", sleep);
    window.removeEventListener("scroll", wake);
    window.removeEventListener("pointermove", onPointer);
    window.removeEventListener("pointerdown", onPress);
    window.removeEventListener("pointerup", onRelease);
    window.removeEventListener("pointercancel", onRelease);
    html.removeEventListener("pointerleave", onLeave);
    watchers.forEach((watcher) => watcher.disconnect());
    delete html.dataset.gl;
  };
}
