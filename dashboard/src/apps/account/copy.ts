/** Language of the customer portal. */
export type AccountLang = "id" | "en";

/** Every string the customer portal shows, in one language. */
export interface AccountCopy {
  readonly login: {
    readonly title: [string, string, string];
    readonly lede: string;
    readonly label: string;
    readonly placeholder: string;
    readonly show: string;
    readonly hide: string;
    readonly submit: string;
    readonly busy: string;
    readonly invalid: string;
    readonly limited: string;
    readonly note: string;
    readonly noKey: string;
    readonly buy: string;
    readonly home: string;
  };
  readonly tabs: { readonly overview: string; readonly requests: string; readonly models: string; readonly setup: string; readonly orders: string; readonly security: string };
  readonly top: { readonly logout: string; readonly lang: string; readonly toLight: string; readonly toDark: string };
  readonly state: { readonly active: string; readonly paused: string; readonly suspended: string; readonly expired: string };
  readonly alerts: {
    readonly suspended: string;
    readonly expired: string;
    readonly paused: string;
    readonly expiring: string;
    readonly quota_low: string;
    readonly quota_empty: string;
    readonly daily_limit: string;
  };
  readonly key: {
    readonly trial: string;
    readonly plan: string;
    readonly adminKey: string;
    readonly left: string;
    readonly ends: string;
    readonly ended: string;
    readonly noPeriod: string;
    readonly reveal: string;
    readonly hideKey: string;
    readonly copy: string;
    readonly copied: string;
    readonly rotate: string;
    readonly rotateConfirm: string;
    readonly rotated: string;
    readonly pause: string;
    readonly resume: string;
    readonly rename: string;
    readonly renamePrompt: string;
    readonly save: string;
    readonly cancel: string;
    readonly test: string;
    readonly testing: string;
    readonly testOk: (model: string, ms: number) => string;
    readonly renew: string;
    readonly unban: string;
    readonly unbanLeft: (left: number) => string;
    readonly newKeyTitle: string;
    readonly newKeyBody: string;
    readonly done: string;
    readonly lastUsed: string;
    readonly never: string;
    readonly reason: string;
  };
  readonly stats: {
    readonly quota: string;
    readonly unlimited: string;
    readonly unlimitedBody: string;
    readonly used: string;
    readonly left: string;
    readonly today: string;
    readonly requests: string;
    readonly dailyBudget: string;
    readonly limits: string;
    readonly rpm: string;
    readonly concurrent: string;
    readonly ips: string;
    readonly input: string;
    readonly none: string;
  };
  readonly usage: {
    readonly title: string;
    readonly days: (n: number) => string;
    readonly tokens: string;
    readonly empty: string;
    readonly byModel: string;
    readonly errors: string;
    readonly rejected: string;
  };
  readonly requests: {
    readonly title: string;
    readonly errorsOnly: string;
    readonly export: string;
    readonly time: string;
    readonly model: string;
    readonly status: string;
    readonly tokens: string;
    readonly speed: string;
    readonly client: string;
    readonly empty: string;
    readonly more: string;
    readonly note: string;
  };
  readonly models: { readonly title: string; readonly lede: string; readonly ok: string; readonly degraded: string; readonly idle: string; readonly empty: string; readonly copy: string };
  readonly setup: { readonly title: string; readonly lede: string; readonly baseUrl: string; readonly keyNote: string; readonly settings: string };
  readonly orders: {
    readonly title: string;
    readonly lede: string;
    readonly plan: string;
    readonly amount: string;
    readonly status: string;
    readonly date: string;
    readonly renewal: string;
    readonly purchase: string;
    readonly empty: string;
    readonly statuses: Readonly<Record<string, string>>;
  };
  readonly security: {
    readonly title: string;
    readonly lede: (max: number | null) => string;
    readonly ip: string;
    readonly lastSeen: string;
    readonly requests: string;
    readonly clients: string;
    readonly empty: string;
    readonly leakTitle: string;
    readonly leakBody: string;
    readonly activeTitle: string;
    readonly activeLede: (used: number, max: number | null) => string;
    readonly activeEmpty: string;
    readonly unbind: string;
    readonly unbindAll: string;
    readonly unbindLeft: (left: number, daily: number) => string;
    readonly unbindConfirm: (ip: string | null) => string;
    readonly unbound: (removed: number, left: number) => string;
  };
  readonly errors: { readonly generic: string; readonly signedOut: string };
}

