#!/usr/bin/env python3
"""bill_ocr.py (food-split copy of /workspace/shared/ocr/bill_ocr.py; only get_engine/MODELS paths changed)
- offline receipt/bill OCR (PaddleOCR PP-OCRv5 models via RapidOCR + onnxruntime).

Usage:
  /workspace/shared/ocr/.venv/bin/python /workspace/shared/ocr/bill_ocr.py <image-or-folder>
        [--out json|text|PATH] [--no-preprocess] [--min-conf 0.5] [--lang latin|en]

Safety: all network access is disabled inside this process before RapidOCR is imported,
models are loaded only from local files listed in rapidocr_ppocrv5.yaml, and input files are
only ever decoded as images (never executed, never treated as URLs).
"""
from __future__ import annotations

# --- 1. Hard-disable networking for this process (defence in depth: RapidOCR can download
#        models / fetch URL inputs if misconfigured; we never want that at runtime). ---
import socket as _socket


def _no_network(*_a, **_k):
    raise RuntimeError("bill_ocr: network access is disabled (offline mode)")


_socket.socket.connect = _no_network          # type: ignore[assignment]
_socket.socket.connect_ex = _no_network       # type: ignore[assignment]
_socket.create_connection = _no_network       # type: ignore[assignment]
_socket.getaddrinfo = _no_network             # type: ignore[assignment]

import argparse
import calendar
import datetime as _dt
import json
import math
import os
import re
import sys
import time
from pathlib import Path

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("NO_PROXY", "*")

import cv2
import numpy as np
import onnxruntime

onnxruntime.set_default_logger_severity(3)  # hide harmless "Removing initializer" warnings

HERE = Path(__file__).resolve().parent
CONFIG = HERE / "rapidocr_ppocrv5.yaml"
# food-split copy: model dir is configurable (default ./models, filled by fetch_models.py).
MODELS = Path(os.environ.get("OCR_MODELS_DIR", str(HERE / "models"))).resolve()
IMG_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff", ".webp"}
MAX_FILE_BYTES = 40 * 1024 * 1024      # refuse files > 40 MB
MAX_PIXELS = 60_000_000                 # refuse images > 60 MP (decompression-bomb guard)

# ----------------------------------------------------------------------------- engine

_ENGINE = None


def get_engine(lang: str = "latin"):
    global _ENGINE
    if _ENGINE is None:
        from rapidocr import RapidOCR  # imported after network is disabled
        # food-split copy: always pass absolute local model paths, so the yaml never
        # resolves to RapidOCR's default (modelscope.cn) download locations.
        params = {
            "Global.model_root_dir": str(MODELS / "_unused_no_download"),
            "Det.model_path": str(MODELS / "PP-OCRv5_mobile_det_onnx/inference.onnx"),
            "Cls.model_path": str(MODELS / "PP-LCNet_x0_25_textline_ori_onnx/inference.onnx"),
            "Rec.model_path": str(MODELS / "latin_PP-OCRv5_mobile_rec_onnx/inference.onnx"),
            "Rec.rec_keys_path": str(MODELS / "latin_PP-OCRv5_mobile_rec_onnx/dict.txt"),
        }
        if lang == "en":
            params.update({
                "Rec.lang_type": "en",
                "Rec.model_path": str(MODELS / "en_PP-OCRv5_mobile_rec_onnx/inference.onnx"),
                "Rec.rec_keys_path": str(MODELS / "en_PP-OCRv5_mobile_rec_onnx/dict.txt"),
            })
        for key, val in params.items():
            if key.endswith("_path") and not Path(val).is_file():
                raise FileNotFoundError(f"missing model file {val} (run fetch_models.py)")
        _ENGINE = RapidOCR(config_path=str(CONFIG), params=params)
    return _ENGINE


# ----------------------------------------------------------------------------- image io

def load_image(path: Path) -> np.ndarray:
    if not path.is_file():
        raise ValueError(f"not a file: {path}")
    if path.suffix.lower() not in IMG_EXT:
        raise ValueError(f"unsupported extension {path.suffix!r} (allowed: {sorted(IMG_EXT)})")
    size = path.stat().st_size
    if size > MAX_FILE_BYTES:
        raise ValueError(f"file too large ({size} bytes)")
    data = np.frombuffer(path.read_bytes(), dtype=np.uint8)
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)  # applies EXIF orientation
    if img is None:
        raise ValueError("could not decode image")
    if img.shape[0] * img.shape[1] > MAX_PIXELS:
        raise ValueError(f"image too large ({img.shape[1]}x{img.shape[0]})")
    return img


