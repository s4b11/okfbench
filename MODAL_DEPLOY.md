# Deploying OKFBench to Modal + Supabase + Cloudflare

This deployment setup keeps the original repository code (`app/`, `templates/`, `static/`, `knowledge/`, `render.yaml`, `Procfile`) completely unchanged.

- **Compute:** Modal Starter plan (scales to zero when idle; no always-on CPU).
- **Database:** Supabase Postgres (external).
- **Public URL:** `https://okf-bench.sabithsb.in` via a Cloudflare Worker reverse proxy (since native Modal custom domains require the Team plan).

## 1. Prepare Supabase Postgres

1. Create (or open) your Supabase project.
2. Open **Connect** and copy the **Session pooler** URI (port **`5432`**), NOT the Direct connection or Transaction pooler:
   ```text
   postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres
   ```
   - **Why Session pooler (`5432`)?** Supabase's Direct connection (`db.<ref>.supabase.co`) is IPv6-only on the free tier, while the Session pooler is IPv4-compatible and supports `psycopg3` prepared statements without changing `app/db.py`.
   - Avoid the Transaction pooler (`6543`) unless `app/db.py` disables prepared statements (`prepare_threshold=None`).
   - URL-encode any special characters (`@`, `#`, `:`, `/`, `?`, `%`) in your password.
   - `app/config.py` automatically converts `postgresql://` or `postgres://` to `postgresql+psycopg://`.
   - Note: Free-tier Supabase projects pause after 7 days of database inactivity.
3. No manual SQL migration is required—FastAPI's `lifespan` runs `init_db()` on startup and creates the `chat_runs` table automatically.

## 2. Create the Modal Secret

Log in to Modal if you have not already (`modal setup`), then create a secret named `okfbench-secrets`:

```powershell
modal secret create okfbench-secrets `
  DATABASE_URL="postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres" `
  GROQ_API_KEY="your-groq-api-key" `
  LLM_MODEL="openai/gpt-oss-20b" `
  APP_NAME="OKFBench Chat"
```

- Leave out `GROQ_API_KEY` (or add `LLM_STUB="true"`) if you want offline stub preview mode.
- You can use `OPENAI_API_KEY` instead of `GROQ_API_KEY` (Groq takes precedence if both are set).
- Do **not** commit credentials or copy `.env` / `key.txt` into the image—`modal_app.py` only loads env vars from `okfbench-secrets`.

## 3. Deploy to Modal

```powershell
modal deploy modal_app.py
```

Modal will print your web endpoint URL, which looks like:

```text
https://<your-workspace>--okfbench.modal.run
```

Quick check before wiring DNS:

```powershell
curl.exe https://<your-workspace>--okfbench.modal.run/health
```

Expected response: `{"status":"ok","app":"OKFBench Chat","llm":"live","db":"postgres"}` (or `"llm":"stub"` if no API key was set).

## 4. Point `okf-bench.sabithsb.in` via Cloudflare Worker

Because `okf-bench.sabithsb.in` does not exist yet, Wrangler (or the Dashboard) will automatically create the DNS record and TLS certificate on the `sabithsb.in` Cloudflare zone.

### Option A: Deploy with Wrangler CLI

1. Edit [cloudflare-worker/wrangler.toml](cloudflare-worker/wrangler.toml) and replace `MODAL_HOST` with your Modal hostname (without `https://`, e.g. `<your-workspace>--okfbench.modal.run`).
2. Run:
   ```powershell
   cd cloudflare-worker
   npx wrangler login
   npx wrangler deploy
   ```

### Option B: Cloudflare Dashboard (no CLI)

1. Go to **Workers & Pages** → **Create** → **Create Worker** (name it `okf-bench-proxy`).
2. Paste the contents of [cloudflare-worker/worker.js](cloudflare-worker/worker.js) into the editor and deploy.
3. Under **Settings** → **Variables and Secrets**, add a plaintext variable:
   - `MODAL_HOST` = `<your-workspace>--okfbench.modal.run`
4. Under **Settings** → **Domains & Routes** → **Add** → **Custom Domain**, enter `okf-bench.sabithsb.in`.

## 5. Verify

```powershell
curl.exe https://okf-bench.sabithsb.in/health
```

Open `https://okf-bench.sabithsb.in` in your browser, send a question, and verify that:
- `db` reports `"postgres"`.
- A row appears in Supabase's `chat_runs` table.
- Reloading the page preserves **Your recent runs**.

## Notes & Tradeoffs

- **No always-on CPU:** `min_containers=0` (default) scales to zero when idle. `scaledown_window=300` keeps a container warm for 5 minutes after a request to minimize cold starts between consecutive visits.
- **Edge timeout:** Standard Cloudflare Worker requests have shorter wall-clock limits than [app/services/llm.py](app/services/llm.py)'s 45s LLM timeout. Groq is usually fast enough to avoid this, but a stalled upstream call may surface as an edge timeout.
- **Render cleanup:** Keep or remove [render.yaml](render.yaml) and [Procfile](Procfile) whenever you are ready—they are unused by Modal.
