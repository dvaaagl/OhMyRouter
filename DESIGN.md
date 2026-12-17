---
name: Oh My Router
description: One API key, one endpoint, many AI providers - the public landing page in the console's Indigo Glass.
colors:
  page-dark: "#05060a"
  page-light: "#e4eaf4"
  glass-fill-dark: "rgba(18, 20, 28, 0.44)"
  glass-fill-strong-dark: "rgba(24, 26, 36, 0.62)"
  glass-fill-light: "rgba(255, 255, 255, 0.4)"
  glass-fill-strong-light: "rgba(255, 255, 255, 0.6)"
  rim-dark: "rgba(255, 255, 255, 0.1)"
  rim-light: "rgba(255, 255, 255, 0.82)"
  line-dark: "rgba(255, 255, 255, 0.08)"
  line-strong-dark: "rgba(255, 255, 255, 0.16)"
  line-light: "rgba(15, 23, 42, 0.09)"
  line-strong-light: "rgba(15, 23, 42, 0.16)"
  ink-dark: "#f5f5f7"
  ink-2-dark: "#a8a8b3"
  ink-3-dark: "#8c8c98"
  ink-light: "#0f172a"
  ink-2-light: "#475569"
  ink-3-light: "#56627a"
  accent-dark: "#8f8aff"
  accent-fill-dark: "#625bea"
  accent-hover-dark: "#6f68f5"
  accent-soft-dark: "rgba(143, 138, 255, 0.16)"
  accent-light: "#4f46e5"
  accent-hover-light: "#4338ca"
  accent-soft-light: "rgba(79, 70, 229, 0.1)"
  mark-dark: "#8294ff"
  mark-light: "#334bff"
  teal: "#00d6b0"
  teal-ink-dark: "#2ee6c4"
  teal-ink-light: "#047a66"
  down-dark: "#ff6b6b"
  down-light: "#dc2626"
  code-well: "rgba(8, 10, 18, 0.86)"
  code-ink: "#e8e9f1"
  on-accent: "#ffffff"
typography:
  display:
    fontFamily: "Geist, Segoe UI, system-ui, sans-serif"
    fontSize: "clamp(2.6rem, 4.4vw, 4.75rem)"
    fontWeight: 650
    lineHeight: 0.98
    letterSpacing: "-0.04em"
  headline:
    fontFamily: "Geist, Segoe UI, system-ui, sans-serif"
    fontSize: "clamp(2.2rem, 4.6vw, 4rem)"
    fontWeight: 650
    lineHeight: 1.02
    letterSpacing: "-0.04em"
  title:
    fontFamily: "Geist, Segoe UI, system-ui, sans-serif"
    fontSize: "26px"
    fontWeight: 650
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  price:
    fontFamily: "Geist, Segoe UI, system-ui, sans-serif"
    fontSize: "clamp(2.1rem, 3.4vw, 2.75rem)"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.035em"
    fontFeature: "\"tnum\""
  lede:
    fontFamily: "Geist, Segoe UI, system-ui, sans-serif"
    fontSize: "17.5px"
    fontWeight: 400
    lineHeight: 1.55
  body:
    fontFamily: "Geist, Segoe UI, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.6
    fontFeature: "\"cv02\", \"cv03\", \"cv04\", \"cv11\""
  label:
    fontFamily: "Geist, Segoe UI, system-ui, sans-serif"
    fontSize: "14.5px"
    fontWeight: 500
    lineHeight: 1.4
  mono:
    fontFamily: "Geist Mono, ui-monospace, Cascadia Mono, Consolas, monospace"
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.65
rounded:
  control-sm: "10px"
  nav-item: "12px"
  control: "14px"
  node: "16px"
  panel: "20px"
  header: "22px"
  card: "24px"
  map: "28px"
  closing: "32px"
  pill: "999px"
spacing:
  gutter-mobile: "16px"
  grid-gap: "16px"
  gutter: "24px"
  card-pad: "26px"
  block-gap: "44px"
  column-gap: "56px"
  section-mobile: "76px"
  section: "112px"
  container: "1368px"
