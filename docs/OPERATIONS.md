# FoodSplit — setup & operations guide

Split restaurant bills across friends. Next.js 14 + Turso.

Live: https://food-split-nine.vercel.app

## Setup

1. Copy `.env.local.example` to `.env.local` and fill in Turso credentials.
2. Install and run:

```bash
npm install
npm run dev
```

### Optional: scan a receipt or menu photo (self-hosted OCR)

Receipt scanning uses the app's own OCR service in [`ocr-service/`](../ocr-service/README.md)
(RapidOCR + PaddleOCR PP-OCRv5 ONNX models, CPU only, **no external AI/vision API**).
The Next.js route `POST /api/sessions/[id]/scan` sends the photo to that service, then
`lib/receiptParser.ts` turns the OCR rows into line items (name, qty, unit price, line
total) plus subtotal, tax (PPN / PB1 / tax), service charge and grand total. It understands
Indonesian formats (`25.000`, `25,000`, `Rp 25.000,00`, `2 x 15.000`, `2x Item`, `Item x2`,
`2 @25.000`, qty/item/price/total columns) and simple US formats (`$3.49`).

| Variable | Required | Default | |
|---|---|---|---|
| `OCR_SERVICE_URL` | yes | — | Base URL of the OCR service, e.g. `http://127.0.0.1:8080` |
| `OCR_SERVICE_TOKEN` | no | — | Shared secret; must equal the service's `OCR_SERVICE_TOKEN`. Set it whenever the service is reachable from the internet. |
| `OCR_TIMEOUT_MS` | no | `60000` | Per-scan timeout |

**The OCR service cannot run on Vercel** (it is a long-running Python process with
~20 MB of ONNX models). Run it on the local PC for development, or deploy the Docker image
to Hostless (free, no card; see `ocr-service/README.md` → *Deploy on Hostless*), Google Cloud
Run (`ocr-service/deploy-cloudrun.sh`), Railway, Render, Fly.io or any VPS, then point `OCR_SERVICE_URL` (+ `OCR_SERVICE_TOKEN`)
at it in the Vercel project env. Quick start on Windows:

```powershell
cd ocr-service
uv venv --python 3.12 .venv
uv pip install --python .venv --require-hashes -r requirements.lock
.venv\Scripts\python fetch_models.py      # pinned PaddlePaddle Hugging Face models, sha256-verified
.venv\Scripts\python server.py            # http://127.0.0.1:8080  (Ctrl+C to stop)
```

On the session page, use **Scan receipt / menu** (JPEG, PNG or WebP; HEIC only where
the browser can decode it — otherwise export as JPEG). Before upload the browser shrinks the
photo (`lib/clientImage.ts`: EXIF orientation applied, long edge ≤ 3000 px, JPEG quality 0.88
stepping down until < 4 MB) because Vercel Functions reject request bodies over 4.5 MB (HTTP 413).
Photos that are already JPEG/PNG/WebP, < 4 MB and ≤ 3000 px are sent unchanged. You always get an editable review step before any orders are
saved. Rows the OCR was unsure about (low recognition confidence, or qty × price ≠ printed
line total) are highlighted in amber, and uncertain subtotal/tax/service/total values are
marked ⚠ — check those against the paper receipt.

### Receipt check (reconcile)

When a receipt is scanned, its extracted figures (line items with qty, unit
price and line total; subtotal; tax; service charge; grand total) are stored in
the `session_receipts` table, tied to the session. Cancelling the review
discards that receipt; confirming keeps it.

The app then compares those figures with the session and shows warnings — in
the scan review step and in a **Receipt check** card on the Orders and Summary
tabs:

- each item's quantity, price per item and line total vs the matching receipt line
  (matched by name, case/punctuation-insensitive, summed across participants)
