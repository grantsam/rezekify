#!/usr/bin/env python3
"""Rule-based amount-extraction baseline for the Rezekify text samples.

Purpose
-------
A fair, simple, non-LLM baseline: extract one nominal amount (IDR) from an
Indonesian transaction sentence with regular expressions and a small
spelled-out-number parser, then compare it with the locked ground truth for
the 30 ``modality=text`` rows. No model, no network, no per-sample rules:
nothing below mentions a sample id, an expected value, or a keyword that is
specific to one sample. The expected amount is read only *after* extraction,
to score the prediction.

General rules (Indonesian money-expression conventions)
--------------------------------------------------------
1. Digit candidates are found with one regex. A candidate may carry:
   - an ``Rp`` prefix (``Rp1.500.000``, ``rp 50000``);
   - a scale suffix: ``rb`` / ``ribu`` (x1,000) or ``jt`` / ``juta``
     (x1,000,000), attached or separated by a space (``45rb``, ``18 ribu``,
     ``2 jt``).
2. Number-token parsing:
   - thousand separators: groups of exactly three digits after ``.`` or
     ``,`` are grouping, so ``45.000`` and ``45,000`` both parse as 45000
     and ``1.500.000`` as 1500000;
   - a single ``.``/``,`` followed by one or two digits is a decimal mark,
     so ``1,5 jt`` parses as 1.5 x 1,000,000 = 1500000;
   - plain digit runs parse as themselves (``25000`` -> 25000).
   Arithmetic uses ``decimal.Decimal``; the final amount is rounded to a
   whole rupiah.
3. Spelled-out Indonesian numbers are parsed compositionally when they form
   a maximal run of number words: units (``satu``..``sembilan``),
   ``sepuluh``, ``sebelas``, ``belas``, ``puluh``, ``ratus``/``seratus``,
   and the scales ``ribu``/``seribu``, ``juta``/``sejuta``, ``miliar``.
   Example: ``seratus dua puluh lima ribu`` -> 125000. A run must start
   with a unit/``sepuluh``/``sebelas``/``seratus``/``seribu``/``sejuta``
   (so the bare suffix in ``18 ribu`` is not double-counted as a spelled
   amount) and must be worth at least 10 or contain a scale word (so a
   stray ``satu`` in ordinary prose is not treated as money).
4. Candidate selection (one amount per sentence): candidates are ranked in
   tiers by how explicitly they are marked as money --
   tier 3: ``Rp`` prefix or scale suffix (digit or spelled);
   tier 2: thousand-separated form, or a value >= 1000;
   tier 1: any other bare number (e.g. a quantity such as ``2 porsi``).
   The prediction is the *last* candidate in the highest tier present.
   Rationale, stated as a general convention rather than fitted to samples:
   explicit money marking beats bare quantities, and when several amounts
   are equally marked the final one is conventionally the total / amount
   actually paid, with earlier ones being components.

Known limitations (deliberate, this is a simple baseline)
----------------------------------------------------------
- No semantic understanding: it cannot tell an amount that is mentioned
  only to be negated, discounted away, or split among people, beyond the
  last-in-tier convention above.
- Bare amounts below 1000 with no ``Rp``/scale marking sit in tier 1 and
  can lose to, or be confused with, quantities.
- ``k`` as a thousand suffix, ``perak``, fractions such as ``setengah
  juta``, and ranges are not handled.
- Type (income/expense) and category are out of scope: this baseline is
  scored on nominal amount only, matching the amount-correctness metric.

Usage
-----
    python3 baseline_rule_based.py [--ground-truth PATH]
                                   [--out baseline-results.jsonl]
                                   [--summary baseline-summary.txt]

Defaults: ground truth is ``../dataset-v2/ground-truth.csv`` relative to
this script, falling back to ``artifacts/ground-truth.csv`` (the staged
copy) so the staged bundle is self-contained. Outputs default to
``baseline-results.jsonl`` and ``baseline-summary.txt`` beside this script.
Only rows with ``modality=text`` are scored.
"""

import argparse
import csv
import json
import re
import sys
from decimal import Decimal
from pathlib import Path

HERE = Path(__file__).resolve().parent

SCALE_SUFFIX = {"rb": 1_000, "ribu": 1_000, "jt": 1_000_000, "juta": 1_000_000}

# One digit candidate: optional Rp prefix, a number token (thousand-grouped
# or plain, optionally with a 1-2 digit decimal tail), optional scale suffix.
DIGIT_RE = re.compile(
    r"(?<![\w])"
    r"(?P<rp>rp\.?\s*)?"
    r"(?P<num>\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)"
    r"(?:\s*(?P<scale>rb|ribu|jt|juta))?"
    r"(?![a-zA-Z])",
    re.IGNORECASE,
)

THOUSAND_RE = re.compile(r"^\d{1,3}(?:[.,]\d{3})+$")

UNITS = {
    "nol": 0, "satu": 1, "dua": 2, "tiga": 3, "empat": 4, "lima": 5,
    "enam": 6, "tujuh": 7, "delapan": 8, "sembilan": 9,
}
SPELLED_SCALES = {"ribu": 1_000, "juta": 1_000_000, "miliar": 1_000_000_000,
                  "milyar": 1_000_000_000}
SPELLED_WORDS = (
    set(UNITS) | set(SPELLED_SCALES)
    | {"sepuluh", "sebelas", "belas", "puluh", "ratus",
       "seratus", "seribu", "sejuta"}
)
SPELLED_STARTERS = set(UNITS) | {"sepuluh", "sebelas", "seratus",
                                 "seribu", "sejuta"}
WORD_RE = re.compile(r"[a-z]+")


