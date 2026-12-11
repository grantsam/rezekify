#!/usr/bin/env python3
"""Score type/category/account fields + Wilson intervals + failure taxonomy
from accuracy-log.jsonl against dataset-v2/ground-truth.csv.

Category equivalence rules (stated, post-hoc transparent):
- Strict: exact string match after case/whitespace normalisation.
- Equivalence-adjusted: the returned category is a specific instance or
  accepted synonym of the expected broad category, per EQUIVALENCE map below.
  Ambiguous cases (Jajan for Belanja, Kebutuhan Rumah Tangga for
  Tagihan & Utilitas, Iuran Kas for Pendidikan) are NOT counted as correct.
Receipt samples have no expected category in ground truth, so category is
scored only where an expected category exists (committed text samples).
Type/account scored on committed transactions (transaction object present).
"""
import csv
import json
import math
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
EQUIVALENCE = {
    "makanan & minuman": {"makanan & minuman", "makanan", "makan siang", "makanan online"},
    "belanja": {"belanja", "skincare", "kado"},
    "tagihan & utilitas": {"tagihan & utilitas", "pulsa", "kos", "listrik"},
    "pemasukan": {"pemasukan", "gaji part time", "kiriman orang tua", "penjualan", "cashback"},
    "hiburan": {"hiburan", "langganan"},
    "transportasi": {"transportasi", "servis motor"},
    "pendidikan": {"pendidikan"},
    "kesehatan": {"kesehatan"},
    "transfer": {"transfer"},
}

def norm(s): return " ".join(str(s or "").strip().lower().split())

def wilson(k, n, z=1.959964):
    if n == 0:
        return (0.0, 0.0)
    p = k / n
    d = 1 + z*z/n
    c = (p + z*z/(2*n)) / d
    m = z * math.sqrt(p*(1-p)/n + z*z/(4*n*n)) / d
    return (max(0.0, c-m), min(1.0, c+m))

def fmt(k, n):
    lo, hi = wilson(k, n)
    return f"{k}/{n} ({100*k/n:.1f}%; Wilson 95% CI {100*lo:.1f}-{100*hi:.1f}%)" if n else "-"

def main():
    gt = {r["sample_id"]: r for r in csv.DictReader(open(HERE/"dataset-v2/ground-truth.csv", encoding="utf-8"))}
    entries = [json.loads(line) for line in open(HERE/"accuracy-log.jsonl", encoding="utf-8") if line.strip()]
    rows, taxonomy = [], Counter()
    for e in entries:
        try:
            resp = json.loads(e["response_raw"])
        except Exception:
            resp = {}
        tx = resp.get("transaction") if isinstance(resp, dict) else None
        if tx:
            failure = ""
        elif e["modality"] == "voice":
            failure = "voice_routing_http402"
        elif e["http_status"] is None:
            failure = "infrastructure_disconnect"
        elif e["sample_id"] == "TXT-21":
            failure = "silent_omission_simulation_misinterpretation"
        elif e["sample_id"] == "TXT-03":
            failure = "surfaced_storage_failure"
        else:
            failure = "other_no_commit"
        if failure:
            taxonomy[failure] += 1
        exp_cat = gt[e["sample_id"]]["expected_category"]
        rows.append({
            "sample_id": e["sample_id"], "modality": e["modality"],
            "committed": bool(tx),
            "amount_exact": bool(tx) and int(round(tx["amount"])) == e["expected_amount_idr"],
            "type_correct": bool(tx) and norm(tx.get("type")) == norm(e["expected_type"]),
            "account_correct": bool(tx) and norm(tx.get("account_name")) == "tunai",
            "expected_category": exp_cat,
            "got_category": tx.get("category_name") if tx else "",
            "category_strict": bool(tx and exp_cat) and norm(tx.get("category_name")) == norm(exp_cat),
            "category_equiv": bool(tx and exp_cat) and norm(tx.get("category_name")) in EQUIVALENCE.get(norm(exp_cat), {norm(exp_cat)}),
            "failure": failure,
        })
    out = []
    for mod in ["text", "receipt", "voice", "all"]:
        sel = rows if mod == "all" else [r for r in rows if r["modality"] == mod]
        com = [r for r in sel if r["committed"]]
        cat = [r for r in com if r["expected_category"]]
        out.append(f"## {mod} n={len(sel)} committed={len(com)}")
        out.append(f"- committed rate: {fmt(len(com), len(sel))}")
        if com:
            out.append(f"- amount exact among committed: {fmt(sum(r['amount_exact'] for r in com), len(com))}")
            out.append(f"- wrong amount among committed: {fmt(len(com)-sum(r['amount_exact'] for r in com), len(com))}")
            out.append(f"- type correct among committed: {fmt(sum(r['type_correct'] for r in com), len(com))}")
            out.append(f"- account correct (Tunai) among committed: {fmt(sum(r['account_correct'] for r in com), len(com))}")
        if cat:
            out.append(f"- category strict among committed with expected category: {fmt(sum(r['category_strict'] for r in cat), len(cat))}")
            out.append(f"- category equivalence-adjusted: {fmt(sum(r['category_equiv'] for r in cat), len(cat))}")
            out.append("- category mismatches (equiv): " + ", ".join(
                f"{r['sample_id']} exp={r['expected_category']} got={r['got_category']}"
                for r in cat if not r["category_equiv"]))
            out.append("- type mismatches: " + ", ".join(r["sample_id"] for r in com if not r["type_correct"]))
    out.append("## failure taxonomy (80 samples)")
    for k, v in taxonomy.most_common():
        out.append(f"- {k}: {v}")
    out.append(f"- total failures: {sum(taxonomy.values())}, committed: {sum(r['committed'] for r in rows)}")
    text = "\n".join(out) + "\n"
    (HERE/"field-scores.md").write_text(text, encoding="utf-8")
    with open(HERE/"field-scores.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)
    print(text)

if __name__ == "__main__":
    main()