const ID: AccountCopy = {
  login: {
    title: ["Masuk ke", "key", "kamu."],
    lede: "Tempel API key untuk melihat kuota, pemakaian, request terakhir, dan mengatur key tanpa buka Telegram.",
    label: "API key",
    placeholder: "Tempel API key di sini",
    show: "Tampilkan",
    hide: "Sembunyikan",
    submit: "Masuk",
    busy: "Memeriksa…",
    invalid: "API key tidak valid. Cek lagi, atau ambil ulang dari bot.",
    limited: "Terlalu banyak percobaan. Tunggu satu menit.",
    note: "Key tidak disimpan di browser. Sesi berlaku 7 hari dan otomatis berakhir kalau key dirotasi.",
    noKey: "Belum punya key?",
    buy: "Beli lewat Telegram",
    home: "Kembali ke beranda",
  },
  tabs: { overview: "Ringkasan", requests: "Request", models: "Model", setup: "Setup", orders: "Pesanan", security: "Keamanan" },
  top: { logout: "Keluar", lang: "Ganti bahasa", toLight: "Mode terang", toDark: "Mode gelap" },
  state: { active: "Aktif", paused: "Dijeda", suspended: "Ditangguhkan", expired: "Berakhir" },
  alerts: {
    suspended: "Key ditangguhkan karena pemakaian tidak wajar. Buka sendiri di bawah, atau hubungi admin.",
    expired: "Masa aktif key sudah habis. Perpanjang lewat Telegram untuk memakainya lagi.",
    paused: "Key sedang dijeda. Semua request ditolak sampai kamu lanjutkan.",
    expiring: "Masa aktif tinggal kurang dari 3 hari. Perpanjang sekarang supaya tidak terputus.",
    quota_low: "Kuota token tinggal kurang dari 20%.",
    quota_empty: "Kuota token habis. Request ditolak sampai kuota ditambah.",
    daily_limit: "Pemakaian hari ini mendekati batas wajar harian.",
  },
  key: {
    trial: "Trial",
    plan: "Paket",
    adminKey: "Key dari admin",
    left: "lagi",
    ends: "Berakhir",
    ended: "Berakhir",
    noPeriod: "Tanpa masa aktif",
    reveal: "Lihat key",
    hideKey: "Tutup",
    copy: "Salin",
    copied: "Tersalin",
    rotate: "Rotasi key",
    rotateConfirm: "Key lama langsung mati dan semua tool yang memakainya harus diisi key baru. Lanjut?",
    rotated: "Key baru aktif.",
    pause: "Jeda",
    resume: "Lanjutkan",
    rename: "Ganti nama",
    renamePrompt: "Nama key (maks. 32 karakter)",
    save: "Simpan",
    cancel: "Batal",
    test: "Tes key",
    testing: "Mengetes…",
    testOk: (model, ms) => `Berhasil · ${model} · ${(ms / 1000).toFixed(1)} dtk`,
    renew: "Perpanjang",
    unban: "Buka penangguhan",
    unbanLeft: (left) => `Sisa ${left}× buka sendiri`,
    newKeyTitle: "Simpan key baru ini",
    newKeyBody: "Ganti key di semua tool kamu. Key lama sudah tidak berlaku.",
    done: "Sudah disimpan",
    lastUsed: "Terakhir dipakai",
    never: "Belum pernah",
    reason: "Alasan",
  },
  stats: {
    quota: "Kuota token",
    unlimited: "Tanpa batas",
    unlimitedBody: "Dibatasi pemakaian wajar harian, bukan kuota total.",
    used: "terpakai",
    left: "sisa",
    today: "Hari ini",
    requests: "request",
    dailyBudget: "Batas wajar harian",
    limits: "Batas key",
    rpm: "Request / menit",
    concurrent: "Paralel",
    ips: "Maks. IP",
    input: "Maks. input",
    none: "—",
  },
  usage: {
    title: "Pemakaian",
    days: (n) => `${n} hari`,
    tokens: "token",
    empty: "Belum ada pemakaian di periode ini.",
    byModel: "Per model",
    errors: "gagal",
    rejected: "ditolak",
  },
  requests: {
    title: "Request terakhir",
    errorsOnly: "Hanya yang gagal",
    export: "Unduh CSV",
    time: "Waktu",
    model: "Model",
    status: "Status",
    tokens: "Token in / out",
    speed: "Durasi · TTFT",
    client: "Klien · IP",
    empty: "Belum ada request.",
    more: "Muat lagi",
    note: "30 hari terakhir. Isi prompt dan jawaban tidak pernah ditampilkan di sini.",
  },
  models: {
    title: "Model yang bisa dipakai",
    lede: "Pakai ID ini persis di field model. Status dihitung dari request semua pengguna 15 menit terakhir.",
    ok: "Lancar",
    degraded: "Terganggu",
    idle: "Sepi",
    empty: "Belum ada model untuk key ini. Hubungi admin.",
    copy: "Salin ID",
  },
  setup: {
    title: "Pasang di agent kamu",
    lede: "Pilih tool, salin config, ganti YOUR_API_KEY dengan key kamu.",
    baseUrl: "Base URL",
    keyNote: "Tombol Lihat key di Ringkasan menampilkan key lengkap untuk disalin.",
    settings: "Pengaturan Cline",
  },
  orders: {
    title: "Riwayat pesanan",
    lede: "Pembelian dan perpanjangan key ini. Perpanjang dan bayar tetap lewat bot Telegram.",
    plan: "Paket",
    amount: "Total",
    status: "Status",
    date: "Tanggal",
    renewal: "Perpanjang",
    purchase: "Beli baru",
    empty: "Belum ada pesanan untuk key ini.",
    statuses: { paid: "Lunas", fulfilling: "Diproses", awaiting_payment: "Menunggu bayar", awaiting_review: "Dicek admin", expired: "Kedaluwarsa", cancelled: "Batal", rejected: "Ditolak" },
  },
  security: {
    title: "IP yang memakai key",
    lede: (max) => (max === null ? "7 hari terakhir." : `7 hari terakhir. Key ini boleh dipakai dari ${max} IP sekaligus.`),
    ip: "IP",
    lastSeen: "Terakhir",
    requests: "Request",
    clients: "Klien",
    empty: "Belum ada request dalam 7 hari.",
    leakTitle: "Ada IP yang tidak kamu kenal?",
    leakBody: "Rotasi key sekarang. Key lama langsung mati, jadi siapa pun yang memegangnya tidak bisa memakai kuota kamu lagi.",
    activeTitle: "IP yang sedang terhubung",
    activeLede: (used, max) => (max === null ? `${used} IP aktif dalam 1 jam terakhir. Key ini tanpa batas IP.` : `${used} dari ${max} slot IP terpakai. IP lepas sendiri setelah 1 jam tidak dipakai.`),
    activeEmpty: "Tidak ada IP yang terhubung dalam 1 jam terakhir.",
    unbind: "Unbind",
    unbindAll: "Unbind semua",
    unbindLeft: (left, daily) => `Sisa unbind hari ini: ${left} dari ${daily}.`,
    unbindConfirm: (ip) => (ip === null ? "Lepas semua IP dari key ini? Aplikasi yang sedang jalan akan tersambung ulang otomatis di request berikutnya." : `Lepas IP ${ip} dari key ini?`),
    unbound: (removed, left) => `${removed} IP dilepas. Sisa unbind hari ini: ${left}.`,
  },
  errors: { generic: "Ada yang gagal. Coba lagi sebentar.", signedOut: "Sesi berakhir. Masuk lagi pakai API key." },
};

