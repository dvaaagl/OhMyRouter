// Admin screens for menu sections, trials, referrals, compensation, tickets, funnel and profit.
import type { InlineButton, Keyboard } from "./client.js";
import { send, show, toast, type BotDeps, type Target } from "./context.js";
import { bar, dateTime, DIV, E, esc, idr, requestLimitsLine, tokens } from "./format.js";
import { closeTicket, compensate, compensationError, funnel, MAX_TICKET_TEXT, profitReport, replyTicket, trialSettings, type ProfitRow } from "./growth.js";
import { referralSettings } from "./referral.js";
import type { BotUser } from "./store.js";
import { maintenanceKeys, readMaintenance, setMaintenance } from "./maintenance.js";

const ADMIN_HOME: InlineButton = { text: "🛠 Panel penjual", callback_data: "a:home" };
const TICKETS: InlineButton = { text: "✉️ Tiket", callback_data: "a:tix" };
const STATUS_ICON = { OPEN: "🔴", ANSWERED: "🟢", CLOSED: "⚪️" } as const;

/** The panel's sections, so the home screen stays short. */
const SECTIONS: Readonly<Record<string, { readonly title: string; readonly sub: string; readonly rows: Keyboard }>> = {
  shop: {
    title: `${E.buy} <b>Toko</b>`,
    sub: "Apa yang dijual dan cara menarik pembeli baru.",
    rows: [
      [{ text: "📦 Paket", callback_data: "a:pkgs", style: "primary" }, { text: "🎟 Promo", callback_data: "a:promos", style: "primary" }],
      [{ text: "🆓 Free trial", callback_data: "a:tri" }, { text: "👥 Undang teman", callback_data: "a:ref" }],
    ],
  },
  buyers: {
    title: `${E.users} <b>Pelanggan</b>`,
    sub: "Cari pembeli, kirim pesan, dan beri kompensasi.",
    rows: [
      [{ text: "👥 Cari pembeli", callback_data: "a:users", style: "primary" }, { text: "⏳ Akan habis", callback_data: "a:exp", style: "primary" }],
      [{ text: "📣 Broadcast", callback_data: "a:bc" }, { text: "🎁 Kompensasi", callback_data: "a:comp" }],
      [{ text: "🏆 Top pembeli", callback_data: "a:tb" }, { text: "✉️ Tiket", callback_data: "a:tix" }],
    ],
  },
  money: {
    title: `${E.money} <b>Keuangan</b>`,
    sub: "Omzet, untung per paket, dan perjalanan pembeli.",
    rows: [
      [{ text: "📊 Laporan omzet", callback_data: "a:stats", style: "primary" }, { text: "💰 Untung per paket", callback_data: "a:prof", style: "primary" }],
      [{ text: "📈 Corong pembeli", callback_data: "a:fun" }, { text: "🏆 Top pembeli", callback_data: "a:tb" }],
    ],
  },
  system: {
    title: `${E.gear} <b>Sistem</b>`,
    sub: "Kesehatan router, trafik, dan penyalahgunaan.",
    rows: [
      [{ text: "📈 Trafik", callback_data: "a:traffic", style: "primary" }, { text: "🧠 Provider", callback_data: "a:health", style: "primary" }],
      [{ text: "🏆 Top model", callback_data: "a:tm:1" }, { text: "🚨 Abuse & token", callback_data: "a:ab" }],
      [{ text: "🛠 Maintenance", callback_data: "a:mt" }],
    ],
  },
};

/** Maintenance status, with the keys that keep working. */
async function showMaintenance(deps: BotDeps, target: Target, confirm: "on" | "off" | null = null): Promise<void> {
  const settings = await readMaintenance(deps);
  const keep = (await maintenanceKeys(deps, settings)).filter((key) => key.allowed);
  const keys = keep.length === 0 ? `${E.warn} Tidak ada key admin yang dikecualikan. Atur di web console, menu Maintenance.` : keep.map((key) => `${E.key} <code>${esc(key.keyPrefix)}…</code> ${esc(key.name)}`).join("\n");
  const head = settings.enabled
    ? `🛠 <b>Maintenance AKTIF</b>\nSejak ${dateTime(settings.since)}. Semua key pelanggan berhenti.`
    : `${E.ok} <b>Maintenance mati</b>\nRouter melayani semua pelanggan seperti biasa.`;
  const ask = confirm === "on"
    ? `\n\n${E.warn} <b>Yakin mulai maintenance?</b>\nSemua API key pelanggan langsung berhenti dan semua pengguna menerima pengumuman.`
    : confirm === "off" ? `\n\n${E.warn} <b>Selesaikan maintenance?</b>\nSemua key pelanggan aktif lagi dan pengguna menerima kabar.` : "";
  const rows: Keyboard = confirm === "on"
    ? [[{ text: "✅ Ya, mulai sekarang", callback_data: "a:mtY", style: "danger" }, { text: "⬅️ Batal", callback_data: "a:mt" }]]
    : confirm === "off" ? [[{ text: "✅ Ya, selesai", callback_data: "a:mtN", style: "success" }, { text: "⬅️ Batal", callback_data: "a:mt" }]]
      : [[settings.enabled ? { text: "✅ Selesaikan maintenance", callback_data: "a:mtoff", style: "success" } : { text: "🛠 Mulai maintenance", callback_data: "a:mton", style: "danger" }], [{ text: "🔄 Muat ulang", callback_data: "a:mt" }, ADMIN_HOME]];
  await show(deps, target, `${head}\n\n<b>Tetap jalan selama maintenance</b>\n${keys}${ask}`, rows);
}

