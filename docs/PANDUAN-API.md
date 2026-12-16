# Panduan API Oh My Omop

Satu API key untuk semua model. Formatnya sama dengan OpenAI dan Anthropic, jadi aplikasi lamamu cukup diganti base URL, API key, dan nama modelnya.

## 1. Yang kamu butuhkan

| Data | Nilai |
|---|---|
| Base URL (format OpenAI) | `https://router.ohmyomop.biz.id/v1` |
| Base URL (format Anthropic, Claude Code) | `https://router.ohmyomop.biz.id` |
| API key | Dari bot [@ohmyrouter_ai](https://t.me/ohmyrouter_ai), menu **Key saya**. Diawali `omp-` |
| Model | `subq-savant-1.4` atau `subq-savant-latest` |

Daftar model bisa berubah. Cek yang terbaru di menu **Model** pada bot atau lewat bagian 3.

Di semua contoh, ganti `YOUR_API_KEY` dengan key kamu.

## 2. Coba pertama kali

**Linux, macOS, Git Bash**

```bash
curl https://router.ohmyomop.biz.id/v1/chat/completions \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"subq-savant-1.4","messages":[{"role":"user","content":"Halo"}]}'
```

**Windows PowerShell**

```powershell
$body = @{
  model    = "subq-savant-1.4"
  messages = @(@{ role = "user"; content = "Halo" })
} | ConvertTo-Json -Depth 5

$reply = Invoke-RestMethod "https://router.ohmyomop.biz.id/v1/chat/completions" -Method Post `
  -Headers @{ Authorization = "Bearer YOUR_API_KEY" } -ContentType "application/json" -Body $body
$reply.choices[0].message.content
```

Jawabannya ada di `choices[0].message.content`. Jumlah token ada di `usage`.

## 3. Lihat daftar model

```bash
curl https://router.ohmyomop.biz.id/v1/models -H "Authorization: Bearer YOUR_API_KEY"
```

Pakai nilai `id` persis seperti yang tertulis.

## 4. Python

```bash
pip install openai
```

```python
from openai import OpenAI

client = OpenAI(
    base_url="https://router.ohmyomop.biz.id/v1",
    api_key="YOUR_API_KEY",
)

# Jawaban sekaligus
reply = client.chat.completions.create(
    model="subq-savant-1.4",
    messages=[
        {"role": "system", "content": "Jawab singkat dalam bahasa Indonesia."},
        {"role": "user", "content": "Apa itu API?"},
    ],
)
print(reply.choices[0].message.content)

# Jawaban mengalir (streaming)
stream = client.chat.completions.create(
    model="subq-savant-1.4",
    messages=[{"role": "user", "content": "Tulis pantun tentang kopi"}],
    stream=True,
)
for chunk in stream:
    if chunk.choices and chunk.choices[0].delta.content:
        print(chunk.choices[0].delta.content, end="", flush=True)
```

## 5. Node.js

```bash
npm install openai
```

```js
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "https://router.ohmyomop.biz.id/v1",
  apiKey: "YOUR_API_KEY",
});