def parse_number_token(token: str) -> Decimal:
    """Parse a digit token per rule 2 in the module docstring."""
    if THOUSAND_RE.match(token):
        return Decimal(re.sub(r"[.,]", "", token))
    if "." in token and "," in token:
        # e.g. 1.500,50 -- the last separator is the decimal mark.
        cut = max(token.rfind("."), token.rfind(","))
        whole = re.sub(r"[.,]", "", token[:cut])
        return Decimal(f"{whole}.{token[cut + 1:]}")
    if "." in token or "," in token:
        # Single separator with a 1-2 digit tail (regex-guaranteed): decimal.
        return Decimal(token.replace(",", "."))
    return Decimal(token)


def parse_spelled(words: list[str]) -> int:
    """Compositional value of a run of Indonesian number words."""
    result = 0
    current = 0
    last = 0  # value of the most recent component, for puluh/ratus
    for word in words:
        if word in UNITS:
            current += UNITS[word]
            last = UNITS[word]
        elif word == "sepuluh":
            current += 10
            last = 10
        elif word == "sebelas":
            current += 11
            last = 11
        elif word == "belas":
            current += 10
            last += 10
        elif word == "puluh":
            current += last * 9
            last *= 10
        elif word == "ratus":
            current += last * 99
            last *= 100
        elif word == "seratus":
            current += 100
            last = 100
        elif word == "seribu":
            result += 1_000
            current = 0
            last = 0
        elif word == "sejuta":
            result += 1_000_000
            current = 0
            last = 0
        elif word in SPELLED_SCALES:
            result += (current or 1) * SPELLED_SCALES[word]
            current = 0
            last = 0
    return result + current


def candidates(text: str) -> list[tuple[int, int, int]]:
    """All amount candidates as (tier, end_position, value_idr)."""
    found: list[tuple[int, int, int]] = []
    for match in DIGIT_RE.finditer(text):
        value = parse_number_token(match.group("num"))
        scale = match.group("scale")
        if scale:
            value *= SCALE_SUFFIX[scale.lower()]
        amount = int(value.to_integral_value(rounding="ROUND_HALF_UP"))
        if match.group("rp") or scale:
            tier = 3
        elif THOUSAND_RE.match(match.group("num")) or amount >= 1000:
            tier = 2
        else:
            tier = 1
        found.append((tier, match.end(), amount))

    tokens = [(m.group(), m.start(), m.end())
              for m in WORD_RE.finditer(text.lower())]
    i = 0
    while i < len(tokens):
        if tokens[i][0] not in SPELLED_WORDS:
            i += 1
            continue
        j = i
        while j < len(tokens) and tokens[j][0] in SPELLED_WORDS:
            j += 1
        words = [t[0] for t in tokens[i:j]]
        if words[0] in SPELLED_STARTERS:
            amount = parse_spelled(words)
            has_scale = any(w in SPELLED_SCALES or w in ("seribu", "sejuta")
                            for w in words)
            if amount >= 10 or has_scale:
                tier = 3 if has_scale else (2 if amount >= 1000 else 1)
                found.append((tier, tokens[j - 1][2], amount))
        i = j
    return found


def extract_amount(text: str) -> int | None:
    """Predicted amount: last candidate in the highest tier present."""
    found = candidates(text)
    if not found:
        return None
    top_tier = max(tier for tier, _, _ in found)
    in_tier = [c for c in found if c[0] == top_tier]
    return max(in_tier, key=lambda c: c[1])[2]


def default_ground_truth() -> Path:
    primary = HERE.parent / "dataset-v2" / "ground-truth.csv"
    if primary.exists():
        return primary
    return HERE / "artifacts" / "ground-truth.csv"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--ground-truth", default=None,
                        help="path to ground-truth.csv "
                             "(default: ../dataset-v2/ground-truth.csv, "
                             "else artifacts/ground-truth.csv)")
    parser.add_argument("--out", default=str(HERE / "baseline-results.jsonl"))
    parser.add_argument("--summary",
                        default=str(HERE / "baseline-summary.txt"))
    args = parser.parse_args()

    gt_path = Path(args.ground_truth) if args.ground_truth \
        else default_ground_truth()
    if not gt_path.exists():
        sys.exit(f"Ground truth not found: {gt_path}")
    with open(gt_path, newline="", encoding="utf-8") as fh:
        rows = [r for r in csv.DictReader(fh) if r.get("modality") == "text"]
    if not rows:
        sys.exit(f"No modality=text rows in {gt_path}")

    results = []
    for row in rows:
        predicted = extract_amount(row["input"])
        expected = int(row["amount_idr"])
        results.append({
            "sample_id": row["sample_id"],
            "input": row["input"],
            "predicted_amount": predicted,
            "expected_amount": expected,
            "correct": predicted == expected,
        })

    out_path = Path(args.out)
    with open(out_path, "w", encoding="utf-8") as fh:
        for result in results:
            fh.write(json.dumps(result, ensure_ascii=False) + "\n")

    correct = sum(r["correct"] for r in results)
    total = len(results)
    percent = 100 * correct / total
    failures = [r for r in results if not r["correct"]]
    lines = [
        "Rule-based amount-extraction baseline (baseline_rule_based.py)",
        f"Ground truth: {gt_path}",
        "Scope: modality=text rows only; scored on nominal amount only.",
        f"Correct: {correct}/{total} ({percent:.1f}%)",
    ]
    if failures:
        lines.append("Failures:")
        for r in failures:
            lines.append(
                f"- {r['sample_id']}: predicted {r['predicted_amount']}, "
                f"expected {r['expected_amount']} -- {r['input']!r}")
    else:
        lines.append("Failures: none")
    summary = "\n".join(lines) + "\n"
    Path(args.summary).write_text(summary, encoding="utf-8")
    print(summary, end="")
    print(f"Raw per-sample output: {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
