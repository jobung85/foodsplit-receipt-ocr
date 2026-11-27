#!/usr/bin/env python3
"""Minimal HTTP API around bill_ocr (stdlib only, no extra dependencies).

    POST /ocr     body = raw image bytes (Content-Type: image/jpeg|image/png|image/webp)
                  optional query: ?preprocess=0  ?min_conf=0.5
                  -> bill_ocr JSON (lines, full_text, low_confidence, fields, ...)
    GET  /healthz -> {"ok": true, ...}

Env: OCR_HOST (default 127.0.0.1), OCR_PORT / PORT (default 8080), OCR_SERVICE_TOKEN
(optional bearer token, strongly recommended when exposed beyond localhost),
OCR_MAX_BYTES (default 10 MB), OCR_RATE_PER_MIN (default 20 /ocr requests per client per
minute, 0 = off), OCR_LANG (latin|en), OCR_MODELS_DIR.

The token is accepted as `Authorization: Bearer <token>` or as `X-OCR-Key: <token>`. Use the
X-OCR-Key form behind a gateway that needs Authorization for itself (e.g. a private
Hugging Face Space, where Authorization carries the HF token).

Importing bill_ocr disables outbound networking (connect/DNS) for this whole process;
the server only binds and accepts, so serving still works while the OCR stays offline.
"""
from __future__ import annotations

import hmac
import json
import os
import sys
import tempfile
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bill_ocr  # noqa: E402  (disables networking on import)

HOST = os.environ.get("OCR_HOST", "127.0.0.1")
PORT = int(os.environ.get("OCR_PORT") or os.environ.get("PORT") or 8080)
TOKEN = os.environ.get("OCR_SERVICE_TOKEN", "")
MAX_BYTES = int(os.environ.get("OCR_MAX_BYTES", str(10 * 1024 * 1024)))
LANG = os.environ.get("OCR_LANG", "latin")
RATE_PER_MIN = int(os.environ.get("OCR_RATE_PER_MIN", "20"))
TYPES = {"image/jpeg": ".jpg", "image/jpg": ".jpg", "image/png": ".png", "image/webp": ".webp"}
_LOCK = threading.Lock()  # one OCR at a time: the engine is shared and CPU-bound
_RATE_LOCK = threading.Lock()
_HITS: dict[str, deque] = {}


def _rate_ok(client: str) -> bool:
    """Sliding 60 s window per client; cheap in-memory limiter (single process)."""
    if RATE_PER_MIN <= 0:
        return True
    now = time.monotonic()
    with _RATE_LOCK:
        if len(_HITS) > 5000:  # bound memory: drop idle clients
            for k in [k for k, v in _HITS.items() if not v or now - v[-1] > 60]:
                _HITS.pop(k, None)
        q = _HITS.setdefault(client, deque())
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= RATE_PER_MIN:
            return False
        q.append(now)
        return True


class Handler(BaseHTTPRequestHandler):
    server_version = "food-split-ocr/1"

    def _send(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        if not TOKEN:
            return True
        key = self.headers.get("X-OCR-Key", "")
        if key and hmac.compare_digest(key.encode(), TOKEN.encode()):
            return True
        got = self.headers.get("Authorization", "")
        return hmac.compare_digest(got.encode(), f"Bearer {TOKEN}".encode())

    def _client(self) -> str:
        fwd = self.headers.get("X-Forwarded-For", "")
        return fwd.split(",")[0].strip() or self.client_address[0]

    def log_message(self, fmt, *args):  # concise access log, never logs bodies
        sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

    def do_GET(self):
        if urlparse(self.path).path == "/healthz":
            return self._send(200, {"ok": True, "engine": "RapidOCR 3.10.0 + PP-OCRv5 (offline)", "lang": LANG})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        url = urlparse(self.path)
        if url.path != "/ocr":
            return self._send(404, {"error": "not found"})
        if not self._authorized():
            return self._send(401, {"error": "unauthorized"})
        if not _rate_ok(self._client()):
            return self._send(429, {"error": f"rate limit: max {RATE_PER_MIN} scans per minute"})
        ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if ctype not in TYPES:
            return self._send(415, {"error": "send raw image bytes as image/jpeg, image/png or image/webp"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return self._send(400, {"error": "empty body"})
        if length > MAX_BYTES:
            return self._send(413, {"error": f"image larger than {MAX_BYTES} bytes"})
        data = self.rfile.read(length)
        q = parse_qs(url.query)
        pre = q.get("preprocess", ["1"])[0] not in ("0", "false", "no")
        try:
            min_conf = min(1.0, max(0.0, float(q.get("min_conf", ["0.5"])[0])))
        except ValueError:
            min_conf = 0.5
        fd, tmp = tempfile.mkstemp(suffix=TYPES[ctype])
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(data)
            with _LOCK:
                res = bill_ocr.process(Path(tmp), pre, min_conf)
            res.pop("file", None)  # temp path is meaningless to callers
            return self._send(200, res)
        except ValueError as e:  # bad/undecodable image, size limits
            return self._send(422, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            return self._send(500, {"error": f"{type(e).__name__}: {e}"})
        finally:
            try:
                os.remove(tmp)
            except OSError:
                pass


def main() -> int:
    t0 = time.perf_counter()
    bill_ocr.get_engine(LANG)  # load models up front; fails fast if fetch_models.py wasn't run
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"food-split OCR listening on http://{HOST}:{PORT} (models loaded in {time.perf_counter() - t0:.1f}s,"
          f" auth={'on' if TOKEN else 'off'})", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
