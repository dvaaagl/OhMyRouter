/**
 * Test helper: records a rich-message call in the classic shape the assertions read, so a
 * sendRichMessage looks like a sendMessage with `text` and an inline keyboard parsed from
 * its in-message buttons. The rich fields stay on the params too.
 */
export function classicView(method: string, params: Readonly<Record<string, unknown>>): { method: string; params: Record<string, any> } {
  const rich = params.rich_message as { html?: string } | undefined;
  if (rich?.html === undefined) return { method, params: { ...params } };
  const html = rich.html;
  const unescape = (value: string): string => value.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  const rows = [...html.matchAll(/<tg-button-row[^>]*>([\s\S]*?)<\/tg-button-row>/g)].map((row) =>
    [...(row[1] ?? "").matchAll(/<tg-button type="(\w+)" (data|url|text)="([^"]*)"[^>]*>([\s\S]*?)<\/tg-button>/g)].map((button) => {
      const label = (button[4] ?? "").replace(/<tg-emoji[^>]*>([^<]*)<\/tg-emoji>/g, "$1");
      const value = unescape(button[3] ?? "");
      return button[1] === "url" ? { text: label, url: value } : button[1] === "copy_text" ? { text: label, copy_text: { text: value } } : { text: label, callback_data: value };
    }),
  );
  const text = html
    .replace(/<tg-button-row[\s\S]*?<\/tg-button-row>/g, "")
    .replace(/<img[^>]*>/g, "")
    .replace(/<br\/>/g, "\n")
    .replace(/<\/(p|h\d|li|ul)>|<hr\/>/g, "\n")
    .replace(/<\/?(p|h\d|ul)>|<li>/g, "");
  const classic = method === "sendRichMessage" ? (params.media === undefined && (rich as { media?: unknown }).media === undefined ? "sendMessage" : "sendPhoto") : method;
  return { method: classic, params: { ...params, text, caption: text, reply_markup: { inline_keyboard: rows } } };
}
