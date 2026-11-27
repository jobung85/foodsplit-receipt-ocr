# food-split OCR service

Small HTTP wrapper around `bill_ocr.py` (RapidOCR 3.10 + PaddleOCR **PP-OCRv5** mobile
detection, latin recognition and PP-LCNet text-line orientation, ONNX on CPU). It is a copy
of the shared "OCR anything" engine, adapted to load models from `ocr-service/models/`.

* **Offline at runtime.** `bill_ocr` disables outbound sockets (`connect`, `getaddrinfo`, …)
  on import, so the process can only *serve*; models are loaded from local paths only and
  RapidOCR's default downloader (modelscope) is never used.
* **Pinned + verified.** Python deps are hash-locked (`requirements.lock`). Models are fetched
  by `fetch_models.py` from the pinned PaddlePaddle Hugging Face commits in
  `models/SOURCES.txt` and checked against `models/SHA256SUMS`; any mismatch aborts. Models
  are not committed (only the small `dict.txt` files, which are also hash-checked).

## API

| | |
|---|---|
| `GET /healthz` | `{"ok": true, "engine": "...", "lang": "latin"}` |
| `POST /ocr` | body = raw image bytes, `Content-Type: image/jpeg \| image/png \| image/webp`. Optional query `?preprocess=0`, `?min_conf=0.5`. Header `Authorization: Bearer <OCR_SERVICE_TOKEN>` when a token is set. |

`/ocr` returns bill_ocr's JSON: `lines[]` (top-to-bottom rows with `text`, `confidence`,
`min_confidence`, `low_confidence`, `box`), `full_text`, `mean_confidence`, `low_confidence`,
`variant_used`, `seconds` and `fields` (`merchant`, `date`, `total` guesses with `uncertain`).
Errors: 401 bad token, 413 too large, 415 wrong type, 422 unreadable image, 500 engine error.

## Environment

| Variable | Default | |
|---|---|---|
| `OCR_HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | bind address |
| `OCR_PORT` / `PORT` | `8080` | listen port (`PORT` is what Railway/Render set) |
| `OCR_SERVICE_TOKEN` | — | require `Authorization: Bearer …` or `X-OCR-Key: …` (use it on any public deployment) |
| `OCR_MAX_BYTES` | `10485760` | upload limit (larger bodies get 413) |
| `OCR_RATE_PER_MIN` | `20` | `/ocr` requests per client per minute (429 above it; `0` = off) |
| `MALLOC_ARENA_MAX` | `2` (set in Dockerfile) | caps glibc malloc arenas to keep peak RAM low |
| `OCR_LANG` | `latin` | `latin` (Indonesian/English, default) or `en` |
| `OCR_MODELS_DIR` | `./models` | where `fetch_models.py` puts / `bill_ocr` reads models |

## Run locally (Windows, uv)

```powershell
cd ocr-service
uv venv --python 3.12 .venv
uv pip install --python .venv --require-hashes -r requirements.lock
.venv\Scripts\python fetch_models.py          # downloads ~21 MB once, verifies sha256
.venv\Scripts\python server.py                # Ctrl+C to stop
```

Then in the app's `.env.local`: `OCR_SERVICE_URL=http://127.0.0.1:8080`. (macOS/Linux: same,
with `.venv/bin/python`. Plain pip: `pip install --require-hashes -r requirements.lock`.)

## Deploy (Docker) — not Vercel

Vercel functions can't host this (long-running Python + ONNX models). Use any Docker host:

```bash
docker build -t food-split-ocr ocr-service
docker run --rm -p 8080:8080 -e OCR_SERVICE_TOKEN=change-me food-split-ocr
```

* **Hostless (recommended free host, no card):** see *Deploy on Hostless* below.
* **Google Cloud Run (alternative, needs a billing account):** `deploy-cloudrun.sh`
  (`PROJECT=… OCR_SERVICE_TOKEN=… ./deploy-cloudrun.sh`; 1 GiB, concurrency 1, scale to zero).
* **Railway / Render / Fly.io:** create a service from this repo with root directory
  `ocr-service` (Dockerfile auto-detected), set `OCR_SERVICE_TOKEN`, expose port 8080 (or let
  the platform inject `PORT`). Needs ~400 MB peak RAM (1 GiB is comfortable); a scan takes ~1–4 s on a full core.
* **VPS:** run the container behind HTTPS (Caddy/nginx) or keep it on a private network.
* In Vercel, set `OCR_SERVICE_URL=https://<your-ocr-host>` and the same `OCR_SERVICE_TOKEN`.

The image downloads models only during `docker build`; at runtime it makes no outbound
connections. Requests are processed one at a time (shared engine).

## Deploy on Hostless (free: 0.5 vCPU / 1 GiB, always on)

Hostless builds the Dockerfile from this Git repo and injects `PORT`; the server already binds
`0.0.0.0:$PORT`. Create an **App** from the repo/branch with:

| Setting (Settings > General) | Value |
|---|---|
| Build System | Docker |
| Working Directory | `/ocr-service` |
| Dockerfile Path | `Dockerfile` (relative to the working directory) |
| Start Command | leave empty (the image `CMD` runs `python server.py`) |

Environment variables (Settings > Environment variables, mark the token **Write-only**):
`OCR_SERVICE_TOKEN` (shared secret, same value as the app's), `MALLOC_ARENA_MAX=2`,
`OCR_MAX_BYTES=10485760`, `OCR_RATE_PER_MIN=20`. Scaling: 1 replica, max memory 1024 MB,
max CPU 0.5 (the free pool). Health check: default TCP, or HTTP on `/healthz`.

Measured with this image under a 1 GiB / 0.5 CPU cap: peak 316 MB, 7–8 s per phone photo,
~15 s for a 12 MP photo, output identical to the uncapped run. Then set
`OCR_SERVICE_URL=https://<app>.hostless.app` (the app's generated URL) and the same
`OCR_SERVICE_TOKEN` in the Vercel project.

## Tests

With the service running (`OCR_SERVICE_URL` or `--url`), from the repo root:

```bash
npx -y tsx ocr-service/tests/parser_cases.ts                  # parser unit cases (no service needed)
npx -y tsx ocr-service/tests/eval_parser.ts ocr-service/tests/restaurant   # image → OCR → parser vs ground truth
```

`tests/restaurant/` holds 12 synthetic Indonesian restaurant receipts (4 layouts × clean /
photo / low-res) generated by `tests/make_restaurant_samples.py` (dev-only: needs pillow).