# ----------------------------------------------------------------------------- preprocessing

def _order_quad(pts: np.ndarray) -> np.ndarray:
    pts = pts.reshape(4, 2).astype(np.float32)
    s, d = pts.sum(1), np.diff(pts, axis=1).ravel()
    return np.array([pts[s.argmin()], pts[d.argmin()], pts[s.argmax()], pts[d.argmax()]], np.float32)


def crop_to_document(img: np.ndarray):
    """Find the largest 4-corner contour (the paper) and perspective-warp to it."""
    h, w = img.shape[:2]
    scale = 800.0 / max(h, w)
    small = cv2.resize(img, None, fx=scale, fy=scale) if scale < 1 else img.copy()
    s = scale if scale < 1 else 1.0
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    gray = cv2.GaussianBlur(gray, (5, 5), 0)
    edges = cv2.Canny(gray, 50, 150)
    edges = cv2.dilate(edges, np.ones((5, 5), np.uint8), iterations=2)
    cnts, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    area_img = small.shape[0] * small.shape[1]
    for c in sorted(cnts, key=cv2.contourArea, reverse=True)[:5]:
        area = cv2.contourArea(c)
        if area < 0.20 * area_img or area > 0.98 * area_img:
            continue
        approx = cv2.approxPolyDP(c, 0.02 * cv2.arcLength(c, True), True)
        if len(approx) != 4:
            continue
        q = _order_quad(approx) / s
        wA, wB = np.linalg.norm(q[2] - q[3]), np.linalg.norm(q[1] - q[0])
        hA, hB = np.linalg.norm(q[1] - q[2]), np.linalg.norm(q[0] - q[3])
        W, H = int(max(wA, wB)), int(max(hA, hB))
        if W < 100 or H < 100:
            continue
        M = cv2.getPerspectiveTransform(q, np.array([[0, 0], [W - 1, 0], [W - 1, H - 1], [0, H - 1]], np.float32))
        return cv2.warpPerspective(img, M, (W, H), borderMode=cv2.BORDER_REPLICATE), True
    return img, False


def rotate(img: np.ndarray, angle_deg: float) -> np.ndarray:
    h, w = img.shape[:2]
    M = cv2.getRotationMatrix2D((w / 2, h / 2), angle_deg, 1.0)
    cos, sin = abs(M[0, 0]), abs(M[0, 1])
    nw, nh = int(h * sin + w * cos), int(h * cos + w * sin)
    M[0, 2] += nw / 2 - w / 2
    M[1, 2] += nh / 2 - h / 2
    return cv2.warpAffine(img, M, (nw, nh), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


def _detect_boxes(img: np.ndarray):
    res = get_engine()(img, use_det=True, use_cls=False, use_rec=False)
    boxes = getattr(res, "boxes", None)
    return [] if boxes is None else [np.asarray(b, np.float32) for b in boxes]


def text_angle(img: np.ndarray):
    """Median skew angle (deg) of detected text boxes, and whether text runs vertically."""
    boxes = _detect_boxes(img)
    if not boxes:
        return 0.0, False
    angles, vertical = [], 0
    for b in boxes:
        dx, dy = b[1] - b[0], b[3] - b[0]
        wlen, hlen = np.hypot(*dx), np.hypot(*dy)
        if hlen > 1.5 * wlen:
            vertical += 1
        if wlen > 2 * hlen:
            angles.append(math.degrees(math.atan2(dx[1], dx[0])))
    ang = float(np.median(angles)) if angles else 0.0
    return ang, vertical > 0.6 * len(boxes)


_ORI_SESSION = None


def upside_down_prob(img: np.ndarray, max_lines: int = 24) -> float:
    """Page-level 0/180 vote with the official PP-LCNet_x0_25_textline_ori model
    (ImageNet normalisation, 80x160 input, as in its inference.yml)."""
    global _ORI_SESSION
    if _ORI_SESSION is None:
        so = onnxruntime.SessionOptions()
        so.log_severity_level = 3
        so.intra_op_num_threads = 1  # same as the RapidOCR sessions: low peak RAM on small hosts
        so.inter_op_num_threads = 1
        so.enable_cpu_mem_arena = False
        _ORI_SESSION = onnxruntime.InferenceSession(
            str(MODELS / "PP-LCNet_x0_25_textline_ori_onnx/inference.onnx"), so, providers=["CPUExecutionProvider"])
    boxes = sorted(_detect_boxes(img), key=lambda b: -np.linalg.norm(b[1] - b[0]))[:max_lines]
    if not boxes:
        return 0.0
    batch, weights = [], []
    for b in boxes:
        w = int(max(np.linalg.norm(b[0] - b[1]), np.linalg.norm(b[2] - b[3])))
        h = int(max(np.linalg.norm(b[0] - b[3]), np.linalg.norm(b[1] - b[2])))
        if w < 8 or h < 8:
            continue
        M = cv2.getPerspectiveTransform(b, np.float32([[0, 0], [w, 0], [w, h], [0, h]]))
        c = cv2.resize(cv2.warpPerspective(img, M, (w, h)), (160, 80)).astype(np.float32) / 255.0
        c = (c - (0.485, 0.456, 0.406)) / (0.229, 0.224, 0.225)
        batch.append(c.transpose(2, 0, 1))
        weights.append(w)
    if not batch:
        return 0.0
    p = _ORI_SESSION.run(None, {_ORI_SESSION.get_inputs()[0].name: np.asarray(batch, np.float32)})[0]
    return float(np.average(p[:, 1], weights=weights))


def fix_geometry(img: np.ndarray) -> tuple[np.ndarray, list[str]]:
    """Crop to the paper, fix 90/180 degree orientation, and deskew small angles."""
    steps = []
    img, cropped = crop_to_document(img)
    if cropped:
        steps.append("crop_to_document")
    ang, vertical = text_angle(img)
    if vertical:
        img = cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)
        steps.append("rotate90")
        ang, _ = text_angle(img)
    if 0.5 < abs(ang) < 30:
        img = rotate(img, ang)
        steps.append(f"deskew({ang:.1f}deg)")
    if upside_down_prob(img) > 0.6:
        img = cv2.rotate(img, cv2.ROTATE_180)
        steps.append("rotate180")
    return img, steps