async function showTickets(deps: BotDeps, target: Target): Promise<void> {
  const list = await deps.shop.listTickets({ limit: 12 });
  await show(deps, target, `${E.help} <b>Tiket bantuan</b>\n\n${list.length === 0 ? `${E.ok} Tidak ada tiket yang terbuka.` : "🔴 Menunggu jawabanmu   🟢 Sudah dijawab"}`, [
    ...list.map((ticket): InlineButton[] => [{ text: `${STATUS_ICON[ticket.status]} ${ticket.name || ticket.telegramId}: ${ticket.subject}`.slice(0, 60), callback_data: `a:tk:${ticket.id}` }]),
    [{ text: "🔄 Muat ulang", callback_data: "a:tix" }, ADMIN_HOME],
  ]);
}

/** A ticket as a conversation; the newest messages are kept when it is too long for one message. */
async function showTicket(deps: BotDeps, target: Target, ticketId: string): Promise<void> {
  const found = await deps.shop.getTicket(ticketId);
  if (found === null) return show(deps, target, "Tiket tidak ditemukan.", [[TICKETS]]);
  const { ticket, messages } = found;
  const lines: string[] = [];
  let size = 0;
  for (const message of [...messages].reverse()) {
    const line = `${message.fromAdmin ? "🛠 <b>Admin</b>" : `👤 <b>${esc(ticket.name || "Pembeli")}</b>`} · ${dateTime(message.createdAt)}\n<blockquote>${esc(message.body.slice(0, 600))}${message.body.length > 600 ? "…" : ""}</blockquote>`;
    if (size + line.length > 3_200 && lines.length > 0) break;
    size += line.length;
    lines.unshift(line);
  }
  await show(deps, target, `${E.help} <b>Tiket</b> <code>${esc(ticket.id)}</code> ${STATUS_ICON[ticket.status]}\n${ticket.username === null ? "" : `@${esc(ticket.username)} · `}<code>${ticket.telegramId}</code>\n${lines.length < messages.length ? `<i>${messages.length - lines.length} pesan lama disembunyikan.</i>\n` : ""}\n${lines.join("\n")}`, [
    ...(ticket.status === "CLOSED" ? [] : [[{ text: "↩️ Balas", callback_data: `a:tkr:${ticket.id}`, style: "primary" as const }, { text: "✅ Tutup tiket", callback_data: `a:tkc:${ticket.id}` }]]),
    [{ text: "👤 Profil pembeli", callback_data: `a:u:${ticket.telegramId}` }, TICKETS],
  ]);
}

async function showFunnel(deps: BotDeps, target: Target, window: string): Promise<void> {
  const days = window === "all" ? null : window === "7" ? 7 : 30;
  const counts = await funnel(deps, days);
  const steps: Array<[string, number]> = [["Buka bot", counts.users], ["Join channel", counts.joined], ["Lihat paket", counts.viewed], ["Buat pesanan", counts.ordered], ["Bayar lunas", counts.paid]];
  const percent = (value: number, of: number): string => (of === 0 ? "-" : `${Math.round((value / of) * 100)}%`);
  const body = steps.map(([label, value]) => `<b>${label}</b> · ${value}\n${bar(counts.users === 0 ? 0 : value / counts.users)} ${percent(value, counts.users)}`).join("\n");
  await show(deps, target, `${E.chartUp} <b>Corong pembeli</b>\n<i>${days === null ? "Semua pengguna sejak awal." : `Pengguna baru ${days} hari terakhir.`}</i>\n\n${body}\n${DIV}\n${E.free} Pakai free trial: <b>${counts.trial}</b>\n${E.buy} Lanjut beli setelah trial: <b>${counts.trialPaid}</b> (${percent(counts.trialPaid, counts.trial)})`, [
    (["7", "30", "all"] as const).map((key): InlineButton => ({ text: `${key === (days === null ? "all" : String(days)) ? "✅ " : ""}${key === "all" ? "Semua" : `${key} hari`}`, callback_data: `a:fun:${key}` })),
    [{ text: "⬅️ Keuangan", callback_data: "a:m:money" }, ADMIN_HOME],
  ]);
}