components:
  button-primary:
    backgroundColor: "{colors.accent-fill-dark}"
    textColor: "{colors.on-accent}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "0 22px"
    height: "48px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover-dark}"
    textColor: "{colors.on-accent}"
  button-glass:
    backgroundColor: "{colors.glass-fill-dark}"
    textColor: "{colors.ink-dark}"
    rounded: "{rounded.control}"
    padding: "0 22px"
    height: "48px"
  button-glass-hover:
    backgroundColor: "{colors.glass-fill-strong-dark}"
  button-small:
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "36px"
  icon-button:
    textColor: "{colors.ink-dark}"
    rounded: "{rounded.control}"
    padding: "0 10px"
    height: "42px"
    width: "42px"
  link-button:
    textColor: "{colors.accent-dark}"
    padding: "4px 2px"
  search-field:
    backgroundColor: "rgba(10, 12, 20, 0.7)"
    textColor: "{colors.ink-dark}"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "44px"
  glass-card:
    backgroundColor: "{colors.glass-fill-dark}"
    textColor: "{colors.ink-dark}"
    rounded: "{rounded.card}"
    padding: "26px"
  glass-card-recommended:
    backgroundColor: "{colors.glass-fill-strong-dark}"
  header-bar:
    backgroundColor: "{colors.glass-fill-strong-dark}"
    rounded: "{rounded.header}"
    padding: "8px 8px 8px 14px"
  nav-link:
    textColor: "{colors.ink-2-dark}"
    rounded: "{rounded.nav-item}"
    padding: "8px 12px"
  chip-accent:
    backgroundColor: "{colors.accent-soft-dark}"
    textColor: "{colors.accent-dark}"
    rounded: "{rounded.pill}"
    padding: "3px 10px"
  status-pill:
    textColor: "{colors.teal-ink-dark}"
    rounded: "{rounded.pill}"
    padding: "0 12px"
    height: "30px"
  code-panel:
    backgroundColor: "{colors.code-well}"
    textColor: "{colors.code-ink}"
    rounded: "{rounded.panel}"
    padding: "18px"
---

# Design System: Oh My Router

## Overview

**Creative North Star: "The Lit Glass Hub"**

The landing page is the router drawn as a place: one lit glass hub carrying the Oh My Router mark, requests entering from a single key and branching to providers, with the active route glowing teal and a fallback standing by. Everything else on the page is made of the same material as that hub: frosted panes floating over a slowly drifting field of indigo, violet, cyan and teal light. The source world is the admin console's Indigo Glass theme (`dashboard/src/index.css`, "Liquid glass - visual layer only"); the landing ships its own mapped copy of those tokens in `dashboard/src/apps/landing/landing.css`, renamed to short roles (`--page`, `--fill`, `--rim`, `--ink`, `--accent`, `--mark`, `--teal`). Dark is the default theme; light is a cool sky mesh, never cream or warm.

Density is generous and developer-direct. Big tight-tracked Geist headlines, short ledes, live data in monospace (model IDs, endpoints, snippets), and real prices in tabular figures. Proof is the live catalog and live plans; the page carries no decorative imagery, no screenshots, no illustrations beyond the router map and the mark.

The landing has one authored motion: the router map's failover cycle (pulse travels, provider drops, hub flashes, legend updates). The ambient light drifts too slowly to read as motion. Everything else is short state transitions.

