---
name: Oh My Router
description: One API key, one endpoint, many AI providers, printed as a Graphite monochrome thermal receipt.
colors:
  counter: "#050505"
  ink: "#fafafa"
  ink-2: "#a1a1aa"
  ink-3: "#8a8a93"
  line: "rgba(255, 255, 255, 0.11)"
  line-strong: "rgba(255, 255, 255, 0.26)"
  thermal-paper: "#f4f4f5"
  paper-ink: "#0a0a0a"
  paper-ink-2: "#52525b"
  paper-line: "rgba(10, 10, 10, 0.28)"
  device: "#1a1a1d"
  device-edge: "rgba(255, 255, 255, 0.16)"
  glass: "rgba(18, 18, 20, 0.46)"
  glass-hi: "rgba(255, 255, 255, 0.5)"
  glass-lo: "rgba(255, 255, 255, 0.06)"
  drop: "rgba(0, 0, 0, 0.7)"
  counter-light: "#e7e7ea"
  ink-light: "#0a0a0a"
  ink-2-light: "#4b4b53"
  ink-3-light: "#5f5f67"
  line-light: "rgba(10, 10, 10, 0.12)"
  line-strong-light: "rgba(10, 10, 10, 0.3)"
  thermal-paper-light: "#ffffff"
  paper-line-light: "rgba(10, 10, 10, 0.26)"
  device-light: "#0f0f11"
  device-edge-light: "rgba(255, 255, 255, 0.1)"
  glass-light: "rgba(255, 255, 255, 0.4)"
  glass-hi-light: "rgba(255, 255, 255, 1)"
  glass-lo-light: "rgba(255, 255, 255, 0.3)"
  drop-light: "rgba(24, 24, 27, 0.28)"
typography:
  display:
    fontFamily: "Archivo, Arial Narrow, system-ui, sans-serif"
    fontSize: "clamp(3.1rem, 7vw, 6rem)"
    fontWeight: 850
    lineHeight: 0.88
    letterSpacing: "-0.01em"
    fontVariation: "\"wdth\" 66"
  headline:
    fontFamily: "Archivo, Arial Narrow, system-ui, sans-serif"
    fontSize: "clamp(2.5rem, 5.4vw, 4.75rem)"
    fontWeight: 850
    lineHeight: 0.9
    letterSpacing: "-0.005em"
    fontVariation: "\"wdth\" 66"
  title:
    fontFamily: "Archivo, Arial Narrow, system-ui, sans-serif"
    fontSize: "clamp(1.45rem, 2.3vw, 2rem)"
    fontWeight: 800
    lineHeight: 1
    fontVariation: "\"wdth\" 72"
  price:
    fontFamily: "Archivo, Arial Narrow, system-ui, sans-serif"
    fontSize: "clamp(2.6rem, 3.5vw, 3.3rem)"
    fontWeight: 900
    lineHeight: 1
    letterSpacing: "-0.005em"
    fontFeature: "\"tnum\""
    fontVariation: "\"wdth\" 64"
  body:
    fontFamily: "Archivo, Arial Narrow, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 400
    lineHeight: 1.6
    fontVariation: "\"wdth\" 100"
  data:
    fontFamily: "Martian Mono, ui-monospace, Cascadia Mono, Consolas, monospace"
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: 1.75
    fontVariation: "\"wdth\" 78"
  dots:
    fontFamily: "Doto, Martian Mono, ui-monospace, monospace"
    fontSize: "14px"
    fontWeight: 900
    lineHeight: 1.4
    letterSpacing: "0.08em"
  label:
    fontFamily: "Martian Mono, ui-monospace, Cascadia Mono, Consolas, monospace"
    fontSize: "11px"
    fontWeight: 600
    letterSpacing: "0.16em"
    fontVariation: "\"wdth\" 80"
rounded:
  sheet: "0px"
  stamp: "4px"
  tab: "6px"
  nav: "8px"
  tool: "9px"
  button: "10px"
  terminal: "12px"
  bar: "14px"
  lens: "999px"
spacing:
  gutter: "28px"
  gutter-mobile: "18px"
  block: "22px"
  head-gap: "56px"
  section: "150px"
  section-mobile: "104px"
  max: "1320px"