- receipt lines with no matching order, and orders not on the receipt
- app subtotal vs receipt subtotal (or the sum of receipt lines if none printed)
- tax and service charge amounts from the session rates vs the receipt amounts
  (the receipt's implied % is shown)
- app grand total vs receipt total

Multiple receipts in one session are combined. **Tolerance:** money differences
up to `max(0.50, 0.5% of the receipt value)` are treated as rounding;
quantities must match exactly (see `lib/reconcile.ts`).

Warnings are informational only — they never block saving orders, changing
rates, closing the session or anything else. The host or the person who scanned
a receipt can dismiss/restore or remove it.

### Optional: attach photos to a session

Images are stored in object storage (not Turso). Configure **one** backend:

**Vercel Blob** (private store, `@vercel/blob` ≥ 2.3)

```
BLOB_READ_WRITE_TOKEN=vercel_blob_rw_...
```

In the Vercel dashboard open the project → **Storage** → **Create** → **Blob**, and connect the store to the project (all environments). Vercel then adds `BLOB_READ_WRITE_TOKEN` to the project's env vars automatically; redeploy afterwards. For local dev, copy the token into `.env.local` (or run `vercel env pull`).

The Blob store must be **private** (the app uploads with `access: 'private'`). Photos are never served from their blob URL: the browser loads them from `GET /api/sessions/<id>/attachments/<attachmentId>/file?requesterId=<participant id>`, which checks that the requester is the host or a participant of that session and then streams the file with `get()` from `@vercel/blob` (`Cache-Control: private`). On Vercel the SDK can also authenticate with OIDC (`VERCEL_OIDC_TOKEN` + `BLOB_STORE_ID`) instead of `BLOB_READ_WRITE_TOKEN`. S3-backed photos go through the same route (`GetObject`), so the bucket does not need to be public.

**S3-compatible** (Cloudflare R2, AWS S3, MinIO, …)

```
S3_BUCKET=...
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
S3_ENDPOINT=https://...   # omit for AWS
S3_REGION=auto
S3_PUBLIC_URL_BASE=https://...   # public URL prefix for objects
```

Also run `npm install` so `@vercel/blob` and `@aws-sdk/client-s3` are available.

Limits: JPEG/PNG/WebP/GIF/HEIC, max 10 MB server-side (photos are shrunk in the browser to < 4 MB before upload, see above; small GIFs are sent as-is), up to 20 photos per session. Host or uploader can delete; uploads are blocked when the session is closed.

#### Automatic photo clean-up

Stored photos are cleaned up automatically (`lib/attachmentCleanup.ts`):

1. **Age:** a photo is deleted once its session is older than **2 calendar months**. Age is measured from the *later* of the session's `created_at` and its `event_time` (so a session planned ahead keeps its photos until 2 months after the event). If the session row no longer exists, the photo's own upload time is used.
2. **Total cap (app-wide, all sessions):** when **190 or more** photos are stored, the oldest photos (by upload time) are deleted until **180** remain, so the total stays under 200. If, after clean-up, 199 or more remain, new uploads are refused with HTTP 503.

Clean-up runs **before every upload** and **once a day** via Vercel Cron (`vercel.json`: `0 20 * * *` UTC = 03:00 WIB) calling `GET /api/cron/cleanup-attachments`. That route only accepts `Authorization: Bearer $CRON_SECRET` (Vercel Cron sends this automatically when `CRON_SECRET` is set in the project env) and returns 401 otherwise, including when `CRON_SECRET` is not set.

The file is deleted from storage first (`del()` from `@vercel/blob`, or `DeleteObject` for S3); the DB row is removed only after that succeeds, so a failed delete is retried on the next run. Each run logs `scanned/expired/overflow/deleted/failed/remaining` counts.

```
CRON_SECRET=some-long-random-string   # e.g. openssl rand -hex 32
```

Manual run: `curl -H "Authorization: Bearer $CRON_SECRET" https://<your-app>/api/cron/cleanup-attachments`.
Selection-logic test: `npm run test:cleanup`.
