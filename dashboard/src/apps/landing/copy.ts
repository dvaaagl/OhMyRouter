/** Supported landing page languages. */
export type Lang = "id" | "en";

/** All visible landing copy for one language. */
export interface LandingCopy {
  readonly nav: { readonly models: string; readonly pricing: string; readonly buy: string; readonly guide: string; readonly faq: string; readonly console: string; readonly account: string };
  readonly buyTelegram: string;
  readonly buyUnset: string;
  readonly heroTitle: readonly [string, string];
  readonly heroBody: string;
  readonly heroPrice: (price: string, perToken: boolean) => string;
  readonly heroGuide: string;
  /** Hero line two, split so one word can be set in the dot-matrix accent. */
  readonly heroAccent: { readonly before: string; readonly accent: string; readonly after: string };
  readonly heroLead: string;
  readonly heroFor: string;
  readonly heroModels: string;
  readonly live: (count: number) => string;
  readonly spec: { readonly from: (price: string) => string; readonly parallel: (count: number) => string; readonly qris: string; readonly telegram: string };
  readonly stage: { readonly agents: string; readonly file: string; readonly trace: string; readonly caption: string; readonly reroute: string; readonly streaming: string; readonly copy: string; readonly copied: string; readonly works: string; readonly settings: string };
  readonly statement: readonly [string, string, string, string];
  readonly kicker: { readonly features: string; readonly catalog: string; readonly pricing: string; readonly buy: string; readonly guide: string; readonly faq: string };
  readonly catalog: {
    readonly title: string;
    readonly body: string;
    readonly search: string;
    readonly copyHint: string;
    readonly copied: string;
    readonly loading: string;
    readonly empty: string;
    readonly noMatch: string;
    readonly error: string;
    readonly retry: string;
    readonly count: (shown: number, total: number) => string;
    readonly context: string;
    readonly showAll: (total: number) => string;
  };
  readonly pricing: {
    readonly title: string;
    readonly titleUnlimited: string;
    readonly body: string;
    readonly recommended: string;
    readonly quota: string;
    readonly tokens: string;
    readonly tokenBalance: (amount: string) => string;
    readonly fairUse: (amount: string) => string;
    readonly active: string;
    readonly days: string;
    readonly parallel: string;
    readonly note: string;
    readonly noteUnlimited: string;
    readonly unset: string;
    readonly reseller: {
      readonly kicker: string;
      readonly title: string;
      readonly body: string;
      readonly slots: (count: number) => string;
      readonly ips: (count: number) => string;
      readonly noNotice: string;
      readonly term: string;
    };
  };
  readonly features: { readonly title: string; readonly body: string; readonly compat: { readonly title: string; readonly body: string }; readonly failover: { readonly title: string; readonly body: string }; readonly stream: { readonly title: string; readonly body: string; readonly sample: string }; readonly qris: { readonly title: string; readonly body: string }; readonly telegram: { readonly title: string; readonly body: string; readonly paid: string; readonly key: string }; readonly tools: { readonly title: string; readonly body: string } };
  readonly buy: { readonly title: string; readonly body: string; readonly steps: ReadonlyArray<{ readonly title: string; readonly body: string }> };
  readonly guide: {
    readonly title: string;
    readonly body: string;
    readonly copy: string;
    readonly copied: string;
    readonly baseUrl: string;
    readonly openai: string;
    readonly anthropic: string;
    readonly streaming: string;
    readonly streamingValue: string;
    readonly claudeTitle: string;
    readonly claudeBody: string;
    readonly prompt: string;
  };
  readonly faq: { readonly title: string; readonly items: ReadonlyArray<{ readonly q: string; readonly a: string }>; readonly errorsTitle: string; readonly errors: ReadonlyArray<{ readonly code: string; readonly text: string }> };
  readonly closing: { readonly title: string; readonly body: string };
  readonly closingAccent: { readonly before: string; readonly accent: string; readonly after: string };
  readonly footer: { readonly tagline: string; readonly rights: string; readonly product: string; readonly start: string; readonly status: string; readonly statusDown: string };
  readonly a11y: { readonly skip: string; readonly menu: string; readonly toLight: string; readonly toDark: string; readonly lang: string };
}

