import { useState, type Dispatch, type SetStateAction } from "react";
import { RotateCcw } from "lucide-react";

import type { LandingCopy } from "./copy";
import { StreamLine } from "./visuals";

const LANES = ["A", "B", "C"] as const;
const TOOLS = ["Claude Code", "Codex CLI", "OpenCode", "Cline", "Kilo Code", "Factory Droid", "Hermes Agent", "OpenAI SDK", "Anthropic SDK"];
const ENDPOINTS = [["/v1/chat/completions", "OpenAI Chat"], ["/v1/responses", "OpenAI Responses"], ["/v1/messages", "Anthropic Messages"]] as const;

interface BoardProps {
  readonly t: LandingCopy;
  readonly down: ReadonlySet<string>;
  readonly setDown: Dispatch<SetStateAction<ReadonlySet<string>>>;
}

/** Three routes the visitor can switch off; the request takes the first one still up. */
function Board({ t, down, setDown }: BoardProps) {
  const winner = LANES.find((lane) => !down.has(lane));
  const toggle = (lane: string): void => {
    setDown((current) => {
      const next = new Set(current);
      if (!next.delete(lane)) next.add(lane);
      return next;
    });
  };
  return (
    <div className="board">
      <p className="board-hint">{t.board.hint}</p>
      <ul>
        {LANES.map((lane, index) => {
          const off = down.has(lane);
          const tried = winner === undefined || index <= LANES.indexOf(winner);
          const state = off ? (tried ? "is-failed" : "is-off") : lane === winner ? "is-live" : "is-spare";
          return (
            <li key={lane} className={`route ${state}`}>
              <span className="route-name">{t.board.lane(lane)}</span>
              <span className="route-line" aria-hidden="true"><i /></span>
              <button type="button" role="switch" aria-checked={!off} aria-label={t.board.lane(lane)} className="switch" onClick={() => toggle(lane)}>
                <span>{off ? t.board.down : t.board.up}</span>
                <i aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      <p className={winner === undefined ? "verdict is-bad" : "verdict"} aria-live="polite">
        <code>{winner === undefined ? "503" : "200"}</code>
        <span>{winner === undefined ? t.board.none : t.board.served(winner)}</span>
        {down.size > 0 && <button type="button" className="text-button" onClick={() => setDown(new Set())}><RotateCcw size={13} aria-hidden="true" />{t.board.reset}</button>}
      </p>
    </div>
  );
}

/** What the gateway does: rerouting you can break yourself, the three wire formats, and streaming. */
export function Features({ t }: { readonly t: LandingCopy }) {
  const f = t.features;
  const [down, setDown] = useState<ReadonlySet<string>>(() => new Set(["A"]));
  const winner = LANES.find((lane) => !down.has(lane));
  // The strands behind the page read this: 0 down, 1 spare, 2 carrying the request.
  const routes = LANES.map((lane) => (down.has(lane) ? 0 : lane === winner ? 2 : 1)).join(" ");
  return (
    <section className="section" id="fitur">
      <div className="pane reroute" data-glass="32" data-board={routes}>
        <header className="head">
          <h2>{t.board.title}</h2>
          <p>{t.board.body}</p>
          <small>{t.board.caption}</small>
        </header>
        <Board t={t} down={down} setDown={setDown} />
      </div>
      <div className="duo">
        <article className="pane" data-glass="32">
          <h3>{f.compat.title}</h3>
          <p>{f.compat.body}</p>
          <ul className="wires">
            {ENDPOINTS.map(([path, name]) => <li key={path}><code>{path}</code><span>{name}</span></li>)}
          </ul>
          <p className="works"><b>{t.stage.works}</b> {TOOLS.join(", ")}.</p>
        </article>
        <article className="pane live" data-glass="32">
          <h3>{f.stream.title}</h3>
          <p>{f.stream.body}</p>
          <StreamLine text={f.stream.sample} />
        </article>
      </div>
    </section>
  );
}
