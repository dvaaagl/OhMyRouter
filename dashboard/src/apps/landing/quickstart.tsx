import { useState } from "react";
import { ChevronDown } from "lucide-react";

import { CopyButton, Picker } from "./controls";
import type { LandingCopy } from "./copy";
import { useCopy } from "./data";
import { SNIPPETS } from "./snippets";
import { Tinted } from "./visuals";

/** Pick a tool or SDK and copy its exact configuration, filled with a model that is live now. */
export function Quickstart({ t, models }: { readonly t: LandingCopy; readonly models: readonly string[] }) {
  const [id, setId] = useState("claude");
  const [picked, setPicked] = useState<string | null>(null);
  const { copied, copy } = useCopy();
  const snippet = SNIPPETS.find((item) => item.id === id) ?? SNIPPETS[0];
  if (snippet === undefined) return null;
  const model = picked !== null && models.includes(picked) ? picked : (models[0] ?? "MODEL_ID");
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
        <div className="quick-bar">
          <Picker label={t.stage.agents} value={snippet.id} options={SNIPPETS} onChange={setId} panelId="quick-code" />
          {models.length > 1 && (
            <label className="model-select">
              <span>{t.nav.models}</span>
              <select value={model} onChange={(event) => setPicked(event.target.value)}>{models.map((item) => <option key={item} value={item}>{item}</option>)}</select>
              <ChevronDown size={16} aria-hidden="true" />
            </label>
          )}
        </div>
        <div className="quick-body">
          <div className="code" id="quick-code" role="tabpanel">
            <div className="code-bar">
              <span>{snippet.file}</span>
              <CopyButton t={t} done={copied === snippet.id} onCopy={() => copy(snippet.id, code)} />
            </div>
            <pre tabIndex={0}><code key={`${snippet.id} ${model}`}><Tinted code={code} /></code></pre>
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