components:
  button-ink:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper-ink}"
    rounded: "{rounded.button}"
    padding: "0 26px"
    height: "54px"
  button-ink-light:
    backgroundColor: "{colors.paper-ink}"
    textColor: "{colors.ink}"
    rounded: "{rounded.button}"
    padding: "0 26px"
    height: "54px"
  button-line:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.button}"
    padding: "0 26px"
    height: "54px"
  button-line-hover:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.counter}"
  button-small:
    rounded: "{rounded.button}"
    padding: "0 16px"
    height: "40px"
  tool:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.tool}"
    padding: "0 10px"
    height: "40px"
  tool-hover:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.counter}"
  nav-link:
    textColor: "{colors.ink-2}"
    rounded: "{rounded.nav}"
    padding: "8px 12px"
  nav-link-hover:
    backgroundColor: "{colors.line}"
    textColor: "{colors.ink}"
  receipt-slip:
    backgroundColor: "{colors.thermal-paper}"
    textColor: "{colors.paper-ink}"
    typography: "{typography.data}"
    rounded: "{rounded.sheet}"
    padding: "30px 22px 24px"
  receipt-row-hover:
    backgroundColor: "{colors.paper-ink}"
    textColor: "{colors.thermal-paper}"
  search-field:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    height: "54px"
  terminal:
    backgroundColor: "{colors.paper-ink}"
    textColor: "{colors.ink}"
    typography: "{typography.data}"
    rounded: "{rounded.terminal}"
    padding: "22px"
  terminal-tab-active:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper-ink}"
    rounded: "{rounded.tab}"
    padding: "0 12px"
    height: "34px"
---

# Design System: Oh My Router

## Overview

**Creative North Star: "The Till Receipt"**

The page is a cashier's counter at night: a black counter (the ground), a till printer, and lit thermal paper that prints in ink. Every proof surface (the hero request log, the live model catalog, the plan slips, the checkout coupons, the endpoints and the error codes) is a sheet of paper laid on the counter, with torn zigzag ends, dashed rules, dotted leaders, double-rule totals and a barcode stub. Everything around the paper is ink on the counter: condensed uppercase price-sign headlines, plain body copy, hairline and dashed rules.

The palette is pinned to the admin console's Graphite theme: no hue anywhere. Hierarchy is carried by scale, condensed width and inversion, never by color. The light theme is the same till under daylight: the counter goes pale grey, the paper goes pure white, and ink stays near-black. Density is receipt-like inside the paper (11 to 13px mono rows, tight 9px row padding) and generous outside it (150px between sections).

Glass is real but rare: a sharp, clear acrylic header bar and one lens over the hero receipt, both refracting only at the rim through an SVG displacement filter. Motion has one grammar: things print. Receipt lines feed in through a stepped clip, a failed provider gets struck through, slips and coupons tear in line by line.

**Key Characteristics:**
- Graphite monochrome in both themes; inversion (ink to paper, paper to ink) is the only emphasis device.
- Thermal paper sheets with torn 14px zigzag ends, square corners, and a long soft drop shadow.
- Archivo condensed (62 to 72 percent width) uppercase for display, Martian Mono for data, Doto dot-matrix for receipt heads and totals.
- Plan slips are physically as long as the days they buy.
- Stepped-clip "printing" entrances; a struck-through provider line is the signature motion.
- Liquid glass only on the header bar and the hero lens.

## Colors

A strictly achromatic Graphite palette: a near-black counter, lit thermal paper, two inks and two greys, with every rule and glass layer expressed as alpha white or alpha black.

### Primary
- **Counter Ink** (`ink`): text and marks on the counter; also the hover fill of line buttons, tools and itemized rows, where it inverts with the counter. In light theme it becomes `ink-light`.
- **Paper Ink** (`paper-ink`): all type and marks printed on paper, the double-rule totals, the inverted active receipt row, the dark final coupon, and the terminal body.

