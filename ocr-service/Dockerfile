# food-split OCR service — RapidOCR + PP-OCRv5 (ONNX, CPU), fully offline at runtime.
# Build:  docker build -t food-split-ocr ocr-service
# Run:    docker run --rm -p 8080:8080 -e OCR_SERVICE_TOKEN=change-me food-split-ocr
# Runs as uid 1000; listens on $PORT (default 8080) at 0.0.0.0 — what Hostless, Render, Cloud Run expect.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgomp1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.lock .
# Every package is pinned with sha256 hashes; pip refuses anything that does not match.
RUN pip install --require-hashes --only-binary=:all: -r requirements.lock

COPY . .
# Network is used only here, at build time: pinned PaddlePaddle Hugging Face commits, sha256-verified.
RUN python fetch_models.py && python fetch_models.py --check \
 && useradd --uid 1000 --create-home ocr && chown -R ocr /app
USER ocr

# bill_ocr disables outbound sockets on import; the process only listens.
# MALLOC_ARENA_MAX=2 caps glibc malloc arenas (measured peak 379 MB vs 434 MB; output unchanged).
# PORT is a default only: hosts such as Hostless/Render inject their own $PORT.
ENV OCR_HOST=0.0.0.0 PORT=8080 OCR_LANG=latin HF_HUB_OFFLINE=1 MALLOC_ARENA_MAX=2
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD python -c "import urllib.request,os; urllib.request.urlopen('http://127.0.0.1:%s/healthz' % os.environ.get('PORT','8080'), timeout=4)" || exit 1
CMD ["python", "server.py"]