const reply = await client.chat.completions.create({
  model: "subq-savant-1.4",
  messages: [{ role: "user", content: "Halo" }],
});
console.log(reply.choices[0].message.content);
```

Simpan sebagai file `.mjs`, lalu jalankan dengan `node nama-file.mjs`.

## 6. Percakapan bersambung

API tidak mengingat chat sebelumnya. Kirim ulang riwayatnya di setiap request:

```json
{
  "model": "subq-savant-1.4",
  "messages": [
    { "role": "user", "content": "Namaku Budi" },
    { "role": "assistant", "content": "Halo Budi!" },
    { "role": "user", "content": "Siapa namaku?" }
  ]
}
```

Riwayat yang panjang memakai lebih banyak token.

## 7. Tool calling

```json
{
  "model": "subq-savant-1.4",
  "messages": [{ "role": "user", "content": "Cuaca di Jakarta?" }],
  "tools": [{
    "type": "function",
    "function": {
      "name": "cek_cuaca",
      "description": "Cek cuaca sebuah kota",
      "parameters": {
        "type": "object",
        "properties": { "kota": { "type": "string" } },
        "required": ["kota"]
      }
    }
  }]
}
```

Model membalas `tool_calls` berisi nama fungsi dan argumennya. Jalankan fungsi itu di programmu, lalu kirim hasilnya sebagai pesan `role: "tool"` dengan `tool_call_id` yang sama.

## 8. Pasang di aplikasi

### Claude Code

Linux dan macOS:

```bash
export ANTHROPIC_BASE_URL="https://router.ohmyomop.biz.id"
export ANTHROPIC_AUTH_TOKEN="YOUR_API_KEY"
export ANTHROPIC_MODEL="subq-savant-1.4"
export ANTHROPIC_DEFAULT_HAIKU_MODEL="subq-savant-1.4"
claude
```

Windows PowerShell:

```powershell
$env:ANTHROPIC_BASE_URL = "https://router.ohmyomop.biz.id"
$env:ANTHROPIC_AUTH_TOKEN = "YOUR_API_KEY"
$env:ANTHROPIC_MODEL = "subq-savant-1.4"
$env:ANTHROPIC_DEFAULT_HAIKU_MODEL = "subq-savant-1.4"
claude
```

Base URL di sini **tanpa** `/v1`. Baris model wajib diisi, karena nama model bawaan Claude Code tidak ada di sini.

### Cline dan Roo Code

| Kolom | Isi |
|---|---|
| API Provider | OpenAI Compatible |
| Base URL | `https://router.ohmyomop.biz.id/v1` |
| API Key | `YOUR_API_KEY` |
| Model ID | `subq-savant-1.4` |

### OpenCode

File `~/.config/opencode/opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "omop": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Oh My Omop",
      "options": {
        "baseURL": "https://router.ohmyomop.biz.id/v1",
        "apiKey": "YOUR_API_KEY"
      },
      "models": {
        "subq-savant-1.4": { "name": "SubQ Savant 1.4" }
      }
    }
  }
}
```

### Aplikasi lain

Pilih penyedia **OpenAI Compatible** atau **Custom OpenAI**, lalu isi base URL, API key, dan nama model seperti tabel Cline.

## 9. Endpoint

| Method dan path | Format |
|---|---|
| `POST /v1/chat/completions` | OpenAI Chat Completions |
| `POST /v1/responses` | OpenAI Responses |
| `POST /v1/messages` | Anthropic Messages |
| `POST /v1/messages/count_tokens` | Perkiraan token sebelum kirim |
| `GET /v1/models` | Daftar model |

Key dikirim lewat `Authorization: Bearer YOUR_API_KEY` atau `x-api-key: YOUR_API_KEY`. Pakai salah satu saja.

## 10. Kalau muncul error

| Kode | Arti | Yang dilakukan |
|---|---|---|
| `400` | Isi request salah | Baca `message`. Pastikan `messages` berupa daftar dan hanya satu header key yang dikirim |
| `401` | Key salah, dijeda, atau masa aktifnya habis | Salin ulang key atau perpanjang di **Key saya** |
| `403` | Key diblokir karena pemakaian tidak wajar | Buka **Key saya** di bot, atau hubungi admin |
| `404` | Nama model salah | Ambil `id` dari `/v1/models` |
| `429` | Terlalu banyak request, paralel, atau IP; bisa juga saldo token habis | Tunggu sebentar, kurangi paralel, atau isi ulang token |
| `5xx` | Gangguan di server atau model | Coba lagi beberapa detik kemudian, dan cek menu **Status** di bot |

Untuk `429` dan `5xx`, tunggu 2 detik, lalu 4, lalu 8 sebelum mencoba lagi. Menembak terus tanpa jeda bisa membuat key diblokir.

Kalau menghubungi bantuan, sertakan `request_id` dari pesan error. Jangan kirim API key kamu.

## 11. Jaga API key

- Jangan taruh key di kode website, aplikasi HP, atau GitHub. Simpan di server atau environment variable.
- Batas paralel, request per menit, dan jumlah IP mengikuti paketmu. Lihat di **Key saya**.
- Key bocor? Buka **Key saya → pilih key → Ganti key**. Key lama langsung mati, masa aktif tetap.
