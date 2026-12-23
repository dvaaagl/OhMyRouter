/** Most glass panes one frame can draw; panes outside the canvas are skipped first. */
export const MAX_PANES = 10;
/** Most text blocks one frame can keep clear of strands. */
export const MAX_QUIET = 8;

/** One triangle that covers the whole canvas. */
export const VERTEX_SHADER = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

/**
 * The page's single light world, in document pixels. Strands of requests fan in from the top,
 * pass through the glass router mark, then run down behind every pane to the closing mark.
 * Panes and marks refract that procedural world directly, so the glass needs no backdrop-filter
 * and looks the same in every browser.
 */
export const FRAGMENT_SHADER = `#version 300 es
precision highp float;
out vec4 outColor;
uniform float uScale;
uniform vec2 uSize;
uniform float uTop;
uniform float uTime;
uniform float uDark;
uniform vec2 uLight;
uniform vec4 uMark[2];
uniform vec4 uPane[${MAX_PANES}];
uniform vec2 uPaneInfo[${MAX_PANES}];
uniform int uCount;
uniform vec4 uQuiet[${MAX_QUIET}];
uniform int uQuietCount;
/* Distance the packets have travelled; runs faster while the page scrolls. */
uniform float uFlow;
/* The failover board: top and bottom of its pane, then each route as 0 down, 1 spare, 2 live. */
uniform vec2 uBoard;
uniform vec3 uRoutes;
/* A click: x, y and age in seconds. */
uniform vec3 uWave;
/* The cursor in document pixels, and how present it is. */
uniform vec3 uPointer;
/* The cursor's own drop of glass: x, y and size from 0 to 1. */
uniform vec3 uDrop;
/* How far each mark has been turned by scrolling. */
uniform vec2 uTurn;
/* How far scrolling bows the panes, in pixels. */
uniform float uFlex;
/* A pulled mark, in mark units: the pull, then the point that was grabbed. */
uniform vec4 uPull;
uniform float uPulled;
vec4 pull = vec4(0.0);

/* How visible strands are at this pixel; text outside the panes sets it low. */
float strands = 1.0;

const vec3 BLUE = vec3(0.20, 0.29, 1.0);
const vec3 SKY = vec3(0.16, 0.62, 1.0);
const vec3 TEAL = vec3(0.0, 0.80, 0.68);
const vec3 RED = vec3(0.93, 0.20, 0.26);

float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float smax(float a, float b, float k) { return -smin(-a, -b, k); }

float axis(float y) {
  float W = uSize.x;
  float sway = W * 0.5 + W * 0.33 * sin((y - uMark[0].y) / 860.0 + 1.1);
  float x = mix(uMark[0].x, sway, smoothstep(0.0, 760.0, y - uMark[0].y));
  x = mix(x, uMark[0].x - W * 0.10, smoothstep(0.0, uMark[0].y + 200.0, uMark[0].y - y));
  return mix(x, uMark[1].x, smoothstep(uMark[1].y - 900.0, uMark[1].y - 60.0, y));
}
float spread(float y) {
  float W = uSize.x;
  float open = clamp(W * 0.19, 110.0, 270.0);
  float up = max(0.0, uMark[0].y - y) / max(uMark[0].y, 1.0);
  float s = mix(uMark[0].z * 0.62, open, smoothstep(0.0, 620.0, y - uMark[0].y)) + pow(up, 1.7) * W * 0.55;
  return mix(s, uMark[1].z * 0.62, smoothstep(uMark[1].y - 700.0, uMark[1].y, y));
}

vec3 world(vec2 p, float blur) {
  vec3 base = mix(vec3(0.945, 0.957, 0.980), vec3(0.020, 0.027, 0.047), uDark);
  if (uWave.z < 2.5) {
    vec2 away = p - uWave.xy;
    float r = length(away);
    float front = r - uWave.z * 620.0;
    p -= away / max(r, 1.0) * exp(-front * front / 5200.0) * exp(-uWave.z * 1.7) * 26.0;
  }
  float s = spread(p.y);
  float u = (p.x - axis(p.y)) / s;
  u += 0.045 * sin(p.y * 0.0042 + u * 3.0 + uTime * 0.22);
  float phase = 0.5 + 0.5 * sin(p.y / 640.0 + 0.6 + u * 0.7);
  vec3 tint = mix(BLUE, mix(SKY, TEAL, phase), 0.25 + 0.65 * phase);
  float glow = exp(-u * u * 1.15);
  vec3 col = mix(base, mix(base, tint, 0.34), glow * (1.0 - uDark));
  col += tint * glow * 0.20 * uDark;

  float lanes = 15.0;
  float k = floor(u * lanes + 0.5);
  float dist = abs(u * lanes - k) / lanes * s;
  float h = hash(k + 3.0);
  float width = 0.55 + 0.55 * h;
  float line = (width / (width + blur * 0.55)) * (1.0 - smoothstep(width, width + 1.0 + blur, dist));
  line *= 1.0 - smoothstep(0.62, 1.06, abs(u));
  line *= strands;
  // From the board down, every strand belongs to one of its three routes.
  float third = k - 3.0 * floor(k / 3.0);
  float route = third < 0.5 ? uRoutes.x : third < 1.5 ? uRoutes.y : uRoutes.z;
  float near = smoothstep(uBoard.x - 240.0, uBoard.x, p.y) * (1.0 - smoothstep(uBoard.y + 500.0, uBoard.y + 1100.0, p.y));
  float dead = (1.0 - clamp(route, 0.0, 1.0)) * near;
  float live = clamp(route - 1.0, 0.0, 1.0);
  float run = fract((p.y - uFlow * (70.0 + 110.0 * h)) / (620.0 + 520.0 * h) + h * 7.0);
  float head = smoothstep(0.72, 1.0, run);
  head *= head * (1.0 - smoothstep(0.965 - blur * 0.012, 1.0, run));
  head = mix(head, live * (0.30 + 0.70 * head), near);
  vec3 ink = mix(mix(BLUE, TEAL, step(0.55, h)), SKY, step(0.82, h));
  vec3 rest = mix(mix(base, BLUE, 0.42), mix(base, vec3(0.45, 0.58, 1.0), 0.34), uDark);
  rest = mix(rest, mix(base, RED, 0.72), dead);
  vec3 lit = mix(ink, mix(ink, vec3(1.0), 0.45), uDark);
  col = mix(col, mix(rest, lit, head), line * mix(0.55, 1.0, head));
  col = mix(col, lit, head * exp(-dist * dist / (30.0 + blur * 20.0)) * (1.0 - smoothstep(0.62, 1.06, abs(u))) * 0.32 * strands);
  return col;
}

float boxSdf(vec2 p, vec2 half_, float r) {
  vec2 q = abs(p) - half_ + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

/* A pane is soft: it lags behind the scroll in the middle and leans out towards the cursor. */
float paneSdf(vec2 q, vec2 half_, float r, vec2 hand) {
  float across = q.x / half_.x;
  q.y -= uFlex * max(0.0, 1.0 - across * across);
  return boxSdf(q, half_, r) - 7.0 * uPointer.z * exp(-dot(q - hand, q - hand) / 7000.0);
}

/* The logo as distances: a petal is a ring sector cut by two straight edges. */
float petal(vec2 q) {
  float ring = abs(length(q) - 72.5) - 25.5;
  float cutA = (q.x + q.y + 19.0) * 0.70711;
  float cutB = dot(q - vec2(13.0, -45.17), vec2(0.8583, 0.5132));
  return smax(ring, smax(cutA, cutB, 6.0), 9.0);
}
float markSdf(vec2 q, float gone, float turn, vec3 drop) {
  float free = length(q - drop.xy) - 17.0 * drop.z;
  vec2 held = q - pull.zw - pull.xy * 0.6;
  q -= pull.xy * exp(-dot(held, held) / 5200.0);
  float swing = 0.05 * sin(uTime * 0.5) - gone * 1.5 - turn;
  float c = cos(swing), s = sin(swing);
  q = mat2(c, -s, s, c) * q;
  float breathe = 1.5 + 1.5 * sin(uTime * 0.8);
  float a = petal(q + vec2(0.7, 0.7) * (gone * 70.0 + breathe * 0.4));
  vec2 m = vec2(-q.y, -q.x);
  float b = petal(m + vec2(0.7, 0.7) * (gone * 70.0 + breathe * 0.4));
  float d = length(q - vec2(66.0, -66.0) * (1.0 + gone * 1.1) - vec2(0.7, -0.7) * breathe) - 28.0 * (1.0 - gone * 0.4);
  float k = 7.0 + gone * 60.0;
  float body = smin(smin(a, b, k), d, k);
  return drop.z > 0.02 ? smin(body, free, 34.0 * drop.z) : body;
}

/* Shades one pixel inside glass: bend, split the colour at the rim, frost the middle, light the edge. */
vec3 glass(vec2 p, float d, vec2 n, float bevel, float power, float frost, float body, vec3 fill, float shine) {
  float t = clamp(1.0 + d / bevel, 0.0, 1.0);
  float lens = 1.0 - sqrt(max(0.0, 1.0 - t * t));
  vec2 bend = n * lens * power;
  float blur = frost * (1.0 - 0.85 * t);
  vec3 col;
  if (t > 0.02) {
    col.r = world(p - bend * 0.88, blur).r;
    col.g = world(p - bend, blur).g;
    col.b = world(p - bend * 1.12, blur).b;
  } else {
    col = world(p, blur);
  }
  col = mix(col, fill, body * (1.0 - 0.72 * t * t));
  vec3 normal = normalize(vec3(n * t, sqrt(max(0.02, 1.0 - t * t))));
  vec3 key = normalize(vec3(uLight, 0.75));
  // Measured against the flat middle, so the highlight fades out there instead of ending in a seam.
  vec3 halfway = normalize(key + vec3(0.0, 0.0, 1.0));
  float spec = max(0.0, pow(max(dot(normal, halfway), 0.0), 60.0) - pow(halfway.z, 60.0));
  float facing = dot(n, normalize(uLight));
  float rim = smoothstep(-2.2, -0.4, d);
  float inner = smoothstep(-bevel * 0.5, 0.0, d);
  col += vec3(1.0) * spec * 0.42 * shine;
  col = mix(col, vec3(1.0), rim * mix(0.75, 0.42, uDark) * (0.30 + 0.70 * smoothstep(-0.2, 1.0, abs(facing))));
  col = mix(col, vec3(1.0), inner * inner * max(facing, 0.0) * mix(0.42, 0.13, uDark));
  col *= 1.0 - vec3(1.0, 0.8, 0.35) * inner * max(-facing, 0.0) * mix(0.13, 0.05, uDark);
  return col;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uScale - gl_FragCoord.y) / uScale;
  p.y += uTop;
  for (int i = 0; i < ${MAX_QUIET}; i++) {
    if (i >= uQuietCount) break;
    vec2 q = abs(p - uQuiet[i].xy - uQuiet[i].zw * 0.5) - uQuiet[i].zw * 0.5;
    strands = min(strands, mix(0.10, 1.0, smoothstep(0.0, 80.0, length(max(q, 0.0)))));
  }
  vec3 col = world(p, 0.0);
  strands = 1.0;
  float aa = 0.75 / min(uScale, 1.5);

  for (int i = 0; i < 2; i++) {
    float R = uMark[i].z;
    float here = uMark[i].w;
    if (R < 1.0 || here < 0.01) continue;
    vec2 local = (p - uMark[i].xy) / R * 100.0;
    if (dot(local, local) > 48000.0) continue;
    float unit = R / 100.0;
    float gone = 1.0 - here;
    float turn = i == 0 ? uTurn.x : uTurn.y;
    vec3 drop = vec3((uDrop.xy - uMark[i].xy) / R * 100.0, i == 0 ? uDrop.z : 0.0);
    pull = abs(uPulled - float(i)) < 0.5 ? uPull : vec4(0.0);
    float shade = markSdf(local - vec2(0.0, 11.0), gone, turn, drop) * unit;
    col *= 1.0 - mix(vec3(0.24, 0.19, 0.07), vec3(0.42), uDark) * here * exp(-max(shade, 0.0) / (R * 0.13)) * step(0.0, shade + R);
    float d = markSdf(local, gone, turn, drop);
    if (d < 2.0) {
      vec2 e = vec2(0.7, 0.0);
      vec2 grad = vec2(markSdf(local + e.xy, gone, turn, drop) - markSdf(local - e.xy, gone, turn, drop), markSdf(local + e.yx, gone, turn, drop) - markSdf(local - e.yx, gone, turn, drop));
      vec2 n = grad / max(length(grad), 0.0001);
      vec2 seat = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * vec2(66.0, -66.0);
      vec3 hue = mix(BLUE, TEAL, smoothstep(48.0, 20.0, length(local - seat)));
      hue = mix(hue, SKY, drop.z * smoothstep(40.0, 10.0, length(local - drop.xy)));
      vec3 body = glass(p, d * unit, n, 25.0 * unit, R * 0.62, 1.5, mix(0.26, 0.46, uDark), hue, 1.0 + 0.5 * uDark);
      float edge = clamp(1.0 + d / 12.0, 0.0, 1.0);
      body += mix(hue, SKY, 0.4) * edge * edge * 0.42 * uDark;
      col = mix(col, body, (1.0 - smoothstep(-aa, aa, d * unit)) * smoothstep(0.0, 0.25, here));
    }
  }

  for (int i = 0; i < ${MAX_PANES}; i++) {
    if (i >= uCount) break;
    vec2 half_ = uPane[i].zw * 0.5;
    vec2 c = uPane[i].xy + half_;
    float r = uPaneInfo[i].x;
    float here = uPaneInfo[i].y;
    vec2 q = p - c;
    if (abs(q.x) > half_.x + 70.0 || abs(q.y) > half_.y + 100.0) continue;
    vec2 hand = uPointer.xy - c;
    float d = paneSdf(q, half_, r, hand);
    if (d > 0.0) {
      float below = paneSdf(q - vec2(0.0, 20.0), half_ - 6.0, r, hand);
      col *= 1.0 - mix(vec3(0.115, 0.090, 0.035), vec3(0.36), uDark) * here * exp(-max(below, 0.0) / 20.0);
    }
    if (d < 1.5) {
      vec2 e = vec2(0.5, 0.0);
      vec2 n = vec2(0.0, -1.0);
      // Only the bevel needs a direction; the flat middle skips the extra distance lookups.
      if (d > -19.0) {
        vec2 grad = vec2(paneSdf(q + e.xy, half_, r, hand) - paneSdf(q - e.xy, half_, r, hand), paneSdf(q + e.yx, half_, r, hand) - paneSdf(q - e.yx, half_, r, hand));
        n = grad / max(length(grad), 0.0001);
      }
      vec3 fill = mix(vec3(0.985, 0.99, 1.0), vec3(0.050, 0.062, 0.098), uDark);
      vec3 pane = glass(p, d, n, min(17.0, r), 46.0 * here, 9.0 * here, mix(0.70, 0.74, uDark) * here, fill, 1.0 - 0.8 * uDark);
      pane = mix(pane, mix(SKY, vec3(1.0), 0.25), exp(-dot(q - hand, q - hand) / 26000.0) * uPointer.z * mix(0.17, 0.10, uDark));
      col = mix(col, pane, (1.0 - smoothstep(-aa, aa, d)) * smoothstep(0.0, 0.2, here));
    }
  }

  col += (hash(dot(gl_FragCoord.xy, vec2(0.0671, 0.5837))) - 0.5) / 200.0;
  outColor = vec4(col, 1.0);
}`;