export const COPY: Readonly<Record<Lang, LandingCopy>> = {
  id: {
    nav: { models: "Model", pricing: "Harga", buy: "Cara beli", guide: "Panduan", faq: "FAQ", console: "Console", account: "Masuk" },
    buyTelegram: "Beli via Telegram",
    buyUnset: "Kontak Telegram belum diatur",
    heroTitle: ["Satu router untuk", "semua agent coding."],
    heroBody: "API key AI untuk Claude Code, Cline dan OpenCode. Oh My Router menyatukan model dari banyak provider di satu endpoint yang kompatibel dengan OpenAI dan Anthropic. Ganti base URL dan API key, kodemu tetap jalan. Kalau satu provider gagal, request pindah jalur sendiri.",
    heroPrice: (price, perToken) => (perToken ? `Mulai ${price}, unlimited atau per token` : `Mulai ${price}, token unlimited`),
    heroGuide: "Lihat cara pakai",
    heroAccent: { before: "semua ", accent: "agent", after: " coding." },
    heroLead: "Satu endpoint yang kompatibel dengan OpenAI dan Anthropic. Ganti base URL dan API key, kodemu tetap jalan. Kalau satu provider gagal, request pindah jalur sendiri.",
    heroFor: "Untuk",
    heroModels: "Lihat model live",
    live: (count) => `${count} model aktif sekarang`,
    spec: { from: (price) => `Mulai ${price}`, parallel: (count) => `sampai ${count} request paralel`, qris: "Bayar QRIS", telegram: "Key dikirim lewat Telegram" },
    stage: { agents: "Agent", file: "Konfigurasi", trace: "Jejak rute", caption: "Ilustrasi alur request, bukan data live", reroute: "pindah jalur", streaming: "streaming jawaban", copy: "Salin", copied: "Tersalin", works: "Jalan juga di", settings: "Isi di pengaturan" },
    statement: ["Satu API key untuk semua agent coding.", "Bayar pakai QRIS,", "terima key di Telegram,", "tanpa kartu kredit."],
    kicker: { features: "Fitur", catalog: "Katalog · live", pricing: "Paket · IDR", buy: "Cara beli", guide: "Panduan", faq: "FAQ" },
    catalog: {
      title: "Model yang aktif sekarang",
      body: "Daftar ini dibaca langsung dari gateway. Hanya model dari provider yang sedang aktif yang tampil.",
      search: "Cari model atau provider",
      copyHint: "Klik baris untuk menyalin ID model",
      copied: "Tersalin",
      loading: "Memuat katalog",
      empty: "Belum ada model aktif. Katalog akan terisi otomatis begitu provider diaktifkan.",
      noMatch: "Tidak ada model yang cocok dengan pencarian ini.",
      error: "Katalog tidak bisa dimuat.",
      retry: "Coba lagi",
      count: (shown, total) => `${shown} dari ${total} model`,
      context: "konteks",
      showAll: (total) => `Tampilkan semua ${total} model`,
    },
    pricing: {
      title: "Unlimited atau per token, pilih sesukamu",
      titleUnlimited: "Token unlimited, bayar per paket",
      body: "Bayar per paket tanpa perpanjangan otomatis. Semua paket memakai katalog model yang sama.",
      recommended: "Rekomendasi",
      quota: "Token",
      tokens: "Unlimited",
      tokenBalance: (amount) => `${amount} token`,
      fairUse: (amount) => `Unlimited, fair use ${amount}/hari`,
      active: "Masa aktif",
      days: "hari",
      parallel: "Request paralel",
      note: "Paket unlimited bebas dipakai sampai masa aktif habis. Paket per token berhenti saat saldo habis dan bisa diisi ulang dari bot; sisa saldo tetap terbawa.",
      noteUnlimited: "Paket unlimited bebas dipakai sampai masa aktif habis, lalu bisa diperpanjang dari bot Telegram.",
      unset: "Tombol beli aktif setelah kontak Telegram diisi.",
      reseller: {
        kicker: "Reseller · resmi",
        title: "Jual ulang, dengan sub-key per pelanggan",
        body: "Beli paket reseller, lalu buat sub-key untuk tiap pelangganmu langsung dari bot Telegram. Respons AI di sub-key tidak membawa notice anti-reseller.",
        slots: (count) => `${count} sub-key untuk pelangganmu`,
        ips: (count) => `Maks ${count} IP aktif per sub-key`,
        noNotice: "Tanpa notice anti-reseller",
        term: "Masa aktif sub-key: ikut paket atau durasi tetap",
      },
    },
    features: {
      title: "Semua yang kamu butuh, di satu endpoint",
      body: "Gateway yang dibuat untuk dipakai coding tiap hari: format standar, jalur cadangan, dan pembayaran yang tidak ribet.",
      compat: { title: "Kompatibel OpenAI dan Anthropic", body: "Chat Completions, Responses, dan Messages. Cukup ganti base URL dan API key." },
      failover: { title: "Pindah jalur otomatis", body: "Kalau satu provider gagal, request dicoba lewat jalur lain tanpa kamu ubah apa pun." },
      stream: { title: "Streaming real-time", body: "SSE dengan \"stream\": true, jawaban muncul sambil ditulis.", sample: "Vector database menyimpan data sebagai vektor angka supaya pencarian berdasarkan makna jadi cepat." },
      qris: { title: "Bayar pakai QRIS", body: "Scan dari mobile banking atau e-wallet apa pun. Tanpa kartu kredit." },
      telegram: { title: "Key dikirim lewat Telegram", body: "Beli, perpanjang, ganti, atau jeda key langsung dari chat.", paid: "Pembayaran diterima", key: "Ini API key kamu" },
      tools: { title: "Siap untuk tool favoritmu", body: "Claude Code, Cline, OpenCode, Codex CLI, dan tool lain yang mendukung endpoint OpenAI." },
    },
    buy: {
      title: "Belinya lewat chat",
      body: "Tidak perlu kartu kredit dan tidak perlu membuat akun.",
      steps: [
        { title: "Pilih paket", body: "Tekan tombol beli, lalu sebutkan paket yang kamu mau di Telegram." },
        { title: "Bayar dengan QRIS", body: "Scan dari mobile banking atau e-wallet yang mendukung QRIS." },
        { title: "Terima API key", body: "Key dikirim lewat chat setelah pembayaran terkonfirmasi. Simpan baik-baik." },
      ],
    },
    guide: {
      title: "Pindah dalam dua baris",
      body: "Kalau kodemu sudah memakai SDK OpenAI atau Anthropic, cukup ganti base URL dan API key.",
      copy: "Salin",
      copied: "Tersalin",
      baseUrl: "Base URL",
      openai: "Format OpenAI",
      anthropic: "Format Anthropic",
      streaming: "Streaming",
      streamingValue: "SSE dengan \"stream\": true",
      claudeTitle: "Pakai di Claude Code",
      claudeBody: "Atur dua env var ini, lalu jalankan seperti biasa. Tool lain yang mendukung endpoint OpenAI, seperti Cline dan OpenCode, tinggal memakai base URL di atas.",
      prompt: "Jelaskan vector database dalam dua kalimat.",
    },
    faq: {
      title: "Pertanyaan yang sering masuk",
      items: [
        { q: "Apa beda paket unlimited dan per token?", a: "Unlimited: bebas pakai sampai masa aktif habis (paket yang mencantumkan fair use punya batas harian untuk mencegah penyalahgunaan). Per token: kamu beli saldo token, key berhenti saat saldo habis dan bisa diisi ulang kapan saja lewat bot Telegram. Token cache dihitung jauh lebih murah." },
        { q: "Bagaimana kalau masa aktif habis?", a: "Key berhenti bekerja. Perpanjang lewat bot Telegram untuk mengaktifkannya lagi." },
        { q: "Bisakah aku mengelola key sendiri?", a: "Bisa. Lewat bot kamu bisa mengganti, menjeda, atau menghapus key selama masa aktif." },
        { q: "Metode pembayaran apa yang tersedia?", a: "QRIS, sehingga bisa dibayar dari mobile banking atau e-wallet yang mendukungnya." },
        { q: "Apakah kodeku perlu diubah?", a: "Tidak banyak. Gateway menerima format OpenAI Chat Completions, OpenAI Responses, dan Anthropic Messages. Yang berubah hanya base URL, API key, dan ID model." },
        { q: "Apakah ada batas request bersamaan?", a: "Ada, jumlahnya mengikuti paket yang kamu pilih. Lihat bagian harga." },
      ],
      errorsTitle: "Kode error yang umum",
      errors: [
        { code: "400", text: "Format request salah atau fitur tidak didukung model" },
        { code: "401", text: "API key tidak valid atau tidak terkirim" },
        { code: "404", text: "ID model tidak ditemukan" },
        { code: "429", text: "Batas request terlampaui" },
      ],
    },
    closing: { title: "Satu key, siap dalam satu chat.", body: "Pilih paket, bayar, dan arahkan kodemu ke gateway." },
    closingAccent: { before: "Mulai coding dalam ", accent: "satu", after: " chat." },
    footer: { tagline: "Gateway AI yang menyatukan banyak model di satu endpoint.", rights: "Oh My Router", product: "Produk", start: "Mulai", status: "Gateway online", statusDown: "Status gateway belum terbaca" },
    a11y: { skip: "Langsung ke konten", menu: "Menu", toLight: "Ganti ke tema terang", toDark: "Ganti ke tema gelap", lang: "Ganti bahasa ke English" },
  },
  en: {
    nav: { models: "Models", pricing: "Pricing", buy: "How to buy", guide: "Guide", faq: "FAQ", console: "Console", account: "Sign in" },
    buyTelegram: "Buy on Telegram",
    buyUnset: "Telegram contact not set yet",
    heroTitle: ["One router for", "every coding agent."],
    heroBody: "An AI API key for Claude Code, Cline and OpenCode. Oh My Router brings models from many providers behind one endpoint compatible with OpenAI and Anthropic. Swap the base URL and API key, and your code keeps running. When one provider fails, the request takes another route on its own.",
    heroPrice: (price, perToken) => (perToken ? `From ${price}, unlimited or pay per token` : `From ${price}, unlimited tokens`),
    heroGuide: "See how it works",
    heroAccent: { before: "every coding ", accent: "agent", after: "." },
    heroLead: "One endpoint compatible with OpenAI and Anthropic. Swap the base URL and API key, and your code keeps running. When one provider fails, the request takes another route on its own.",
    heroFor: "For",
    heroModels: "See live models",
    live: (count) => `${count} models live right now`,
    spec: { from: (price) => `From ${price}`, parallel: (count) => `up to ${count} parallel requests`, qris: "Pay with QRIS", telegram: "Keys arrive on Telegram" },
    stage: { agents: "Agent", file: "Config", trace: "Route trace", caption: "Illustration of a request, not live data", reroute: "rerouting", streaming: "streaming the answer", copy: "Copy", copied: "Copied", works: "Also works with", settings: "Set in settings" },
    statement: ["One API key for every coding agent.", "Pay with QRIS,", "get the key on Telegram,", "no credit card."],
    kicker: { features: "Features", catalog: "Catalog · live", pricing: "Packages · IDR", buy: "How to buy", guide: "Guide", faq: "FAQ" },
    catalog: {
      title: "Models live right now",
      body: "This list is read directly from the gateway. Only models from currently active providers appear.",
      search: "Search models or providers",
      copyHint: "Click a row to copy the model ID",
      copied: "Copied",
      loading: "Loading catalog",
      empty: "No active models yet. The catalog fills in automatically once a provider is enabled.",
      noMatch: "No models match this search.",
      error: "The catalog could not be loaded.",
      retry: "Try again",
      count: (shown, total) => `${shown} of ${total} models`,
      context: "context",
      showAll: (total) => `Show all ${total} models`,
    },
    pricing: {
      title: "Unlimited or per token, your call",
      titleUnlimited: "Unlimited tokens, pay per package",
      body: "Pay per package with no automatic renewal. Every package uses the same model catalog.",
      recommended: "Recommended",
      quota: "Tokens",
      tokens: "Unlimited",
      tokenBalance: (amount) => `${amount} tokens`,
      fairUse: (amount) => `Unlimited, fair use ${amount}/day`,
      active: "Active for",
      days: "days",
      parallel: "Parallel requests",
      note: "Unlimited packages can be used freely until they expire. Token packages stop when the balance runs out and can be topped up from the bot; leftover tokens carry over.",
      noteUnlimited: "Unlimited packages can be used freely until they expire, then renewed from the Telegram bot.",
      unset: "Buy buttons turn on once the Telegram contact is set.",
      reseller: {
        kicker: "Resellers · official",
        title: "Resell it, with a sub-key per customer",
        body: "Buy a reseller plan, then mint a sub-key for each of your customers right from the Telegram bot. Responses on sub-keys carry no anti-reseller notice.",
        slots: (count) => `${count} sub-keys for your customers`,
        ips: (count) => `Up to ${count} active IPs per sub-key`,
        noNotice: "No anti-reseller notice",
        term: "Sub-key terms: follow the plan or fixed",
      },
    },
    features: {
      title: "Everything you need, behind one endpoint",
      body: "A gateway built for coding every day: standard formats, fallback routes, and payment without the hassle.",
      compat: { title: "OpenAI and Anthropic compatible", body: "Chat Completions, Responses, and Messages. Just change the base URL and API key." },
      failover: { title: "Automatic rerouting", body: "When one provider fails, the request is retried on another route without you changing anything." },
      stream: { title: "Real-time streaming", body: "SSE with \"stream\": true, so answers appear as they are written.", sample: "A vector database stores data as numeric vectors so searching by meaning stays fast." },
      qris: { title: "Pay with QRIS", body: "Scan from any mobile banking or e-wallet app. No credit card." },
      telegram: { title: "Keys arrive on Telegram", body: "Buy, renew, rotate, or pause a key right from the chat.", paid: "Payment received", key: "Here is your API key" },
      tools: { title: "Ready for your favourite tools", body: "Claude Code, Cline, OpenCode, Codex CLI, and other tools that support OpenAI endpoints." },
    },
    buy: {
      title: "Checkout happens in chat",
      body: "No credit card and no account to create.",
      steps: [
        { title: "Pick a package", body: "Press a buy button, then tell us which package you want on Telegram." },
        { title: "Pay with QRIS", body: "Scan from any mobile banking or e-wallet app that supports QRIS." },
        { title: "Receive your API key", body: "The key arrives in chat once payment is confirmed. Keep it safe." },
      ],
    },
    guide: {
      title: "Switch in two lines",
      body: "If your code already uses an OpenAI or Anthropic SDK, just change the base URL and API key.",
      copy: "Copy",
      copied: "Copied",
      baseUrl: "Base URL",
      openai: "OpenAI format",
      anthropic: "Anthropic format",
      streaming: "Streaming",
      streamingValue: "SSE with \"stream\": true",
      claudeTitle: "Use it in Claude Code",
      claudeBody: "Set these two env vars and run it as usual. Other tools that support OpenAI endpoints, such as Cline and OpenCode, just use the base URL above.",
      prompt: "Explain vector databases in two sentences.",
    },
    faq: {
      title: "Common questions",
      items: [
        { q: "Unlimited or per token: what's the difference?", a: "Unlimited: use it freely until it expires (packages that list fair use have a daily limit to stop abuse). Per token: you buy a token balance; the key stops when it runs out and you can top it up any time from the Telegram bot. Cached tokens cost far less." },
        { q: "What happens when the active period ends?", a: "The key stops working. Renew through the Telegram bot to activate it again." },
        { q: "Can I manage my own key?", a: "Yes. Through the bot you can rotate, pause, or delete a key during the active period." },
        { q: "Which payment methods are available?", a: "QRIS, payable from any mobile banking or e-wallet app that supports it." },
        { q: "Do I need to change my code?", a: "Barely. The gateway accepts OpenAI Chat Completions, OpenAI Responses, and Anthropic Messages formats. Only the base URL, API key, and model ID change." },
        { q: "Is there a limit on concurrent requests?", a: "Yes, it follows your package. See the pricing section." },
      ],
      errorsTitle: "Common error codes",
      errors: [
        { code: "400", text: "Malformed request or a feature the model does not support" },
        { code: "401", text: "API key is invalid or missing" },
        { code: "404", text: "Model ID not found" },
        { code: "429", text: "Request limit exceeded" },
      ],
    },
    closing: { title: "One key, ready in one chat.", body: "Pick a package, pay, and point your code at the gateway." },
    closingAccent: { before: "Start coding in ", accent: "one", after: " chat." },
    footer: { tagline: "An AI gateway that brings many models behind one endpoint.", rights: "Oh My Router", product: "Product", start: "Get started", status: "Gateway online", statusDown: "Gateway status not read yet" },
    a11y: { skip: "Skip to content", menu: "Menu", toLight: "Switch to light theme", toDark: "Switch to dark theme", lang: "Ganti bahasa ke Indonesia" },
  },
};