### Neutral
- **Night Counter** (`counter`) / **Daylight Counter** (`counter-light`): the page ground; also the punched holes of the coupon perforation.
- **Lit Thermal Paper** (`thermal-paper`) / **White Roll** (`thermal-paper-light`): every paper sheet. In dark theme the paper stays lit rather than going dark.
- **Ash** (`ink-2`, `ink-2-light`): body copy, ledes, nav links, the tools list.
- **Smoke** (`ink-3`, `ink-3-light`): fine print, section labels, placeholders, struck values on the counter.
- **Faded Print** (`paper-ink-2`): labels and secondary values on paper (key column of key-value rows, meta, footnotes).
- **Hairline** (`line`, `line-light`) and **Rule** (`line-strong`, `line-strong-light`): counter dividers, dashed item rules, FAQ borders, tool outlines.
- **Paper Rule** (`paper-line`, `paper-line-light`): dashed rules and dotted leaders printed on paper.
- **Till Body** (`device`, `device-light`) with **Till Edge** (`device-edge`): the printer housing and the slip rail.
- **Acrylic** (`glass`, `glass-hi`, `glass-lo`, and light variants): the header bar fill, its top highlight and inner rim.
- **Drop** (`drop`, `drop-light`): the single shadow color under paper and devices.

### Named Rules
**The No Hue Rule.** No color enters the landing, not even for success or failure. The logo mark prints in ink through `--mark` and `--mark-dot`; status is shown with outline versus inverted chips and strike-throughs.

**The Inversion Rule.** Emphasis and selection are inversion: a hovered item row turns ink-filled on the counter, a hovered catalog row turns paper-ink-filled on paper, the recommended or final step is a dark coupon, text selection swaps ink and ground. There is no accent to reach for.

## Typography

**Display Font:** Archivo variable (width 62 to 125, weight 100 to 900), with Arial Narrow and system-ui fallback
**Body Font:** Archivo at normal width (100 percent)
**Label/Mono Font:** Martian Mono variable (width 75 to 112.5), with ui-monospace, Cascadia Mono, Consolas
**Dot Font:** Doto (dot-matrix), with Martian Mono fallback

All three are self-hosted from `/fonts/*.woff2` under SIL OFL 1.1.

**Character:** A condensed price-sign grotesque shouting in uppercase against a quiet, narrow monospace that reads like a till roll; Doto supplies the thermal print head's dot lettering only where a real receipt would use it.

### Hierarchy
- **Display** (850, clamp(3.1rem, 7vw, 6rem), 0.88, width 66 percent, uppercase): hero headline only; the second hero line drops to width 62 percent. Closing headline uses 900 at the same scale and 62 percent width.
- **Headline** (850, clamp(2.5rem, 5.4vw, 4.75rem), 0.9, width 66 percent, uppercase, balanced wrap): one per section, paired with a lede.
- **Title** (800 to 850, about 1.45 to 2.4rem, 1.0, width 70 to 72 percent, uppercase): itemized row names, slip names (24px), coupon steps, the Claude Code block.
- **Price** (900, clamp(2.6rem, 3.5vw, 3.3rem), width 64 percent, tabular figures): plan prices on slips.
- **Body** (400, 17px, 1.6): running copy at Ash; hero body 18.5px capped at 54ch, ledes 17.5px at 46ch, item copy 16px at 52ch, FAQ answers 64ch.
- **Data** (400, 12.5 to 13px, 1.6 to 1.75, width 78 percent): every row printed on paper, code, endpoints.
- **Dots** (900, 14 to 23px): receipt brand line, list heads, totals rows, error-table head, coupon numbers.
- **Label** (500 to 600, 10.5 to 11px, 0.14 to 0.3em tracking, uppercase, width 75 to 80 percent): field labels inside the receipt world (endpoint keys, days counter, stamp, printer name, perforation text, the "used in" tools label).

### Named Rules
**The Scale Alone Rule.** Headlines are separated from everything else by size, width and weight, not by color, boxes or decoration.

**The Dot Head Rule.** Doto appears only where a thermal head would print a heading or total; never on the counter, never for running text.

## Layout

A 1320px max container with a 28px gutter (18px under 640px). Sections stack with 150px top padding (104px on mobile); each opens with a two-column head, headline on the left (1.35fr) and lede on the right (1fr), bottom-aligned, 56px apart. Content then sits 56px below.