def enhance(img: np.ndarray) -> tuple[np.ndarray, list[str]]:
    steps = []
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape
    short = min(h, w)
    if short < 900:
        f = min(3.0, 900.0 / short)
        gray = cv2.resize(gray, None, fx=f, fy=f, interpolation=cv2.INTER_CUBIC)
        steps.append(f"upscale(x{f:.2f})")
    gray = cv2.fastNlMeansDenoising(gray, None, h=10, templateWindowSize=7, searchWindowSize=21)
    steps.append("denoise")
    gray = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(gray)
    steps.append("grayscale+clahe")
    return cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR), steps


# ----------------------------------------------------------------------------- OCR + lines

def run_ocr(img: np.ndarray) -> list[dict]:
    res = get_engine()(img, use_det=True, use_cls=False, use_rec=True)
    if res.boxes is None or res.txts is None:
        return []
    segs = []
    for box, txt, sc in zip(res.boxes, res.txts, res.scores):
        b = np.asarray(box, np.float32)
        segs.append({"text": str(txt), "confidence": round(float(sc), 4),
                     "box": [[round(float(x), 1), round(float(y), 1)] for x, y in b]})
    return segs


def group_rows(segs: list[dict]) -> list[dict]:
    """Merge segments that sit on the same visual row (e.g. 'Kopi Susu' ... 'Rp 18.500')."""
    if not segs:
        return []
    items = []
    for s in segs:
        b = np.asarray(s["box"])
        items.append((b[:, 1].mean(), b[:, 1].max() - b[:, 1].min(), b[:, 0].min(), s))
    med_h = float(np.median([max(i[1], 1) for i in items]))
    items.sort(key=lambda t: t[0])
    rows, cur = [], [items[0]]
    for it in items[1:]:
        if abs(it[0] - np.mean([c[0] for c in cur])) < 0.5 * med_h:
            cur.append(it)
        else:
            rows.append(cur)
            cur = [it]
    rows.append(cur)
    out = []
    for r in rows:
        r.sort(key=lambda t: t[2])
        pts = np.concatenate([np.asarray(t[3]["box"]) for t in r])
        x0, y0 = pts.min(0)
        x1, y1 = pts.max(0)
        txt = " ".join(t[3]["text"] for t in r)
        n = sum(max(len(t[3]["text"]), 1) for t in r)
        conf = sum(t[3]["confidence"] * max(len(t[3]["text"]), 1) for t in r) / n
        out.append({"text": txt, "confidence": round(conf, 4),
                    "min_confidence": round(min(t[3]["confidence"] for t in r), 4),
                    "box": [[round(float(x0), 1), round(float(y0), 1)], [round(float(x1), 1), round(float(y0), 1)],
                            [round(float(x1), 1), round(float(y1), 1)], [round(float(x0), 1), round(float(y1), 1)]],
                    "segments": [t[3] for t in r]})
    return out


