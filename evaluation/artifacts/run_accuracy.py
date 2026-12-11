#!/usr/bin/env python3
"""Runner uji akurasi Rezekify. Kredensial dari env REZEKIFY_EMAIL/REZEKIFY_PASSWORD
atau prompt interaktif. Log mentah JSONL, satu baris per sampel, tidak ada yang dibuang.
Resume: sampel yang sudah ada di log dilewati."""
import argparse
import csv
import getpass
import json
import os
import sys
import time
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path

BASE = os.environ.get("REZEKIFY_BASE", "https://rezekify.vercel.app/api/v1")
HERE = Path(__file__).resolve().parent
DATASET = HERE / "dataset-v2"

def req(method, path, token=None, json_body=None, multipart=None, timeout=180):
    url = BASE + path
    headers = {}
    data = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if json_body is not None:
        data = json.dumps(json_body).encode()
        headers["Content-Type"] = "application/json"
    elif multipart is not None:
        boundary = "----rezekify" + uuid.uuid4().hex
        parts = []
        for name, value in multipart.items():
            if isinstance(value, tuple):  # (filename, bytes, content_type)
                fn, blob, ctype = value
                parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{fn}\"\r\nContent-Type: {ctype}\r\n\r\n".encode() + blob + b"\r\n")
            else:
                parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode())
        parts.append(f"--{boundary}--\r\n".encode())
        data = b"".join(parts)
        headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
    r = urllib.request.Request(url, data=data, headers=headers, method=method)
    t0 = time.monotonic()
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", "replace")
            return resp.status, body, round((time.monotonic() - t0) * 1000)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace"), round((time.monotonic() - t0) * 1000)
    except Exception as e:
        return None, f"{type(e).__name__}: {e}", round((time.monotonic() - t0) * 1000)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--log", default=str(HERE / "accuracy-log.jsonl"))
    ap.add_argument("--delay", type=float, default=5.0, help="jeda antar sampel, detik")
    ap.add_argument("--only", default="", help="filter modalitas: text,receipt,voice")
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    rows = list(csv.DictReader(open(DATASET / "ground-truth.csv", encoding="utf-8")))
    if args.only:
        rows = [r for r in rows if r["modality"] == args.only]
    log_path = Path(args.log)
    done = set()
    if log_path.exists():
        for line in log_path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                done.add(json.loads(line)["sample_id"])
    todo = [r for r in rows if r["sample_id"] not in done]
    if args.limit:
        todo = todo[: args.limit]
    print(f"Sampel: {len(rows)} total, {len(done)} sudah di log, {len(todo)} akan dikirim.")
    if rows and not todo:
        sys.exit(
            "BERHENTI: semua sampel terpilih sudah ada di log "
            f"{log_path}, jadi tidak ada yang akan dikirim. "
            "Untuk uji ulang, pakai log baru, contoh: "
            "--only voice --log accuracy-log-voice-rerun.jsonl"
        )
    email = os.environ.get("REZEKIFY_EMAIL") or input("Email akun uji: ").strip()
    password = os.environ.get("REZEKIFY_PASSWORD") or getpass.getpass("Password akun uji: ")
    status, body, _ = req("POST", "/auth/login", json_body={"email": email, "password": password})
    if status != 200:
        sys.exit(f"Login gagal: HTTP {status} {body[:300]}")
    token = json.loads(body)["access_token"]
    print("Login OK.")


    with open(log_path, "a", encoding="utf-8") as log:
        for i, r in enumerate(todo):
            sid, mod = r["sample_id"], r["modality"]
            req("DELETE", "/dashboard/ai-chat/messages", token)  # konteks bersih per sampel
            if mod == "text":
                st, resp, ms = req("POST", "/dashboard/ai-chat", token, json_body={"message": r["input"]})
            elif mod == "receipt":
                blob = (DATASET / r["file"]).read_bytes()
                st, resp, ms = req("POST", "/dashboard/ai-receipt", token,
                                   multipart={"file": (Path(r["file"]).name, blob, "image/jpeg"), "message": r["input"]})
            elif mod == "voice":
                blob = (DATASET / r["file"]).read_bytes()
                st, resp, ms = req("POST", "/dashboard/ai-voice", token,
                                   multipart={"file": (Path(r["file"]).name, blob, "audio/mpeg")})
            else:
                continue
            entry = {
                "sample_id": sid, "modality": mod,
                "sent_at": datetime.now(timezone.utc).isoformat(),
                "http_status": st, "duration_ms": ms,
                "input": r["input"] or r["file"],
                "expected_amount_idr": int(r["amount_idr"]),
                "expected_type": r["type"],
                "response_raw": resp,
            }
            log.write(json.dumps(entry, ensure_ascii=False) + "\n")
            log.flush()
            print(f"[{i+1}/{len(todo)}] {sid} HTTP {st} {ms} ms")
            if i + 1 < len(todo):
                time.sleep(args.delay)
    print(f"Selesai. Log: {log_path}")

if __name__ == "__main__":
    main()