const EN: AccountCopy = {
  login: {
    title: ["Sign in to", "your", "key."],
    lede: "Paste your API key to see quota, usage and recent requests, and manage the key without opening Telegram.",
    label: "API key",
    placeholder: "Paste your API key",
    show: "Show",
    hide: "Hide",
    submit: "Sign in",
    busy: "Checking…",
    invalid: "That API key is not valid. Check it, or get it again from the bot.",
    limited: "Too many attempts. Wait a minute.",
    note: "The key is never stored in the browser. Sessions last 7 days and end when the key is rotated.",
    noKey: "No key yet?",
    buy: "Buy on Telegram",
    home: "Back to home",
  },
  tabs: { overview: "Overview", requests: "Requests", models: "Models", setup: "Setup", orders: "Orders", security: "Security" },
  top: { logout: "Sign out", lang: "Change language", toLight: "Light mode", toDark: "Dark mode" },
  state: { active: "Active", paused: "Paused", suspended: "Suspended", expired: "Ended" },
  alerts: {
    suspended: "The key is suspended for unusual use. Unlock it below, or contact the admin.",
    expired: "The key's period has ended. Renew on Telegram to use it again.",
    paused: "The key is paused. Every request is refused until you resume it.",
    expiring: "Less than 3 days left. Renew now to avoid a gap.",
    quota_low: "Less than 20% of the token quota is left.",
    quota_empty: "The token quota is used up. Requests are refused until it is topped up.",
    daily_limit: "Today's use is close to the daily fair-use limit.",
  },
  key: {
    trial: "Trial",
    plan: "Plan",
    adminKey: "Admin key",
    left: "left",
    ends: "Ends",
    ended: "Ended",
    noPeriod: "No end date",
    reveal: "Show key",
    hideKey: "Hide",
    copy: "Copy",
    copied: "Copied",
    rotate: "Rotate key",
    rotateConfirm: "The old key stops working at once and every tool using it needs the new one. Continue?",
    rotated: "The new key is live.",
    pause: "Pause",
    resume: "Resume",
    rename: "Rename",
    renamePrompt: "Key name (up to 32 characters)",
    save: "Save",
    cancel: "Cancel",
    test: "Test key",
    testing: "Testing…",
    testOk: (model, ms) => `Works · ${model} · ${(ms / 1000).toFixed(1)} s`,
    renew: "Renew",
    unban: "Lift suspension",
    unbanLeft: (left) => `${left} self-unlock${left === 1 ? "" : "s"} left`,
    newKeyTitle: "Save this new key",
    newKeyBody: "Replace the key in all your tools. The old key no longer works.",
    done: "Saved it",
    lastUsed: "Last used",
    never: "Never",
    reason: "Reason",
  },
  stats: {
    quota: "Token quota",
    unlimited: "Unlimited",
    unlimitedBody: "Bounded by a daily fair-use limit, not a total quota.",
    used: "used",
    left: "left",
    today: "Today",
    requests: "requests",
    dailyBudget: "Daily fair use",
    limits: "Key limits",
    rpm: "Requests / min",
    concurrent: "Parallel",
    ips: "Max IPs",
    input: "Max input",
    none: "—",
  },
  usage: {
    title: "Usage",
    days: (n) => `${n} days`,
    tokens: "tokens",
    empty: "No usage in this period yet.",
    byModel: "By model",
    errors: "failed",
    rejected: "refused",
  },
  requests: {
    title: "Recent requests",
    errorsOnly: "Failures only",
    export: "Download CSV",
    time: "Time",
    model: "Model",
    status: "Status",
    tokens: "Tokens in / out",
    speed: "Duration · TTFT",
    client: "Client · IP",
    empty: "No requests yet.",
    more: "Load more",
    note: "Last 30 days. Prompts and replies are never shown here.",
  },
  models: {
    title: "Models you can call",
    lede: "Use these ids exactly in the model field. Status reflects everyone's requests in the last 15 minutes.",
    ok: "Healthy",
    degraded: "Degraded",
    idle: "Quiet",
    empty: "No model is available for this key yet. Contact the admin.",
    copy: "Copy id",
  },
  setup: {
    title: "Set up your agent",
    lede: "Pick a tool, copy the config and replace YOUR_API_KEY with your key.",
    baseUrl: "Base URL",
    keyNote: "Show key on the Overview tab reveals the full key for copying.",
    settings: "Cline settings",
  },
  orders: {
    title: "Order history",
    lede: "Purchases and renewals of this key. Renewing and paying still happen in the Telegram bot.",
    plan: "Plan",
    amount: "Total",
    status: "Status",
    date: "Date",
    renewal: "Renewal",
    purchase: "New purchase",
    empty: "No orders for this key yet.",
    statuses: { paid: "Paid", fulfilling: "Processing", awaiting_payment: "Awaiting payment", awaiting_review: "Under review", expired: "Expired", cancelled: "Cancelled", rejected: "Rejected" },
  },
  security: {
    title: "IPs using this key",
    lede: (max) => (max === null ? "Last 7 days." : `Last 7 days. This key may be used from ${max} IPs at once.`),
    ip: "IP",
    lastSeen: "Last seen",
    requests: "Requests",
    clients: "Clients",
    empty: "No requests in the last 7 days.",
    leakTitle: "An IP you don't recognise?",
    leakBody: "Rotate the key now. The old key stops at once, so whoever holds it can no longer spend your quota.",
    activeTitle: "Connected IPs",
    activeLede: (used, max) => (max === null ? `${used} IPs active in the last hour. This key has no IP limit.` : `${used} of ${max} IP slots in use. An IP frees itself after 1 hour unused.`),
    activeEmpty: "No IP connected in the last hour.",
    unbind: "Unbind",
    unbindAll: "Unbind all",
    unbindLeft: (left, daily) => `Unbinds left today: ${left} of ${daily}.`,
    unbindConfirm: (ip) => (ip === null ? "Free every IP on this key? Running apps reconnect on their next request." : `Free IP ${ip} from this key?`),
    unbound: (removed, left) => `${removed} IP freed. Unbinds left today: ${left}.`,
  },
  errors: { generic: "Something failed. Try again shortly.", signedOut: "Session ended. Sign in again with your API key." },
};

/** Portal copy by language. */
export const ACCOUNT_COPY: Readonly<Record<AccountLang, AccountCopy>> = { id: ID, en: EN };