const ROW_LABELS: Readonly<Record<Exclude<ProfitRow["kind"], "package">, string>> = { trial: "Free trial", internal: "Key admin & lainnya", unused: "Provider tidak terpakai" };

async function showProfit(deps: BotDeps, target: Target, days: number): Promise<void> {
  const report = await profitReport(deps, days);
  const sold = report.rows.filter((row) => row.kind === "package");
  const other = report.rows.filter((row) => row.kind !== "package");
  const body = sold.length === 0 ? "Belum ada paket yang terjual atau terpakai." : sold.slice(0, 12).map((row) => `${row.profitIdr >= 0 ? "🟢" : "🔴"} <b>${esc(row.name)}</b> · ${row.orders}x\nMasuk ${idr(row.revenueIdr)} · modal ${idr(row.costIdr)}\nUntung <b>${idr(row.profitIdr)}</b> · ${tokens(row.weightedTokens)} token`).join("\n\n");
  const extra = other.length === 0 ? "" : `\n${DIV}\n<b>Biaya lain</b>\n${other.map((row) => `${row.kind === "package" ? "" : ROW_LABELS[row.kind]}: ${idr(row.costIdr)}${row.weightedTokens === 0 ? "" : ` · ${tokens(row.weightedTokens)} token`}`).join("\n")}`;
  const warning = report.unpriced.length === 0 ? "" : `\n\n<blockquote>${E.warn} Harga modal belum diisi untuk <b>${report.unpriced.slice(0, 8).map(esc).join(", ")}</b>${report.unpriced.length > 8 ? ` dan ${report.unpriced.length - 8} lainnya` : ""}, jadi untung di atas masih ketinggian. Isi di web console, menu Profit.</blockquote>`;
  await show(deps, target, `${E.money} <b>Untung per paket</b>\n<i>${days} hari terakhir.</i>\n\n<blockquote>Omzet <b>${idr(report.revenueIdr)}</b>\nModal <b>${idr(report.costIdr)}</b>\nUntung <b>${idr(report.profitIdr)}</b></blockquote>\n\n${body}${extra}${warning}`, [
    [7, 30].map((value): InlineButton => ({ text: `${value === days ? "✅ " : ""}${value} hari`, callback_data: `a:prof:${value}` })),
    [{ text: "⬅️ Keuangan", callback_data: "a:m:money" }, ADMIN_HOME],
  ]);
}

async function showTrial(deps: BotDeps, target: Target): Promise<void> {
  const [settings, stats] = await Promise.all([trialSettings(deps), deps.shop.trialStats()]);
  await show(deps, target, `${E.free} <b>Free trial</b>   ${settings.enabled ? "🟢 aktif" : "⚪️ mati"}\n\n<blockquote>${E.infinity} Token unlimited selama <b>${settings.hours} jam</b>\n${E.bolt} ${settings.parallel} paralel · ${settings.rpm} RPM · maks ${settings.maxIps} IP\n${requestLimitsLine(settings.maxInputTokens, settings.models) ?? "📥 Tanpa batas token per request · 🧠 Semua model"}\n${E.lock} 1 ID Telegram hanya 1x klaim</blockquote>\n\nSudah klaim: <b>${stats.claimed}</b>\nSedang berjalan: <b>${stats.running}</b>\n\n<i>${E.info} Durasi dan batas diubah di web console, menu Growth.</i>`, [
    [settings.enabled ? { text: "⏸ Matikan free trial", callback_data: "a:trt", style: "danger" } : { text: "▶️ Nyalakan free trial", callback_data: "a:trt", style: "success" }],
    [{ text: "⬅️ Toko", callback_data: "a:m:shop" }, ADMIN_HOME],
  ]);
}

