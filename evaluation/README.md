# Evaluation artifacts

Public evidence for the Rezekify trust-boundary claim: an LLM may only propose
structured transaction arguments; deterministic code validates them against
the user's own accounts and categories, holds them as a confirmation draft,
and computes every balance and ledger entry only after explicit user
confirmation. No credentials, API keys, or personal data are included
(credential scan of the staged text artifacts: 0 credential values, 0 emails;
`artifacts/run_accuracy.py` reads the test-account password from the
environment at runtime and stores no secret).

## Contents

- `artifacts/ground-truth.csv` — locked 80-sample dataset answer key
  (30 receipt, 30 text, 20 voice).
- `artifacts/text.csv`, `artifacts/receipts.csv`, `artifacts/voice.csv`,
  `artifacts/README-v2.md` — dataset v2 description and sample lists.
  Receipt images (30 JPG, 2,784,973 bytes) and voice recordings (20 MP3,
  685,440 bytes) are binary and are not in this folder; they need a
  binary-capable publication path.
- `artifacts/accuracy-log.jsonl` — raw per-sample log of the executed
  accuracy rerun (80 rows), including failures.
- `artifacts/run_accuracy.py`, `artifacts/analyze_accuracy.py`,
  `artifacts/analyze_fields.py`, `artifacts/accuracy-test-protocol.md` —
  runner, analyzers, and protocol. `run_accuracy.py` is not read-only: it
  logs in to a live staging instance and, against pre-draft code, created
  real transactions; use a dedicated test account and a fresh `--log`.
- `baseline_rule_based.py` — rule-based nominal extraction baseline, no LLM.
- `rejection_suite.py` — adversarial structured-proposal suite against the
  semantic validation gate.
- `concurrency_test.py` — concurrent ledger writes to one account with a
  database audit of balance and double-entry totals.
- `results/` — raw outputs of the runs reported below.

## Results recorded in this folder

- Rule-based baseline, nominal only, 30 text samples: **30/30 (100.0%)**
  (`results/baseline-summary.txt`, `results/baseline-results.jsonl`).
  Caveat: nominal only (not type, category, or account), and no text sample
  spells the amount out in words, so the spelled-out number path is untested
  by this dataset. On digit-form amounts in short transaction sentences the
  baseline solves the task completely, above the LLM text result of 29/30 in
  the accuracy log; it is not a strawman.
- Rejection suite, 13 adversarial proposals: **10 rejected with reasons,
  3 held as pending drafts, 0 committed directly**; balance unchanged in
  every case (`results/rejection-results.jsonl`). The 3 held cases are a
  valid proposal, an embedded instruction inside the description (held as a
  draft, not executed), and an unreasonable amount (held with warnings).
- Concurrency audit, SQLite, 20 threads × 50 expenses of Rp1,000 to one
  account: **1,000/1,000 committed, balance difference Rp0.00, debit total =
  credit total = Rp1,000,000, double-entry difference Rp0.00, no errors**
  (`results/concurrency-result.json`). Engine caveat: this run is SQLite;
  production PostgreSQL additionally serializes through
  `SELECT ... FOR UPDATE`, and balance updates are atomic SQL increments in
  both cases.
- Regression suites: baseline at main commit
  `53f454bac70616d6f56844c8481303f8aebc5625` was pytest **799 passed,
  3 failed, 6 skipped** and vitest **746 passed, 2 failed**. The 3 pytest
  failures (`tests/test_settings_api.py` credential-validation tests) and
  the 2 vitest failures (AdminPage batch import, DashboardPage settings
  modal) are pre-existing on that commit. With the confirmation-draft
  changes: pytest **815 passed, 3 failed, 6 skipped** — the same 3
  pre-existing failures, plus 16 new draft trust-boundary tests. Vitest
  with the changes: **750 passed, 2 failed** (4 new draft-card tests; the
  2 failures are DashboardPage modal tests that pass when that file is run
  in isolation, 19/19, consistent with timing flakiness under full-suite
  load; one of them also failed in the baseline run).
- Voice rerun (20 samples): **not executed**. Deploy of the current main to
  staging and the test account's BYOK mode could not be verified from here,
  so no voice number is claimed. The earlier 0/20 HTTP 402 routing failure
  remains in `artifacts/accuracy-log.jsonl` as recorded.

## Rerun

```bash
python3 evaluation/baseline_rule_based.py --ground-truth evaluation/artifacts/ground-truth.csv
python3 evaluation/rejection_suite.py
python3 evaluation/concurrency_test.py
python3 evaluation/artifacts/analyze_accuracy.py evaluation/artifacts/accuracy-log.jsonl \
  --ground-truth evaluation/artifacts/ground-truth.csv
```

The rejection and concurrency scripts need the backend dependencies
installed (`pip install -e '.[dev]'`) and run against throwaway databases.
