# OKFBench Chat

A small web app that lets you see how organizing docs differently changes what an AI assistant finds and answers.

[Live demo](https://okf-bench.sabithsb.in/) · [Open Knowledge Format](https://github.com/GoogleCloudPlatform/open-knowledge-format)

## What it compares

| Mode | Plain-English version |
| --- | --- |
| **OKF** | Finds the best matching **note cards** (one topic per file), then follows their Markdown links to pull in related cards. |
| **BM25** | Classic **smart keyword search** over longer documents. Ranks pages by matching words, with no link following. |
| **Hybrid** | **Takes turns** picking results from OKF and BM25 until it hits the source limit. |

Every mode uses the same source limit (5 by default) and the same answer model. You can see which sources were picked, how long retrieval and the answer took, and how many tokens were used. (Timings leave out database writes and browser rendering.)

A few honest notes:
- There is **no vector / embedding search** here—just linked concept cards vs. keyword search.
- **Infant Guard** is a fictional newborn-care app used as sample data. It is not a real medical system or clinical advice.
- The note cards and longer docs cover the same topic, but they aren't word-for-word identical.
- This is a hands-on explorer, not a benchmark that declares a winner.

## Try it out

Ask **"How does an approved nutrition plan reach parents?"** and click **Compare all 3** (or press `Ctrl+Enter`) to run it in every mode. Click any bracketed citation like `[nutrition-plan-module]` to jump straight to that source, and compare what each mode actually found before looking at speed or scores.

Each question is sent on its own—earlier messages in the chat aren't used as context. Score numbers only make sense within the same mode, not across modes.

## Run it on your computer

You need Python 3.12+.

```bash
python -m venv .venv
```

Activate the virtual environment:
- **Windows (PowerShell):** `.venv\Scripts\Activate.ps1`
- **macOS / Linux:** `source .venv/bin/activate`

Install packages and start the app:

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload
```

Open `http://127.0.0.1:8000`. It works right away with local SQLite and offline preview answers—no API key needed.

### Turn on real AI answers (optional)

Copy `.env.example` to `.env` and add either `GROQ_API_KEY` or `OPENAI_API_KEY`.
- If both are set, **Groq** is used.
- Default models are `openai/gpt-oss-20b` (Groq) and `gpt-4o-mini` (OpenAI). Set `LLM_MODEL` to pick a different one.
- Set `LLM_STUB=true` to force offline preview answers (always reports 0 tokens).

If you edit files inside `knowledge/`, restart the app to pick up the changes.

### Settings you can tweak

- `TOP_K` — max sources returned per run (default `5`).
- `OKF_HOP_DEPTH` — how many links deep OKF follows from its top 2 matching cards (default `2`).
- `DATABASE_URL` — defaults to local SQLite; point it to Postgres if you want an external database.

## What's in each folder

- `app/retrieval/` — the OKF link follower, BM25 keyword search, and hybrid mixer.
- `app/routers/chat.py` — handles chat requests and saves run history.
- `app/services/llm.py` — calls Groq or OpenAI, or returns the offline preview.
- `knowledge/` — 24 linked concept cards (`okf/`) and 12 longer docs (`corpus/`).
- `static/` & `templates/` — plain HTML, CSS, and JavaScript (no frontend build step).
- `tests/` — quick checks for retrieval and the API.

## API

- `GET /health` — tells you if the app is up, whether it's using live AI or offline preview, and which database it uses.
- `POST /api/chat` — send `{ "question": "...", "mode": "okf" }` (`okf`, `bm25`, or `hybrid`).
- `GET /api/runs?session_id=...` — lists recent runs for that session.

The response includes a random session ID that your browser saves locally. Clicking **New session** clears the screen and starts a new ID, but doesn't delete anything from the database. Interactive API docs live at `/docs`.

## Run the checks

```bash
pip install -r requirements-dev.txt
python -m unittest discover -s tests -v
```

## Deployment

This branch includes the Modal + Supabase + Cloudflare setup. See [MODAL_DEPLOY.md](MODAL_DEPLOY.md) for step-by-step instructions.

---

MIT licensed. Created by [Sabii](https://sabithsb.fermyon.app/).