async function showReferrals(deps: BotDeps, target: Target): Promise<void> {
  const [settings, top] = await Promise.all([referralSettings(deps), deps.shop.topReferrers(10)]);
  await show(deps, target, `${E.users} <b>Undang teman</b>   ${settings.enabled ? "🟢 aktif" : "⚪️ mati"}\n\n<blockquote>Bonus pengundang <b>+${settings.days} hari</b>${settings.tokens > 0 ? `, key per token juga <b>+${tokens(settings.tokens)}</b>` : ""}, saat temannya pertama kali membayar.</blockquote>\n\n<b>${E.trophy} Pengundang teratas</b>\n${top.length === 0 ? "Belum ada." : top.map((row, index) => `${["🥇", "🥈", "🥉"][index] ?? `${index + 1}.`} ${esc(row.name || String(row.telegramId))} · undang ${row.invited} · beli ${row.paid}`).join("\n")}\n\n<i>${E.info} Besar bonus diubah di web console, menu Growth.</i>`, [
    [settings.enabled ? { text: "⏸ Matikan", callback_data: "a:rft", style: "danger" } : { text: "▶️ Nyalakan", callback_data: "a:rft", style: "success" }],
    [{ text: "⬅️ Toko", callback_data: "a:m:shop" }, ADMIN_HOME],
  ]);
}

async function askCompensation(deps: BotDeps, target: Target): Promise<void> {
  const audience = await deps.shop.compensationAudience();
  if (audience.keys === 0) return show(deps, target, `${E.promo} <b>Kompensasi massal</b>\n\nBelum ada pembeli dengan paket aktif.`, [[{ text: "⬅️ Pelanggan", callback_data: "a:m:buyers" }, ADMIN_HOME]]);
  await show(deps, target, `${E.promo} <b>Kompensasi massal</b>\n\nTambah masa aktif semua pembeli sekaligus, misalnya setelah gangguan.\n\n<blockquote>Akan kena <b>${audience.keys}</b> key milik <b>${audience.buyers}</b> pembeli.</blockquote>\n\nTambah berapa hari?`, [
    [1, 2, 3, 7].map((days): InlineButton => ({ text: `+${days} hari`, callback_data: `a:cmp:${days}`, style: "primary" })),
    [{ text: "⬅️ Pelanggan", callback_data: "a:m:buyers" }, ADMIN_HOME],
  ]);
}

/**
 * Routes the menu sections and growth screens of the admin panel.
 *
 * @param deps Bot dependencies.
 * @param target Where to respond.
 * @param admin The acting admin, with the state from before this press.
 * @param action Callback action.
 * @param a First argument.
 * @returns Whether the action was handled.
 */
export async function handleGrowthAdminCallback(deps: BotDeps, target: Target, admin: BotUser, action: string, a: string | undefined): Promise<boolean> {
  switch (action) {
    case "m": {
      const section = SECTIONS[a ?? ""];
      if (section === undefined) return false;
      await show(deps, target, `${section.title}\n<i>${section.sub}</i>`, [...section.rows, [ADMIN_HOME]]);
      return true;
    }
    case "tix": await showTickets(deps, target); return true;
    case "tk": await showTicket(deps, target, a ?? ""); return true;
    case "tkr":
      await deps.store.setState(admin.telegramId, "ticket_reply", { ticketId: a });
      // A new message, so the buyer's question stays visible above the prompt.
      await send(deps, target.chatId, `↩️ Kirim balasan untuk tiket <code>${esc(a)}</code>.`, [[{ text: "⬅️ Batal", callback_data: `a:tk:${a}` }]]);
      return true;
    case "tkc":
      await toast(deps, target, (await closeTicket(deps, a ?? "")) ? "Tiket ditutup" : "Tiket sudah ditutup");
      await showTickets(deps, target);
      return true;
    case "fun": await showFunnel(deps, target, a ?? "30"); return true;
    case "prof": await showProfit(deps, target, a === "7" ? 7 : 30); return true;
    case "tri": await showTrial(deps, target); return true;
    case "mt": await showMaintenance(deps, target); return true;
    case "mton": await showMaintenance(deps, target, "on"); return true;
    case "mtoff": await showMaintenance(deps, target, "off"); return true;
    case "mtY":
    case "mtN": {
      const result = await setMaintenance(deps, action === "mtY");
      await toast(deps, target, !result.changed ? "Tidak ada perubahan" : `Pengumuman dikirim ke ${result.recipients} pengguna`);
      await showMaintenance(deps, target);
      return true;
    }
    case "trt": {
      const settings = await trialSettings(deps);
      await deps.store.setSetting("trial", JSON.stringify({ ...settings, enabled: !settings.enabled }));
      await toast(deps, target, settings.enabled ? "Free trial dimatikan" : "Free trial aktif");
      await showTrial(deps, target);
      return true;
    }
    case "ref": await showReferrals(deps, target); return true;
    case "rft": {
      const settings = await referralSettings(deps);
      await deps.store.setSetting("referral", JSON.stringify({ ...settings, enabled: !settings.enabled }));
      await toast(deps, target, settings.enabled ? "Undang teman dimatikan" : "Undang teman aktif");
      await showReferrals(deps, target);
      return true;
    }
    case "comp": await askCompensation(deps, target); return true;
    case "cmp": {
      const days = Number(a);
      if (!Number.isInteger(days) || days < 1 || days > 365) return false;
      await deps.store.setState(admin.telegramId, "comp_message", { days });
      await show(deps, target, `${E.promo} <b>Kompensasi +${days} hari</b>\n\nKirim pesan untuk pembeli, misalnya:\n<blockquote>Maaf atas gangguan tadi malam. Sebagai gantinya, masa aktif kamu kami tambah.</blockquote>`, [[{ text: "⬅️ Batal", callback_data: "a:comp" }]]);
      return true;
    }
    case "cmpY": {
      const draft = admin.state === "comp_confirm" ? admin.stateData : {};
      const input = { id: String(draft.id ?? ""), days: Number(draft.days), tokens: 0, message: String(draft.message ?? ""), actor: String(admin.telegramId) };
      if (input.id !== a || compensationError(input) !== null) {
        await toast(deps, target, "Konfirmasi ini sudah tidak berlaku. Mulai lagi.", true);
        await askCompensation(deps, target);
        return true;
      }
      const applied = await compensate(deps, input, (delivered, failed) => send(deps, target.chatId, `${E.ok} Pemberitahuan kompensasi terkirim ke <b>${delivered}</b> pembeli${failed === 0 ? "" : `, gagal <b>${failed}</b>`}.`, [[ADMIN_HOME]]));
      await show(deps, target, applied === null ? "Kompensasi ini sudah pernah diterapkan." : `${E.ok} <b>Kompensasi diterapkan</b>\n\n<b>+${input.days} hari</b> untuk ${applied.keys} key milik ${applied.buyers} pembeli. Pemberitahuan sedang dikirim.`, [[ADMIN_HOME]]);
      return true;
    }
    default: return false;
  }
}