The hero splits 1.3fr copy to 0.7fr till (minimum 380px), 56px apart; at 1080px the till column narrows to a 360px minimum, and at 900px everything collapses to one column with the till below the copy. Itemized features are a three-column receipt (name, description, value) that becomes two columns at 1080px and one at 640px. Plan slips use an auto-fit grid of 230px minimum hanging from a rail; checkout coupons are three equal columns that stack at 900px. Guide, Claude Code and FAQ blocks are 1.55fr to 1fr splits that stack at 900px. The closing is centered.

Coarse pointers raise every control to 44px.

## Elevation & Depth

Flat counter, lifted paper. The counter itself has no shadows; depth comes from paper sheets and devices casting one long, soft, negatively spread shadow in the Drop color. Glass gets inset rims and a top highlight. There is no hard or offset shadow anywhere.

### Shadow Vocabulary
- **Paper drop** (`box-shadow: 0 30px 46px -30px var(--drop)`; the hero receipt uses `0 30px 50px -30px`, the catalog `0 30px 50px -34px`): every paper sheet.
- **Device** (`box-shadow: inset 0 0 0 1px var(--device-edge), inset 0 1px 0 rgba(255,255,255,0.18), 0 30px 50px -24px var(--drop)`): the till printer; the rail uses `inset 0 0 0 1px var(--device-edge), 0 14px 24px -16px var(--drop)`.
- **Acrylic bar** (`box-shadow: inset 0 0 0 1px var(--glass-lo), inset 0 1px 0 var(--glass-hi), 0 16px 32px -20px var(--drop)`): the header bar, with `backdrop-filter: blur(14px) saturate(1.3)` (blur 3px plus the refraction filter when refraction is on).
- **Ink button lift** (`box-shadow: 0 1px 0 var(--line-strong), 0 14px 28px -18px var(--drop)`, hover `0 20px 34px -18px`): the ink button on the counter only; on paper it has no shadow.

### Named Rules
**The Two Glass Panes Rule.** Liquid glass exists only on the header bar and the hero lens. Refraction is monochrome (one displacement, no channel split), bends only a rim band, and is skipped on non-Chromium engines, coarse pointers, viewports under 900px, reduced motion and reduced transparency, where the bar falls back to frosted acrylic or a solid ground.

## Shapes

Paper is square: sheets have 0 radius, and their ends are torn into 14px wide, 7px deep zigzag teeth drawn by a conic gradient (top and bottom on the hero receipt, bottom on the catalog, slips and coupons). Rules are 1.5px dashed on paper and 1px dashed on the counter; leaders are 1.5px dotted; totals are a 4px double rule. Coupons are joined by a 2px dashed perforation with 18px punched holes cut in the counter color.

Everything you touch on the counter is softly rounded: buttons 10px, tools 9px, nav links 8px, tabs 6px, terminal 12px, header bar 14px. The stamp is a 4px rounded, 2px bordered box rotated -7 degrees. The lens is a full circle.

### Named Rules
**The Torn Not Rounded Rule.** Paper never gets a border radius or a border; its edge is the tear.

## Components

### Buttons
Printed labels, not glossy pills.
- **Shape:** gently rounded (10px), 54px tall, 26px side padding, 1.5px transparent border, Archivo 700 16px at 88 percent width.
- **Ink:** counter-ink fill with paper-ink text on the counter (inverted in light theme); hover lifts 2px with a deeper drop; on paper it becomes a flat paper-ink button.
- **Line:** transparent with a 1.5px ink border; hover fills with ink and inverts the text.
- **Small:** 40px tall, 16px padding, 14px text (header call to action).
- **Active / Disabled:** press nudges down 1px and scales to 0.985; disabled is 55 percent opacity.
- **Link button:** underlined Martian Mono 12.5px, used for "copy" actions.

### Tools (header controls)
40px square-ish, 9px radius, 1px Rule border, Martian Mono 600 12px tracked 0.06em; hover inverts to ink fill.

### Itemized Rows (signature)
The features list printed like a receipt on the counter: 2px ink rule on top, 1px dashed Rule between rows, 30px vertical padding, name, description and a right-aligned code value (struck values use a 2px line-through in Smoke). Hover inverts the whole row to ink. Coarse pointers do not invert.

