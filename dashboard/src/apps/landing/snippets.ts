/** A tool or SDK the quickstart can print a ready configuration for. */
export interface Snippet {
  readonly id: string;
  readonly name: string;
  /** File or place the snippet belongs in. */
  readonly file: string;
  /** API path the tool ends up calling. */
  readonly path: string;
  readonly render: (origin: string, model: string, words: { readonly settings: string; readonly prompt: string }) => string;
}

/** Every configuration the quickstart offers, coding agents first. */
export const SNIPPETS: readonly Snippet[] = [
  {
    id: "claude",
    name: "Claude Code",
    path: "/v1/messages",
    file: "terminal",
    render: (origin, model) => `export ANTHROPIC_BASE_URL="${origin}"
export ANTHROPIC_AUTH_TOKEN="YOUR_API_KEY"
export ANTHROPIC_MODEL="${model}"

claude`,
  },
  {
    id: "codex",
    name: "Codex CLI",
    path: "/v1/responses",
    file: "~/.codex/config.toml",
    render: (origin, model) => `model = "${model}"
model_provider = "ohmyrouter"

[model_providers.ohmyrouter]
name = "Oh My Router"
base_url = "${origin}/v1"
env_key = "OHMYROUTER_API_KEY"
wire_api = "responses"`,
  },
  {
    id: "opencode",
    name: "OpenCode",
    path: "/v1/chat/completions",
    file: "opencode.json",
    render: (origin, model) => `{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "ohmyrouter": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Oh My Router",
      "options": {
        "baseURL": "${origin}/v1",
        "apiKey": "{env:OHMYROUTER_API_KEY}"
      },
      "models": { "${model}": {} }
    }
  }
}`,
  },
  {
    id: "cline",
    name: "Cline",
    path: "/v1/chat/completions",
    file: "settings",
    render: (origin, model, { settings }) => `# ${settings}
API Provider   OpenAI Compatible
Base URL       ${origin}/v1
API Key        YOUR_API_KEY
Model ID       ${model}`,
  },
  {
    id: "curl",
    name: "cURL",
    path: "/v1/chat/completions",
    file: "terminal",
    render: (origin, model, { prompt }) => `curl ${origin}/v1/chat/completions \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${model}",
    "stream": true,
    "messages": [{ "role": "user", "content": "${prompt}" }]
  }'`,
  },
  {
    id: "python",
    name: "Python",
    path: "/v1/chat/completions",
    file: "main.py",
    render: (origin, model, { prompt }) => `from openai import OpenAI

client = OpenAI(base_url="${origin}/v1", api_key="YOUR_API_KEY")

reply = client.chat.completions.create(
    model="${model}",
    messages=[{"role": "user", "content": "${prompt}"}],
)
print(reply.choices[0].message.content)`,
  },
  {
    id: "node",
    name: "Node",
    path: "/v1/chat/completions",
    file: "main.mjs",
    render: (origin, model, { prompt }) => `import OpenAI from "openai";

const client = new OpenAI({ baseURL: "${origin}/v1", apiKey: "YOUR_API_KEY" });

const reply = await client.chat.completions.create({
  model: "${model}",
  messages: [{ role: "user", content: "${prompt}" }],
});
console.log(reply.choices[0].message.content);`,
  },
];
