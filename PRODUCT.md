# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Indonesian developers who want cheap, reliable access to many AI models for coding tools such as Claude Code, Cline and OpenCode. They arrive on the public site, compare plans, then buy through the Telegram bot (@ohmyrouter_ai) and pay with QRIS. After purchase, a buyer opens a private share link to view and copy their API key.

The owner runs the gateway and its admin console; the console is a separate surface.

## Product Purpose
Oh My Router is an AI gateway: one API key and one endpoint, compatible with OpenAI (Chat Completions, Responses) and Anthropic (Messages) formats, routing to models from many upstream providers. Success means a developer understands the offer, picks a plan, buys in one Telegram chat, and gets their code running by changing only the base URL and API key.

## Positioning
One key for many models, sold in Indonesian rupiah by chat: no credit card, no account signup, QRIS payment, key delivered in Telegram. Plans are unlimited (time-boxed) or per-token, all on the same live model catalog.

## Operating Context
- Public landing page at `/` (bilingual ID/EN, light and dark theme), reading live data from `/v1/store` (plans, bot link) and the public model catalog.
- Public API-key share page (`share.html`), opened from a private link sent to the buyer.
- Purchase, renewal, key management and support all happen in the Telegram bot.
- Production domain: router.ohmyomop.biz.id (API: api.ohmyomop.biz.id).

## Capabilities and Constraints
- Copy is bilingual, Indonesian first, English second; both must stay complete.
- Plans and prices come from the store API; never hard-code them on the page.
- The page must stay light and fast: it is the entry point on mobile data.
- Current plans (as of 2026-12-17): Trial Rp5.000/1 day, Basic Rp13.000/3 days (recommended), Plus Rp27.000/7 days, Pro Rp48.000/14 days, all unlimited.

## Brand Commitments
- Name: "Oh My Router" (with spaces) in text and headings, matching the Telegram bot.
- The public landing is monochrome black and white, matching the admin console's Graphite theme (owner decision, 2026-12-17); liquid glass stays, as clear refracting glass rather than tinted frost.
- Use a plain hyphen "-", not a long dash, in visible copy.

## Evidence on Hand
- Live plan list and model catalog from the gateway APIs.
- No testimonials, customer counts, uptime figures or benchmarks exist; do not invent them.

## Product Principles
1. Show the real offer: live prices and live models, never placeholder claims.
2. One path to buy: every call to action leads to the Telegram bot.
3. Copy-paste first: base URL, model IDs and snippets are one click from the clipboard.
4. Fast on a phone over mobile data before anything decorative.