### Paper Sheets / Containers
- **Corner Style:** square (0) with torn ends.
- **Background:** Lit Thermal Paper; text Paper Ink and Faded Print.
- **Shadow Strategy:** Paper drop (see Elevation).
- **Border:** none.
- **Internal Padding:** 22 to 30px; rows 8 to 15px with dashed Paper Rule separators.

### Catalog List
On paper: Doto head above a 4px double rule, rows of id, dotted leader, context size and copy affordance at 48px minimum height. Hover inverts the row to paper ink and indents it 10px.

### Plan Slips (signature)
Slips hang from a dark till rail. Each slip has a name, an optional rotated stamp, a Price, key-value rows, and a days ruler whose height is `days x 14px + 14px`, ticked every 14px under a double rule, so a 14-day plan is physically longer than a 1-day trial.

### Checkout Coupons
Three steps on one paper strip, separated by dashed perforations with punched holes; Doto step numbers; the last coupon is inverted to paper ink.

### Inputs / Fields
- **Style:** the search field is an underline only: 2px ink bottom border, 54px tall, transparent, Archivo 500 17px, Smoke placeholder.
- **Focus:** the leading icon and text go to full ink; global focus ring is a 2px ink outline offset 3px (paper ink on paper).

### Navigation
Sticky acrylic bar 12px from the top, 58px tall (52px after scroll), three-column grid: brand (ink mark plus Archivo 800 18px at 78 percent width, uppercase), centered links (15px, 500, Ash, 8px radius, hover goes ink on a Hairline fill), tools and the small ink button. Under 1080px the links collapse into a menu toggle that drops a ground-colored panel with a Rule inset border; under 640px the header button hides.

### Terminal
Near-black (paper-ink) panel, 12px radius, inset white 14 percent rim; tab bar with Martian Mono tabs where the active tab inverts to white; 13px code at 1.8 line height; a blinking block caret.

### The Till and Receipt (signature)
A 404px dark printer housing with a black slot and a status LED that blinks white in steps while printing. Paper rises out of the slot so the newest line is always at the head; the top of the stage fades out through a mask. The receipt prints a request: brand in Doto, key-value rows, route lines with dotted leaders and status chips (outlined for ok, inverted for down), the failed provider struck through with a 2px ink line drawn left to right in 380ms, the reroute, a double-rule total, a barcode and a synthetic-data note. Each cycle the old receipt tears away upward. Hovering a route row fades the others to 30 percent.

### Motion
One grammar: things print. Receipt lines enter with `clip-path` revealed left to right in 7 steps over 240ms; itemized rows in 12 steps over 760ms, staggered 120ms; the catalog and slips top to bottom in 16 steps over 1100ms, staggered 170ms; coupons in 10 steps over 700ms, staggered 260ms. Hidden states apply only after `html.js-motion`, so content is visible without JavaScript. Reduced motion shows the finished receipt, drops the caret, LED and strike animations, and removes button and row transitions. Smooth state changes use `cubic-bezier(0.22, 1, 0.36, 1)`.

## Do's and Don'ts

### Do:
- **Do** keep both themes achromatic; express new surfaces with `--ink`, `--paper`, `--paper-ink` and alpha rules only.
- **Do** put proof and data on paper sheets with torn ends, dashed Paper Rules, dotted leaders and a 4px double rule before totals.
- **Do** set section headlines in Archivo 850 at 66 percent width, uppercase, and let scale alone carry hierarchy.
- **Do** use inversion for hover, selection and the one emphasized item.
- **Do** make entrances print: stepped `clip-path` reveals gated behind `html.js-motion` and disabled under reduced motion.
- **Do** make quantities physical where the data allows it, as the slip length equals its active days.

### Don't:
- **Don't** introduce hue: no brand blue or teal on the landing, no green or red status colors.
- **Don't** round or border paper sheets; their edge is the tear.
- **Don't** add glass beyond the header bar and the hero lens, and don't split refraction into color channels.
- **Don't** use Doto for running text or on the counter.
- **Don't** use hard or offset shadows; depth is the one long soft Drop.
- **Don't** fade or slide content in with smooth opacity tweens; entrances step like a print head.
