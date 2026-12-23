import { useState } from "react";

import { CopyButton, Picker } from "./controls";
import type { LandingCopy } from "./copy";
import { useCopy } from "./data";
import { SNIPPETS } from "./snippets";

/** Pick a tool or SDK and copy its exact configuration, filled with a model that is live now. */
export function Quickstart({ t, model }: { readonly t: LandingCopy; readonly model: string }) {
  const [id, setId] = useState("claude");
  const { copied, copy } = useCopy();
  const snippet = SNIPPETS.find((item) => item.id === id) ?? SNIPPETS[0];
  if (snippet === undefined) return null;
  const origin = window.location.origin;
  const code = snippet.render(origin, model, { settings: t.stage.settings, prompt: t.guide.prompt });
  const facts = [
    [t.guide.baseUrl, `${origin}/v1`],
    [t.guide.openai, "POST /v1/chat/completions"],
    [t.guide.anthropic, "POST /v1/messages"],
    [t.guide.streaming, t.guide.streamingValue],
  ] as const;

  return (
    <section className="section" id="panduan">
      <header className="head" data-quiet="">
        <h2>{t.guide.title}</h2>
        <p>{t.guide.body}</p>
      </header>
      <div className="pane quick" data-glass="32">
        <Picker label={t.stage.agents} value={snippet.id} options={SNIPPETS} onChange={setId} panelId="quick-code" />
        <div className="quick-body">
          <div className="code" id="quick-code" role="tabpanel">
            <div className="code-bar">
              <span>{snippet.file}</span>
              <CopyButton t={t} done={copied === snippet.id} onCopy={() => copy(snippet.id, code)} />
            </div>
            <pre tabIndex={0}><code key={snippet.id}>{code}</code></pre>
          </div>
          <dl className="facts">
            {facts.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}
