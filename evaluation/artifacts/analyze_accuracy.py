#!/usr/bin/env python3
"""Hitung akurasi uji Rezekify dari accuracy-log.jsonl (output run_accuracy.py).

Prinsip: angka dihitung dari log mentah, bukan diketik manual. Respons API
belum diketahui bentuk persisnya, jadi ekstraksi nominal bersifat konservatif:
- nominal diambil dari field JSON bernama amount*/total* (rekursif);
- bila ada beberapa kandidat berbeda, sampel ditandai AMBIGU untuk ditinjau
  manual, bukan ditebak;
- commit hanya dianggap terbukti bila ada penanda eksplisit (transaction_id,
  recorded_transaction, dsb.); selain itu statusnya TIDAK_TERBUKTI, bukan gagal.

Penggunaan:
    python3 analyze_accuracy.py [accuracy-log.jsonl] [--ground-truth dataset-v2/ground-truth.csv]

Output: ringkasan markdown ke stdout + accuracy-per-sample.csv di folder log.
"""
import argparse
import csv
import json
import re
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path

AMOUNT_KEYS = re.compile(r"^(amount|total|nominal|value)(_idr|_rp)?$", re.I)
COMMIT_KEYS = {"transaction_id", "recorded_transaction", "created_transaction", "transaction"}
CLARIFY_HINTS = ("akun apa", "sumber dana", "dibayar pakai", "dari akun", "which account")
ERROR_HINTS = ("error", "gagal", "rate limit", "timeout", "timed out")


def find_amounts(obj, out):
    if isinstance(obj, dict):
        for k, v in obj.items():
            if AMOUNT_KEYS.match(str(k)) and isinstance(v, (int, float)) and v > 0:
                out.append(int(round(v)))
            else:
                find_amounts(v, out)
    elif isinstance(obj, list):
        for v in obj:
            find_amounts(v, out)
    return out


def has_commit(obj):
    if isinstance(obj, dict):
        for k, v in obj.items():
            if str(k).lower() in COMMIT_KEYS and v not in (None, "", {}, []):
                return True
            if has_commit(v):
                return True
    elif isinstance(obj, list):
        return any(has_commit(v) for v in obj)
    return False


def classify(entry):
    """Return dict: extracted_amount, amount_status, commit_status, failure."""
    raw = entry.get("response_raw") or ""
    status = entry.get("http_status")
    expected = entry.get("expected_amount_idr")
    if status is None:
        return dict(extracted=None, amount_status="TIDAK_ADA", commit="TIDAK_TERBUKTI",
                    failure="error_jaringan/timeout")
    if status != 200:
        return dict(extracted=None, amount_status="TIDAK_ADA", commit="TIDAK_TERBUKTI",
                    failure=f"http_{status}")
    try:
        parsed = json.loads(raw)
    except (ValueError, TypeError):
        parsed = None
    amounts = sorted(set(find_amounts(parsed, []))) if parsed is not None else []
    commit = "TERBUKTI" if (parsed is not None and has_commit(parsed)) else "TIDAK_TERBUKTI"
    low = raw.lower()
    if len(amounts) == 1:
        amt = amounts[0]
        ok = amt == expected
        return dict(extracted=amt, amount_status="BENAR" if ok else "SALAH",
                    commit=commit, failure="" if ok else "nominal_salah")
    if len(amounts) > 1:
        if expected in amounts and len(amounts) == 2:
            # dua kandidat, salah satunya kunci jawaban: tetap ambigu, jangan ditebak
            pass
        return dict(extracted=None, amount_status="AMBIGU", commit=commit,
                    failure=f"nominal_ambigu:{amounts}")
    # tidak ada nominal terstruktur
    if any(h in low for h in CLARIFY_HINTS):
        failure = "klarifikasi_akun"
    elif any(h in low for h in ERROR_HINTS):
        failure = "error_di_respons"
    else:
        failure = "nominal_tidak_terstruktur"
    return dict(extracted=None, amount_status="TIDAK_ADA", commit=commit, failure=failure)


def pct(n, d):
    return f"{n}/{d} ({100*n/d:.1f}%)" if d else "-"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("log", nargs="?", default="accuracy-log.jsonl")
    ap.add_argument("--ground-truth", default="")
    args = ap.parse_args()
    log_path = Path(args.log)
    if not log_path.exists():
        sys.exit(f"Log tidak ditemukan: {log_path}")
    entries = [json.loads(line) for line in log_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    if not entries:
        sys.exit("Log kosong.")

    gt = {}
    gt_path = Path(args.ground_truth) if args.ground_truth else log_path.parent / "dataset-v2" / "ground-truth.csv"
    if gt_path.exists():
        gt = {r["sample_id"]: r for r in csv.DictReader(open(gt_path, encoding="utf-8"))}

    rows = []
    for e in entries:
        c = classify(e)
        g = gt.get(e["sample_id"], {})
        rows.append({
            "sample_id": e["sample_id"], "modality": e.get("modality", ""),
            "http_status": e.get("http_status"), "duration_ms": e.get("duration_ms"),
            "expected_amount_idr": e.get("expected_amount_idr"),
            "expected_type": e.get("expected_type", ""),
            "expected_category": g.get("expected_category", ""),
            "extracted_amount_idr": c["extracted"] if c["extracted"] is not None else "",
            "amount_status": c["amount_status"], "commit_status": c["commit"],
            "failure": c["failure"],
        })

    out_csv = log_path.parent / "accuracy-per-sample.csv"
    with open(out_csv, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)

    by_mod = defaultdict(list)
    for r in rows:
        by_mod[r["modality"]].append(r)
    print(f"# Ringkasan uji akurasi — {len(rows)} sampel dari {log_path.name}\n")
    print("| Modalitas | n | Nominal benar | Commit terbukti | Median latensi | p95 latensi |")
    print("|---|---:|---:|---:|---:|---:|")
    for mod in sorted(by_mod):
        rs = by_mod[mod]
        benar = sum(r["amount_status"] == "BENAR" for r in rs)
        commit = sum(r["commit_status"] == "TERBUKTI" for r in rs)
        lat = sorted(r["duration_ms"] for r in rs if isinstance(r["duration_ms"], (int, float)))
        med = f"{statistics.median(lat):,.0f} ms" if lat else "-"
        p95 = f"{lat[min(len(lat)-1, int(0.95*len(lat)))]:,.0f} ms" if lat else "-"
        print(f"| {mod} | {len(rs)} | {pct(benar, len(rs))} | {pct(commit, len(rs))} | {med} | {p95} |")
    benar = sum(r["amount_status"] == "BENAR" for r in rows)
    print(f"\nTotal nominal benar: **{pct(benar, len(rows))}**")
    fails = Counter(r["failure"] for r in rows if r["failure"])
    if fails:
        print("\nTaksonomi kegagalan:")
        for k, v in fails.most_common():
            ids = ", ".join(r["sample_id"] for r in rows if r["failure"] == k)
            print(f"- {k}: {v} ({ids})")
    ambigu = [r["sample_id"] for r in rows if r["amount_status"] in ("AMBIGU", "TIDAK_ADA")]
    if ambigu:
        print(f"\nPerlu tinjauan manual dari response_raw ({len(ambigu)}): {', '.join(ambigu)}")
        print("Nominal tidak ditebak untuk sampel ini; cek bentuk responsnya sebelum angka final dikunci.")
    print(f"\nDetail per sampel: {out_csv}")


if __name__ == "__main__":
    main()