def quality(segs: list[dict]) -> tuple[float, int]:
    if not segs:
        return 0.0, 0
    n = sum(max(len(s["text"]), 1) for s in segs)
    return sum(s["confidence"] * max(len(s["text"]), 1) for s in segs) / n, n


# ----------------------------------------------------------------------------- field extraction

MONTHS = {
    # Indonesian
    "januari": 1, "jan": 1, "februari": 2, "feb": 2, "pebruari": 2, "maret": 3, "mar": 3,
    "april": 4, "apr": 4, "mei": 5, "juni": 6, "jun": 6, "juli": 7, "jul": 7,
    "agustus": 8, "agu": 8, "agt": 8, "ags": 8, "september": 9, "sep": 9, "sept": 9,
    "oktober": 10, "okt": 10, "november": 11, "nov": 11, "nop": 11, "nopember": 11,
    "desember": 12, "des": 12,
    # English
    "january": 1, "february": 2, "march": 3, "may": 5, "june": 6, "july": 7, "august": 8,
    "aug": 8, "october": 10, "oct": 10, "december": 12, "dec": 12,
}
_MON_RE = "|".join(sorted(MONTHS, key=len, reverse=True))
DATE_PATTERNS = [
    ("dmy", re.compile(r"(?<!\d)(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4}|\d{2})(?!\d)")),
    ("ymd", re.compile(r"(?<!\d)(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})(?!\d)")),
    ("d_mon_y", re.compile(rf"(?<!\d)(\d{{1,2}})[\s\-/.]*({_MON_RE})\.?[\s\-/.,]*(\d{{4}}|\d{{2}})(?!\d)", re.I)),
    ("mon_d_y", re.compile(rf"\b({_MON_RE})\.?\s*(\d{{1,2}})\s*,?\s*(\d{{4}})(?!\d)", re.I)),
]


def _mk_date(y: int, m: int, d: int):
    if y < 100:  # 2-digit year: pivot at (this year + 1)
        y += 2000 if y <= (_dt.date.today().year % 100) + 1 else 1900
    if not (1990 <= y <= 2100 and 1 <= m <= 12 and 1 <= d <= calendar.monthrange(y, m)[1]):
        return None
    return _dt.date(y, m, d).isoformat()


def find_date(rows):
    for r in rows:
        t = r["text"]
        for kind, rx in DATE_PATTERNS:
            for m in rx.finditer(t):
                g = m.groups()
                try:
                    note = None
                    if kind == "dmy":  # Indonesian order dd/mm/yyyy first; mm/dd/yyyy only if that is invalid
                        iso = _mk_date(int(g[2]), int(g[1]), int(g[0]))
                        if iso is None:
                            iso = _mk_date(int(g[2]), int(g[0]), int(g[1]))
                            note = "parsed as mm/dd (US order) because dd/mm was invalid"
                        elif int(g[0]) <= 12 and int(g[1]) <= 12 and g[0] != g[1]:
                            note = "day/month order ambiguous; assumed dd/mm"
                    elif kind == "ymd":
                        iso = _mk_date(int(g[0]), int(g[1]), int(g[2]))
                    elif kind == "d_mon_y":
                        iso = _mk_date(int(g[2]), MONTHS[g[1].lower()], int(g[0]))
                    else:
                        iso = _mk_date(int(g[2]), MONTHS[g[0].lower()], int(g[1]))
                except (KeyError, ValueError):
                    iso = None
                if iso:
                    out = {"value": iso, "raw": m.group(0), "line": t, "confidence": r["confidence"]}
                    if kind == "dmy" and note:
                        out["note"] = note
                    return out
    return None


AMOUNT_RE = re.compile(r"(?:Rp\.?|IDR|RM|\$)?\s*(\d{1,3}(?:[.,\s]\d{3})+|\d+)(?:[,.](\d{2}))?(?!\d)", re.I)


def parse_amount(s: str):
    """Parse an Indonesian-style amount. '.' = thousands, ',' + 2 digits = decimals.
    Returns (value, raw, has_rp) for the right-most amount in the string, or None."""
    best = None
    for m in AMOUNT_RE.finditer(s):
        whole, dec = m.group(1), m.group(2)
        digits = re.sub(r"[.,\s]", "", whole)
        if not digits:
            continue
        val = float(int(digits))
        if dec:
            val += int(dec) / 100.0
        has_rp = bool(re.match(r"\s*(Rp|IDR|RM|\$)", m.group(0), re.I))
        best = (val, m.group(0).strip(), has_rp)
    return best