/**
 * Handles an admin's typed answer for a ticket or compensation.
 *
 * @param deps Bot dependencies.
 * @param admin The acting admin, including state.
 * @param chatId Admin chat.
 * @param text Message text.
 * @returns Whether the message was consumed.
 */
export async function handleGrowthAdminState(deps: BotDeps, admin: BotUser, chatId: number, text: string): Promise<boolean> {
  if (admin.state === "ticket_reply") {
    const ticketId = String(admin.stateData.ticketId ?? "");
    if (text === "" || text.length > MAX_TICKET_TEXT) {
      await send(deps, chatId, `Kirim balasan berupa teks, maksimal ${MAX_TICKET_TEXT} karakter.`, [[{ text: "⬅️ Batal", callback_data: `a:tk:${ticketId}` }]]);
      return true;
    }
    await deps.store.setState(admin.telegramId, null);
    const result = await replyTicket(deps, ticketId, text, admin.telegramId);
    const answer = { sent: `${E.ok} Balasan terkirim.`, undelivered: `${E.warn} Balasan disimpan, tapi pesan ke pembeli gagal terkirim.`, closed: "Tiket ini sudah ditutup." }[result];
    await send(deps, chatId, answer, [[{ text: "💬 Lihat tiket", callback_data: `a:tk:${ticketId}` }, TICKETS]]);
    return true;
  }
  if (admin.state === "comp_message") {
    const days = Number(admin.stateData.days);
    const id = `bot-${crypto.randomUUID().slice(0, 13)}`;
    if (compensationError({ id, days, tokens: 0, message: text }) !== null) {
      await send(deps, chatId, "Kirim pesan berupa teks, 1 sampai 1000 karakter.", [[{ text: "⬅️ Batal", callback_data: "a:comp" }]]);
      return true;
    }
    await deps.store.setState(admin.telegramId, "comp_confirm", { id, days, message: text });
    const audience = await deps.shop.compensationAudience();
    const keyboard: Keyboard = [[{ text: `✅ Terapkan ke ${audience.buyers} pembeli`, callback_data: `a:cmpY:${id}`, style: "success" }], [{ text: "⬅️ Batal", callback_data: "a:comp" }]];
    await send(deps, chatId, `${E.promo} <b>Cek dulu sebelum diterapkan</b>\n\n<b>+${days} hari</b> untuk <b>${audience.keys}</b> key milik <b>${audience.buyers}</b> pembeli.\n\n<blockquote>${esc(text)}</blockquote>`, keyboard);
    return true;
  }
  return false;
}
