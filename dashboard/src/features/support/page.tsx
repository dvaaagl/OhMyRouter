import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { LifeBuoy } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Dialog } from "../../components/ui/dialog";
import { Label, Textarea } from "../../components/ui/input";
import { StatePanel } from "../../components/ui/state";
import { Tabs } from "../../components/ui/tabs";
import { apiGet, apiPost } from "../../lib/api";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";

type Status = "OPEN" | "ANSWERED" | "CLOSED";

interface Ticket {
  readonly id: string;
  readonly telegramId: number;
  readonly name: string;
  readonly username: string | null;
  readonly subject: string;
  readonly status: Status;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface Message { readonly fromAdmin: boolean; readonly body: string; readonly createdAt: string }

const STATUS: Record<Status, { readonly label: string; readonly tone: "warn" | "ok" | "default" }> = {
  OPEN: { label: "Needs answer", tone: "warn" },
  ANSWERED: { label: "Answered", tone: "ok" },
  CLOSED: { label: "Closed", tone: "default" },
};
const KEY = ["shop-tickets"];
const buyer = (ticket: Ticket): string => `${ticket.name || "No name"}${ticket.username === null ? "" : ` @${ticket.username}`}`;

function Conversation({ ticketId, onClose }: { readonly ticketId: string; readonly onClose: () => void }) {
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const query = useQuery({ queryKey: [...KEY, "detail", ticketId], queryFn: () => apiGet<{ ticket: Ticket; messages: Message[] }>(`/shop/tickets/${encodeURIComponent(ticketId)}`), refetchInterval: 10_000 });
  const refresh = (): void => void queryClient.invalidateQueries({ queryKey: KEY });
  const onError = (error: unknown): void => { toast.error(getErrorMessage(error)); refresh(); };
  const reply = useMutation({
    mutationFn: () => apiPost<{ delivered: boolean }>(`/shop/tickets/${encodeURIComponent(ticketId)}/reply`, { text }),
    onSuccess: ({ delivered }) => {
      if (delivered) toast.success("Answer sent on Telegram");
      else toast.error("Saved, but Telegram could not deliver it. The buyer may have blocked the bot");
      setText("");
      refresh();
    },
    onError,
  });
  const close = useMutation({ mutationFn: () => apiPost(`/shop/tickets/${encodeURIComponent(ticketId)}/close`, {}), onSuccess: () => { toast.success("Ticket closed"); refresh(); onClose(); }, onError });
  const ticket = query.data?.ticket;
  return (
    <Dialog open wide onClose={onClose} title={ticket === undefined ? "Ticket" : buyer(ticket)}>
      {query.isError && <p className="text-sm text-[var(--red)]">{getErrorMessage(query.error)}</p>}
      {query.data === undefined && !query.isError && <p className="text-sm text-[var(--text-2)]">Loading conversation…</p>}
      {query.data !== undefined && ticket !== undefined && (
        <div className="space-y-4">
          <p className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-2)]"><Badge tone={STATUS[ticket.status].tone}>{STATUS[ticket.status].label}</Badge>{ticket.id} · Telegram ID {ticket.telegramId}</p>
          <ol className="space-y-2">
            {query.data.messages.map((message, index) => (
              <li key={index} className={`max-w-[85%] rounded-2xl border border-[var(--inner-border)] px-3 py-2 text-sm ${message.fromAdmin ? "ml-auto bg-[var(--accent-soft)]" : "bg-[var(--hover)]"}`}>
                <p className="whitespace-pre-wrap break-words">{message.body}</p>
                <p className="mt-1 text-[11px] text-[var(--text-2)]">{message.fromAdmin ? "Admin" : "Buyer"} · {new Date(message.createdAt).toLocaleString()}</p>
              </li>
            ))}
          </ol>
          {ticket.status !== "CLOSED" && (
            <form onSubmit={(event) => { event.preventDefault(); reply.mutate(); }}>
              <Label htmlFor="ticket-reply">Answer, sent to the buyer on Telegram</Label>
              <Textarea id="ticket-reply" required maxLength={3000} value={text} onChange={(event) => setText(event.target.value)} />
              <div className="mt-3 flex justify-end gap-2">
                <Button type="button" variant="secondary" disabled={close.isPending || reply.isPending} onClick={() => close.mutate()}>Close ticket</Button>
                <Button type="submit" disabled={reply.isPending || text.trim() === ""}>{reply.isPending ? "Sending…" : "Send answer"}</Button>
              </div>
            </form>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** Support tickets opened in the bot, with their full conversations. */
export function SupportPage() {
  const [view, setView] = useState("open");
  const [selected, setSelected] = useState<string | null>(null);
  const query = useQuery({ queryKey: [...KEY, view], queryFn: () => apiGet<{ items: Ticket[]; waiting: number }>(`/shop/tickets${view === "all" ? "?closed=1" : ""}`), refetchInterval: 15_000 });
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Support" sub="Messages buyers send from the bot's help menu. Answers arrive in their chat." icon={LifeBuoy}>
          {query.data !== undefined && query.data.waiting > 0 && <Badge tone="warn">{query.data.waiting} waiting</Badge>}
        </CardHeader>
        <Tabs tabs={[{ id: "open", label: "Open" }, { id: "all", label: "All, closed included" }]} value={view} onChange={setView} ariaLabel="Ticket filter" />
      </Card>
      {query.isError ? <StatePanel kind="error" title="Tickets could not be loaded" description={getErrorMessage(query.error)} action={<Button variant="secondary" onClick={() => void query.refetch()}>Retry</Button>} />
        : query.data === undefined ? <StatePanel kind="loading" title="Loading tickets" />
          : query.data.items.length === 0 ? <StatePanel kind="empty" title="No tickets" description="Nobody is waiting for an answer." />
            : (
              <Card>
                <ul className="divide-y divide-white/5">
                  {query.data.items.map((ticket) => (
                    <li key={ticket.id} className="py-1 first:pt-0 last:pb-0">
                      <button type="button" onClick={() => setSelected(ticket.id)} className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl px-2 py-2 text-left hover:bg-[var(--hover)]">
                        <span className="min-w-0 flex-1">
                          <span className="block break-words text-sm font-semibold">{buyer(ticket)}</span>
                          <span className="block break-words text-xs text-[var(--text-2)]">{ticket.subject}</span>
                        </span>
                        <span className="text-right"><Badge tone={STATUS[ticket.status].tone}>{STATUS[ticket.status].label}</Badge><span className="mt-1 block text-[11px] text-[var(--text-3)]">{new Date(ticket.updatedAt).toLocaleString()}</span></span>
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
      {selected !== null && <Conversation ticketId={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}