TOTAL_KEYS = [  # (regex, priority) higher = more trusted
    (re.compile(r"\bGRAND\s*TOTAL\b", re.I), 5),
    (re.compile(r"\bTOTAL\s*(BAYAR|BELANJA|TAGIHAN|PEMBAYARAN|HARGA|AKHIR)\b", re.I), 4),
    (re.compile(r"\bJUMLAH\s*(BAYAR|TAGIHAN)?\b", re.I), 3),
    (re.compile(r"\bTOTAL\b", re.I), 3),
    (re.compile(r"\b(TAGIHAN|AMOUNT\s*DUE)\b", re.I), 2),
]
TOTAL_EXCLUDE = re.compile(r"SUB\s*-?\s*TOTAL|TOTAL\s*(ITEM|QTY|DISKON|DISC|HEMAT|PPN|PAJAK)|JUMLAH\s*(ITEM|BARANG|QTY)"
                           r"|KEMBALI|TUNAI|CASH|DEBIT|PPN|PAJAK|DISKON|HEMAT", re.I)


def find_total(rows):
    cands = []
    for i, r in enumerate(rows):
        t = r["text"]
        prio = max((p for rx, p in TOTAL_KEYS if rx.search(t)), default=0)
        if not prio or TOTAL_EXCLUDE.search(t):
            continue
        key_end = max(m.end() for rx, _ in TOTAL_KEYS for m in rx.finditer(t))
        amt = parse_amount(t[key_end:])
        src = r
        if amt is None and i + 1 < len(rows):      # amount printed on the next row
            amt = parse_amount(rows[i + 1]["text"])
            src = rows[i + 1]
        if amt and amt[0] > 0:
            cands.append((prio, i, amt, r, src))
    if cands:
        prio, _, amt, r, src = max(cands, key=lambda c: (c[0], c[1]))
        return {"value": amt[0], "raw": amt[1], "line": r["text"], "keyword_match": True,
                "confidence": min(r["confidence"], src["confidence"])}
    # Fallback: largest Rp amount anywhere (always flagged uncertain).
    best = None
    for r in rows:
        a = parse_amount(r["text"])
        if a and a[2] and (best is None or a[0] > best[0][0]):
            best = (a, r)
    if best:
        return {"value": best[0][0], "raw": best[0][1], "line": best[1]["text"], "keyword_match": False,
                "confidence": best[1]["confidence"]}
    return None


def find_merchant(rows):
    for r in rows[:4]:
        t = r["text"].strip()
        letters = sum(ch.isalpha() for ch in t)
        if letters >= 3 and letters >= 0.5 * len(t.replace(" ", "")):
            # common OCR slip in shop names: digit 0 inside an all-letter word -> O
            t = " ".join(re.sub(r"0", "O", w) if re.fullmatch(r"[A-Za-z]*0[A-Za-z0]*", w) and
                         sum(c.isalpha() for c in w) >= 2 else w for w in t.split())
            return {"value": t, "line": t, "confidence": r["confidence"], "is_top_line": r is rows[0]}
    return None


def extract_fields(rows, min_conf):
    out = {}
    for name, fn in (("merchant", find_merchant), ("date", find_date), ("total", find_total)):
        f = fn(rows)
        if f is None:
            out[name] = {"value": None, "uncertain": True, "reason": "not found"}
            continue
        reasons = []
        if f["confidence"] < min_conf:
            reasons.append(f"low OCR confidence ({f['confidence']:.2f} < {min_conf})")
        if name == "total" and not f.get("keyword_match"):
            reasons.append("no TOTAL/JUMLAH keyword; used largest Rp amount")
        if f.get("note"):
            reasons.append(f["note"])
        if name == "merchant" and not f.get("is_top_line"):
            reasons.append("top line skipped (not text-like)")
        f["uncertain"] = bool(reasons)
        if reasons:
            f["reason"] = "; ".join(reasons)
        out[name] = f
    if isinstance(out["total"].get("value"), float) and out["total"]["value"].is_integer():
        out["total"]["value"] = int(out["total"]["value"])
    return out


# ----------------------------------------------------------------------------- per-image pipeline

