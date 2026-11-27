#!/usr/bin/env python3
"""Download the pinned PP-OCRv5 ONNX models and verify them against models/SHA256SUMS.

Source: the official PaddlePaddle organisation on Hugging Face, at the exact commits in
models/SOURCES.txt. RapidOCR's default mirror (modelscope.cn) is never used.

    python fetch_models.py            # download missing files, verify everything
    python fetch_models.py --check    # verify only, no network

Stdlib only, so it can run before or without the OCR dependencies. Exit code 0 = all OK.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import sys
import tempfile
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODELS = Path(os.environ.get("OCR_MODELS_DIR", str(HERE / "models"))).resolve()
PINS = HERE / "models" / "SOURCES.txt"
SUMS = HERE / "models" / "SHA256SUMS"
BASE = "https://huggingface.co/PaddlePaddle/{repo}/resolve/{commit}/{name}"
# dict.txt files are committed (extracted from each model's official inference.yml);
# everything else listed in SHA256SUMS is downloaded.
COMMITTED = {"dict.txt"}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_pins() -> dict[str, str]:
    pins = {}
    for line in PINS.read_text().splitlines():
        parts = line.split()
        if len(parts) == 2 and len(parts[1]) == 40:
            pins[parts[0]] = parts[1]
    return pins


def load_sums() -> list[tuple[str, str]]:
    out = []
    for line in SUMS.read_text().splitlines():
        if line.strip():
            digest, rel = line.split(None, 1)
            out.append((digest.lower(), rel.strip().lstrip("*")))
    return out


def download(url: str, dest: Path, expected: str) -> None:
    if not url.startswith("https://huggingface.co/PaddlePaddle/"):
        raise ValueError(f"refusing non-pinned source: {url}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=dest.parent, suffix=".part")
    h = hashlib.sha256()
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "food-split-ocr-fetch/1"})
        with urllib.request.urlopen(req, timeout=120) as resp, os.fdopen(fd, "wb") as f:
            for chunk in iter(lambda: resp.read(1 << 20), b""):
                h.update(chunk)
                f.write(chunk)
        if h.hexdigest() != expected:
            raise ValueError(f"SHA256 mismatch for {url}: got {h.hexdigest()}, want {expected}")
        os.replace(tmp, dest)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--check", action="store_true", help="verify only, never download")
    a = ap.parse_args(argv)
    pins, failures = load_pins(), 0
    for digest, rel in load_sums():
        repo, name = rel.split("/", 1)
        if MODELS != (HERE / "models").resolve() and name in COMMITTED:
            src = HERE / "models" / rel  # copy committed dicts into a custom model dir
            dest = MODELS / rel
            if not dest.exists():
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(src.read_bytes())
        path = MODELS / rel
        if path.is_file() and sha256(path) == digest:
            print(f"ok       {rel}")
            continue
        if a.check or name in COMMITTED:
            print(f"BAD      {rel} ({'missing' if not path.exists() else 'hash mismatch'})")
            failures += 1
            continue
        if repo not in pins:
            print(f"BAD      {rel} (no pinned commit in SOURCES.txt)")
            failures += 1
            continue
        url = BASE.format(repo=repo, commit=pins[repo], name=name)
        print(f"fetch    {rel}  <- {url}")
        try:
            download(url, path, digest)
            print(f"ok       {rel}")
        except Exception as e:  # noqa: BLE001
            print(f"FAILED   {rel}: {e}")
            failures += 1
    print("all models verified" if not failures else f"{failures} file(s) failed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
