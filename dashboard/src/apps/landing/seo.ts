import { COPY } from "./copy";

/** Public origin the landing page is indexed under. */
export const SITE_ORIGIN = "https://router.ohmyomop.biz.id";
/** Telegram bot that sells API keys. */
export const BOT_URL = "https://t.me/ohmyrouter_ai";

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Static, crawlable copy of the landing page that sits inside `#root` until React mounts and
 * replaces it. Crawlers that do not run JavaScript (most AI search bots) read this instead of an
 * empty shell. Built from the same copy as the React page, so the two never disagree.
 *
 * @returns HTML for the inside of `#root`.
 */
export function landingStaticHtml(): string {
  const t = COPY.id;
  const en = COPY.en;
  const steps = t.buy.steps.map((step) => `<li><strong>${esc(step.title)}</strong>: ${esc(step.body)}</li>`).join("");
  const faq = t.faq.items.map((item) => `<dt>${esc(item.q)}</dt><dd>${esc(item.a)}</dd>`).join("");
  const errors = t.faq.errors.map((row) => `<li><code>${esc(row.code)}</code> ${esc(row.text)}</li>`).join("");
  return `<main class="seo-static" id="konten">
<h1>${esc(t.heroTitle[0])} ${esc(t.heroTitle[1])}</h1>
<p>${esc(t.heroBody)}</p>
<p><a href="${BOT_URL}">${esc(t.buyTelegram)}</a> · <a href="#panduan">${esc(t.heroGuide)}</a> · <a href="/llms.txt">llms.txt</a></p>
<section id="harga"><h2>${esc(t.pricing.titleUnlimited)}</h2><p>${esc(t.pricing.body)}</p></section>
<section id="cara-beli"><h2>${esc(t.buy.title)}</h2><p>${esc(t.buy.body)}</p><ol>${steps}</ol></section>
<section id="panduan"><h2>${esc(t.guide.title)}</h2><p>${esc(t.guide.body)}</p>
<dl><dt>${esc(t.guide.baseUrl)}</dt><dd><code>${SITE_ORIGIN}/v1</code></dd><dt>${esc(t.guide.openai)}</dt><dd><code>POST /v1/chat/completions</code>, <code>POST /v1/responses</code></dd><dt>${esc(t.guide.anthropic)}</dt><dd><code>POST /v1/messages</code></dd><dt>${esc(t.guide.streaming)}</dt><dd>${esc(t.guide.streamingValue)}</dd><dt>Daftar model</dt><dd><code>GET /v1/models</code></dd></dl>
<h3>${esc(t.guide.claudeTitle)}</h3><p>${esc(t.guide.claudeBody)}</p>
<pre><code>export ANTHROPIC_BASE_URL="${SITE_ORIGIN}"
export ANTHROPIC_AUTH_TOKEN="YOUR_API_KEY"
claude</code></pre></section>
<section id="faq"><h2>${esc(t.faq.title)}</h2><dl>${faq}</dl><h3>${esc(t.faq.errorsTitle)}</h3><ul>${errors}</ul></section>
<section lang="en"><h2>${esc(en.heroTitle[0])} ${esc(en.heroTitle[1])}</h2><p>${esc(en.heroBody)}</p><p>${esc(en.pricing.body)} ${esc(en.buy.body)}</p></section>
<footer><p>${esc(t.footer.tagline)} © ${esc(t.footer.rights)}</p></footer>
</main>`;
}

/**
 * Schema.org data for the landing page: the organisation, the site, the service, and the FAQ.
 * No prices are listed here because packages change from the bot; the page fetches them live.
 *
 * @returns JSON-LD script tag.
 */
export function landingJsonLd(): string {
  const t = COPY.id;
  const graph = [
    { "@type": "Organization", "@id": `${SITE_ORIGIN}/#org`, name: "Oh My Router", alternateName: "OhMyRouter", url: `${SITE_ORIGIN}/`, logo: { "@type": "ImageObject", url: `${SITE_ORIGIN}/logo-512.png`, width: 512, height: 512 }, sameAs: [BOT_URL], areaServed: "ID", contactPoint: { "@type": "ContactPoint", contactType: "sales", url: BOT_URL, availableLanguage: ["id", "en"] } },
    { "@type": "WebSite", "@id": `${SITE_ORIGIN}/#site`, name: "Oh My Router", alternateName: ["OhMyRouter", "Oh My Router AI Gateway"], url: `${SITE_ORIGIN}/`, inLanguage: ["id-ID", "en"], publisher: { "@id": `${SITE_ORIGIN}/#org` } },
    {
      "@type": "WebPage",
      "@id": `${SITE_ORIGIN}/#page`,
      url: `${SITE_ORIGIN}/`,
      name: "API Key AI Murah Unlimited untuk Claude Code, Cline & OpenCode | Oh My Router",
      description: t.heroBody,
      inLanguage: "id-ID",
      isPartOf: { "@id": `${SITE_ORIGIN}/#site` },
      about: { "@id": `${SITE_ORIGIN}/#api` },
      primaryImageOfPage: `${SITE_ORIGIN}/og-image.png`,
    },
    {
      "@type": "WebAPI",
      "@id": `${SITE_ORIGIN}/#api`,
      name: "Oh My Router AI Gateway API",
      description: t.heroBody,
      url: `${SITE_ORIGIN}/`,
      documentation: `${SITE_ORIGIN}/llms.txt`,
      provider: { "@id": `${SITE_ORIGIN}/#org` },
      keywords: "API key AI murah, API key AI unlimited, AI API gateway Indonesia, OpenAI compatible API, Anthropic compatible API, API key Claude Code, API key Cline, API key OpenCode, token unlimited, bayar QRIS, LLM router",
    },
    {
      "@type": "FAQPage",
      "@id": `${SITE_ORIGIN}/#faq`,
      inLanguage: "id-ID",
      mainEntity: t.faq.items.map((item) => ({ "@type": "Question", name: item.q, acceptedAnswer: { "@type": "Answer", text: item.a } })),
    },
  ];
  const json = JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c");
  return `<script type="application/ld+json">${json}</script>`;
}