**Key Characteristics:**
- Frosted glass panes (sheen + fill + white specular top edge + shaded bottom edge + lit rim) over a fixed, composited ambient mesh.
- Indigo accent for action; logo blue (`--mark`) and teal for routes; red only for a provider that is down.
- Geist for everything human, Geist Mono for everything copyable.
- Dark default (#05060a), light alternate (#e4eaf4); both themes are complete.
- One signature motion (the failover), static under reduced motion.

## Colors

A cool, near-monochrome night (or sky) field with one indigo voice for action and the logo's own blue and teal reserved for routing.

### Primary
- **Indigo Glass Accent** (dark `accent-dark` / light `accent-light`): links, the second line of the hero headline, chips, error codes, search focus ring, copy affordances. In dark the readable accent is the lighter periwinkle; the button fill is the deeper `accent-fill-dark`, so text-on-accent keeps contrast.
- **Accent Fill** (`accent-fill-dark` / `accent-light`, hover `accent-hover-*`): the solid body of the primary button and the recommended plan's under-glow.

### Secondary
- **Router Mark Blue** (`mark-dark` / `mark-light`): the logo petals, provider dots at rest, and dashed fallback routes. It follows the theme through `--mark`, so one SVG component serves both logos.

### Tertiary
- **Route Teal** (`teal`): the logo dot, the live route and its travelling pulse, the active provider ring, the live-price dot, and the final checkout step. Teal means "this is the path traffic takes now". For teal text, use `teal-ink-dark` / `teal-ink-light`, never raw `teal` on a light page.
- **Down Red** (`down-dark` / `down-light`): a provider that just failed, in the map and status pill only.

### Neutral
- **Night Field / Sky Mesh** (`page-dark` / `page-light`): page ground under the ambient gradients; also the `theme-color` meta value.
- **Glass Fill** (`glass-fill-*`) and **Strong Glass Fill** (`glass-fill-strong-*`): pane bodies; the strong fill is for the header bar, the router map, the mobile nav sheet and the recommended plan.
- **Rim** (`rim-*`): every pane's 1px border.
- **Lines** (`line-*`, `line-strong-*`): row dividers, section borders, inactive routes, dashed step connector.
- **Ink ramp** (`ink-*`, `ink-2-*`, `ink-3-*`): headings and primary text, body and secondary text, meta and fine print.
- **Code Well** (`code-well`, text `code-ink`): the snippet panels stay dark in both themes.

### Named Rules
**The Route Color Rule.** Teal and mark blue describe routing, not decoration: teal is the live path, dashed mark blue is a standby path, red is a down path. Do not spend them on generic emphasis.

**The One Indigo Rule.** Indigo is the only action color. Every call to action is indigo (filled or glass with an indigo-tinted hover rim); nothing else on the page is filled with accent.

## Typography

**Display Font:** Geist (with Segoe UI, system-ui)
**Body Font:** Geist (with Segoe UI, system-ui), stylistic sets cv02, cv03, cv04, cv11
**Label/Mono Font:** Geist Mono (with ui-monospace, Cascadia Mono, Consolas), ligatures off

**Character:** A single neo-grotesk family set heavy (650) and tightly tracked at size, paired with its mono sibling for anything a developer will copy. Both are self-hosted woff2 with `font-display: swap`.

### Hierarchy
- **Display** (650, clamp(2.6rem, 4.4vw, 4.75rem), 0.98, -0.04em): the hero headline, two stacked lines, the second in accent. The closing card uses the same voice at clamp(2.5rem, 6vw, 5rem).
- **Headline** (650, clamp(2.2rem, 4.6vw, 4rem), 1.02, -0.04em, balanced wrap): section titles, paired with a lede in a 1.5fr / 1fr head row.
- **Title** (650, 24-26px, 1.2, -0.02 to -0.025em): catalog board title, Claude Code row, checkout step titles (clamp(1.25rem, 2vw, 1.6rem)). Plan names and FAQ questions sit lower at 600, 17-18px.
- **Price** (700, clamp(2.1rem, 3.4vw, 2.75rem), 1.1, -0.035em, tabular): plan prices only.
- **Body** (400, 16px, 1.6): running copy; hero body at 18px capped at 34em; FAQ answers capped at 64ch; lede 17.5px capped at 44ch.
- **Label** (500-600, 13-14.5px): nav links, plan rows, captions, board meta, fine print.
- **Mono** (400-500, 12-17px): model IDs, endpoints, code snippets (13.5px / 1.65), step numbers, error codes, the API key node in the map.

### Named Rules
**The Copyable Is Mono Rule.** If a visitor might paste it (model ID, base URL, endpoint, snippet, status code), it is set in Geist Mono. Prose never is.

**The Tabular Money Rule.** Prices, counts and quotas use tabular figures so the plan grid aligns column to column.

## Layout

Content sits in a 1368px container with 24px side gutters (16px at 640px and below). Sections breathe at 112px vertical padding (76px on mobile, 56px on short landscape screens). Grids use 16px gaps between panes and 44-56px between columns.

- **Hero:** two columns, 5.5fr copy / 6.5fr router map, 56px gap, vertically centered; stacks to one column at 1080px.
- **Section head:** 1.5fr headline / 1fr lede, bottom-aligned; stacks at 960px.
- **Plans:** auto-fit grid, 230px minimum per card.
- **Checkout steps:** three columns joined by a dashed connector; becomes a vertical line with left-hanging numbers at 960px.
- **Guide and FAQ:** 1.6fr / 1fr splits; stack at 960px.
- **Header:** sticky floating bar 14px from the top, three-column grid (brand / nav / actions); at 1080px the nav collapses into a glass sheet under the bar.
- Touch targets grow to 44px under `pointer: coarse`; safe-area insets are honored because the page opts into `viewport-fit=cover`.

## Elevation & Depth

Depth is material, not stacking. Every raised surface is a glass pane: backdrop blur (22px, 30px for the strong panes; 14px / 18px on mobile) with 1.8 saturation, a diagonal sheen gradient over a translucent fill, a 1px rim, a white inner top highlight, a faint inner bottom shade, and one soft three-layer drop shadow. The ambient light behind is a fixed, oversized layer with five radial gradients and a light grain, drifting over 42s, so scrolling never repaints it. With `prefers-reduced-transparency`, panes fall back to the opaque page color and the ambient layer is removed; without backdrop-filter support, panes show sheen over the page color.

### Shadow Vocabulary
- **Pane edge** (`box-shadow: inset 0 1px 0 var(--spec), inset 0 -1px 0 var(--shade)`): the specular top and shaded bottom of every glass pane.
- **Card lift, dark** (`0 1px 1px rgba(0,0,0,0.25), 0 10px 30px -6px rgba(0,0,0,0.45), 0 30px 60px -24px rgba(0,0,0,0.5)`): pane shadow in dark.
- **Card lift, light** (`0 1px 1px rgba(15,23,42,0.04), 0 8px 24px -6px rgba(30,41,59,0.12), 0 30px 60px -30px rgba(30,41,59,0.24)`): pane shadow in light.
- **Accent under-glow** (`0 10px 22px -10px` accent-fill at 80%; 14px 28px -12px at 90% on hover; `0 24px 48px -24px` at 65% on the recommended plan): only under indigo-filled or recommended elements.
- **Focus halo** (`0 0 0 4px var(--accent-soft)`): search field focus.

### Named Rules
**The One Material Rule.** A new surface is either a glass pane with the full edge recipe or flat text on the field. No opaque cards, no borderless floating boxes, no second shadow style.

## Shapes

Soft, generous corners that grow with the object: 10px for tabs, 12px nav items, 14px buttons and fields, 16px map nodes, 20px code panels and endpoint lists, 22px header bar, 24px cards and the catalog board, 28px router map, 32px closing card. Pills (999px) for chips, status, and board meta. Circles for checkout step numbers (46px), status dots and the live-price dot. Borders are always 1px; dashed lines are reserved for standby routes and the step connector. The mark itself (two petals and a dot) is the only illustrative geometry, reused large and faint (16% opacity, bleeding off the corner) inside the closing card.

## Components

### Buttons
Lit glass caps: tactile, slightly raised, never flat.
- **Shape:** gently rounded (14px), 48px tall, 22px side padding, 600 15px Geist, 9px icon gap. Small variant 36px, 14px padding.
- **Primary:** indigo fill with a white top-light gradient and a hidden diagonal light band; white text; accent under-glow.
- **Hover / Focus:** lift 1px; the light band sweeps across once (760ms, ease-out-quint `cubic-bezier(0.22, 1, 0.36, 1)`), fill deepens to accent-hover, glow grows. Active presses back to 0 and scales to 0.985. Focus is a 2px accent outline offset 3px.
- **Glass:** pane fill and rim with ink text; hover blends the rim 45% toward accent and switches to the strong fill. Used for secondary actions and non-recommended plan buttons.
- **Icon button:** 42px square, transparent with a line border, mono 12.5px label (language toggle shows ID/EN).
- **Link button:** bare accent text at 600 13px, underline on hover; used for Copy and Show all.

### Chips
- **Style:** accent-soft background, accent text, pill radius, 12-12.5px. Used for the "Recommended" plan flag and the context-size meta on catalog rows (mono).
- **Status pill:** teal-tinted border and fill with teal-ink text and a 7px current-color dot; turns red when a provider is down.

### Cards / Containers
- **Corner Style:** 24px (plans, board), 20px (endpoints, code), 22px (errors), 32px (closing).
- **Background:** glass fill; recommended plan uses the strong fill and an accent-tinted rim.
- **Shadow Strategy:** pane edge + card lift (see Elevation & Depth).
- **Border:** 1px rim; inner dividers are 1px lines.
- **Internal Padding:** 26px cards, 22-24px errors, 16-18px endpoint rows. Plan cards lift 3px on hover.

### Inputs / Fields
- **Style:** catalog search, 44px tall, 14px radius, line-strong border, node fill, leading search icon in ink-3.
- **Focus:** border turns accent and a 4px accent-soft halo appears.

### Navigation
- **Header:** floating glass bar, brand lockup (32px mark + "Oh My Router" at 650 16.5px), centered links (500 14.5px ink-2, hover to ink on a hover tint, 12px radius), actions right (language, theme, Telegram glass button, menu toggle under 1080px).
- **Mobile:** links drop into a glass sheet 8px under the bar; the Telegram header button hides at 640px.

### Router Map (signature)
A 640x400 SVG inside the strong glass pane: client node ("API key") -> rounded glass hub with the mark and wordmark -> three provider nodes. Inactive routes are line-strong; standby routes dashed mark blue; the live route teal with a blurred trail and a travelling pulse (2.1s). Every 4.2s the live provider is marked down (red, 1.5s), the hub flashes teal, and traffic moves to the next provider; the cycle pauses off screen and in hidden tabs, and reduced motion holds the first route static. A bar above names the endpoint; a caption below holds the status pill and legend.

### Code Panel
Always-dark well (code-well, 18px blur) with tabs (cURL / Python / Node, active tab on a white 10% tint) and a Copy link button in a lighter periwinkle. Snippets 13.5px / 1.65 mono.

### Checkout Steps
Numbered glass circles on a dashed connector; the last step's circle fills teal and its title turns teal-ink, because it is where the key arrives.

### FAQ
Native `details` rows divided by line-strong rules, 600 17px questions with a drawn chevron that rotates open (260ms); answers in ink-2. Paired with an error-code pane listing status codes in accent mono.

## Do's and Don'ts

### Do:
- **Do** build every raised surface from the pane recipe: sheen + fill, 1px rim, inset specular top, inset shade bottom, card lift, backdrop blur 22px (30px for strong panes) at saturate 1.8.
- **Do** keep tokens role-named and theme-paired (`--page`, `--fill`, `--rim`, `--ink`, `--accent`, `--mark`, `--teal`), mapped from the console's Indigo Glass rather than invented.
- **Do** use teal only for the live route and the moment the key arrives; use dashed mark blue for standby; use red only for down.
- **Do** set anything copyable in Geist Mono and every price in tabular figures.
- **Do** render the mark through the shared component so petals follow `--mark` (#334BFF light, #8294FF dark) and the dot stays #00D6B0.
- **Do** honor reduced motion (static primary route, no drift) and reduced transparency (opaque panes, no ambient layer).
- **Do** keep the product name as "Oh My Router", with spaces, everywhere it is visible.

### Don't:
- **Don't** use warm or cream grounds in light mode; light is the cool sky mesh (#e4eaf4).
- **Don't** add a second authored animation; the failover is the page's one motion.
- **Don't** fill anything but calls to action with indigo.
- **Don't** introduce opaque cards, hard offset shadows, or a second shadow vocabulary.
- **Don't** add screenshots, stock imagery, testimonials, counts or benchmarks as decoration; proof is the live catalog and live plans.
- **Don't** use a long dash in visible copy; use a plain hyphen.