def process(path: Path, do_pre: bool, min_conf: float) -> dict:
    t0 = time.perf_counter()
    img = load_image(path)
    variants = {"original": (img, [])}
    geometry_changed = False
    if do_pre:
        geo, gsteps = fix_geometry(img)
        geometry_changed = bool(gsteps)
        if geometry_changed:
            variants["geometry_only"] = (geo, gsteps)
        enh, esteps = enhance(geo)
        variants["preprocessed"] = (enh, gsteps + esteps)
    scored = {}
    for name, (im, steps) in variants.items():
        segs = run_ocr(im)
        q, n = quality(segs)
        scored[name] = (q, n, segs, steps, im.shape)
    # Keep the variant with the best mean confidence. If the page had to be cropped/rotated/
    # deskewed, the uncorrected original only competes for information (its rows are unreliable).
    pool = [k for k in scored if not (geometry_changed and k == "original")]
    choice = max(pool, key=lambda k: scored[k][0])
    most_text = max(scored[k][1] for k in pool)
    if scored[choice][1] < 0.6 * most_text:  # don't pick a variant that lost most of the text
        choice = max(pool, key=lambda k: scored[k][1])
    q, n, segs, steps, shape = scored[choice]
    rows = group_rows(segs)
    for r in rows:
        r["low_confidence"] = r["min_confidence"] < min_conf
    return {
        "file": str(path),
        "engine": "RapidOCR 3.10.0 + onnxruntime CPU, PaddleOCR PP-OCRv5 mobile det + latin rec",
        "variant_used": choice,
        "preprocess_steps": steps,
        "variant_scores": {k: {"mean_confidence": round(v[0], 4), "chars": v[1]} for k, v in scored.items()},
        "image_size_used": [int(shape[1]), int(shape[0])],
        "mean_confidence": round(q, 4),
        "lines": rows,
        "full_text": "\n".join(r["text"] for r in rows),
        "low_confidence": [{"text": s["text"], "confidence": s["confidence"]}
                           for r in rows for s in r["segments"] if s["confidence"] < min_conf],
        "fields": extract_fields(rows, min_conf),
        "seconds": round(time.perf_counter() - t0, 3),
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description="Offline bill/receipt OCR (PP-OCRv5 via RapidOCR).")
    ap.add_argument("input", help="image file or folder of images")
    ap.add_argument("--out", default="json",
                    help="'json' (stdout, default), 'text' (stdout summary), or a path: FILE.json for one "
                         "image / a directory for a folder (one <name>.json per image)")
    ap.add_argument("--no-preprocess", action="store_true", help="only OCR the original image")
    ap.add_argument("--min-conf", type=float, default=0.5, help="confidence below this is flagged (default 0.5)")
    ap.add_argument("--lang", choices=["latin", "en"], default="latin",
                    help="recognizer: latin (Indonesian+English, default) or en")
    a = ap.parse_args(argv)

    src = Path(a.input)
    if src.is_dir():
        files = sorted(p for p in src.iterdir() if p.is_file() and p.suffix.lower() in IMG_EXT)
    else:
        files = [src]
    if not files:
        print(f"no images found in {src}", file=sys.stderr)
        return 2
    get_engine(a.lang)
    results = []
    for f in files:
        try:
            results.append(process(f, not a.no_preprocess, a.min_conf))
        except Exception as e:  # report and continue with next file
            results.append({"file": str(f), "error": f"{type(e).__name__}: {e}"})

    if a.out == "text":
        for r in results:
            print(f"== {r['file']}")
            if "error" in r:
                print("  ERROR:", r["error"])
                continue
            for k, v in r["fields"].items():
                print(f"  {k:9s}: {v.get('value')!r}{'  [UNCERTAIN: ' + v.get('reason', '') + ']' if v.get('uncertain') else ''}")
            print(f"  conf={r['mean_confidence']} variant={r['variant_used']} time={r['seconds']}s")
            print("  " + r["full_text"].replace("\n", "\n  "))
    elif a.out == "json":
        print(json.dumps(results[0] if len(results) == 1 and not src.is_dir() else results,
                         ensure_ascii=False, indent=2))
    else:
        out = Path(a.out)
        if src.is_dir():
            out.mkdir(parents=True, exist_ok=True)
            for r in results:
                (out / (Path(r["file"]).stem + ".json")).write_text(json.dumps(r, ensure_ascii=False, indent=2))
        else:
            out.write_text(json.dumps(results[0], ensure_ascii=False, indent=2))
        print(f"wrote {out}", file=sys.stderr)
    return 1 if any("error" in r for r in results) else 0


if __name__ == "__main__":
    sys.exit(main())
