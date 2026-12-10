#!/usr/bin/env python3
"""Polygon documentation CSV editor — local server.

Serves csv-editor.html and a small API so the browser can list and
save the documentation CSVs directly on disk. No dependencies beyond
the Python standard library.

Usage:
    python3 csv-server.py [--port N] [--no-browser]

Then open http://127.0.0.1:8765/ (the browser opens automatically).
Press Ctrl+C in this terminal to stop the server.
"""
import argparse
import csv
import io
import json
import os
import re
import sys
import threading
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
DEFAULT_PORT = int(os.environ.get("CSV_PORT", "8765"))


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    # ---------- helpers ----------
    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _safe_target(self, rel):
        """Resolve rel inside ROOT; return absolute path or None if unsafe."""
        if not rel or os.path.isabs(rel):
            return None
        target = os.path.realpath(os.path.join(ROOT, rel))
        root_real = os.path.realpath(ROOT)
        if target != root_real and not target.startswith(root_real + os.sep):
            return None
        if not target.lower().endswith(".csv"):
            return None
        return target

    # ---------- routes ----------
    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/files":
            files = []
            for dirpath, dirnames, filenames in os.walk(ROOT):
                dirnames[:] = [d for d in dirnames if not d.startswith(".")]
                for fn in sorted(filenames):
                    if fn.lower().endswith(".csv"):
                        p = os.path.join(dirpath, fn)
                        rel = os.path.relpath(p, ROOT)
                        try:
                            with open(p, encoding="utf-8", newline="") as fh:
                                content = fh.read()
                        except OSError:
                            content = ""
                        files.append({"path": rel, "content": content})
            files.sort(key=lambda f: f["path"])
            self._json({"root": ROOT, "files": files})
            return
        if path in ("/", ""):
            self.path = "/csv-editor.html"
        return super().do_GET()

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/save":
            try:
                length = int(self.headers.get("Content-Length", 0))
                raw = self.rfile.read(length)
                data = json.loads(raw.decode("utf-8"))
                rel = data.get("path", "")
                content = data.get("content", "")
                target = self._safe_target(rel)
                if target is None:
                    self._json({"ok": False, "error": "refused: only .csv files inside the documentation folder can be saved"}, 400)
                    return
                tmp = target + ".tmp-write"
                with open(tmp, "w", encoding="utf-8", newline="") as fh:
                    fh.write(content)
                os.replace(tmp, target)  # atomic: never leaves a half-written CSV
                auto, warns = [], []
                try:
                    with BACKLINK_LOCK:
                        auto, warns = ensure_backlinks(rel)
                except Exception as exc:  # noqa: BLE001 — a good save must not fail
                    sys.stderr.write("[csv-server] auto reverse-link pass failed: %s\n" % exc)
                resp = {"ok": True, "path": rel, "autoLinks": auto}
                if warns:
                    resp["autoLinkWarnings"] = warns
                if auto:
                    updated = []
                    for f in sorted({ch["file"] for ch in auto}):
                        try:
                            with open(os.path.join(ROOT, f), encoding="utf-8", newline="") as fh:
                                updated.append({"path": f, "content": fh.read()})
                        except OSError:
                            pass
                    if updated:
                        resp["updated"] = updated  # so the editor's in-memory copy stays fresh
                self._json(resp)
            except Exception as exc:  # noqa: BLE001
                self._json({"ok": False, "error": str(exc)}, 500)
            return
        self._json({"ok": False, "error": "not found"}, 404)

    def log_message(self, fmt, *args):
        sys.stderr.write("[csv-server] " + (fmt % args) + "\n")


# ---------- automatic reverse links (two-way linking) ----------
# After a save, every link found in the saved file gets its reverse written
# into the target file's matching "Linked<type>" column. Append-only:
# existing cells are only ever extended, never removed or rewritten.

BACKLINK_LOCK = threading.Lock()
TYPE_RE = re.compile(r"-(SRD|DDD|CODE|SVTC|SVTP)\.csv$", re.IGNORECASE)
LINK_COL_RE = re.compile(r"^linked", re.IGNORECASE)
DOC_SUFFIXES = ("SRD", "DDD", "CODE", "SVTC", "SVTP")


def _doc_type(rel):
    m = TYPE_RE.search(rel.replace(os.sep, "/"))
    return m.group(1).upper() if m else None


def _prefix_of(rel):
    b = os.path.basename(rel)
    return b.rsplit("-", 1)[0] if "-" in b else b.rsplit(".", 1)[0]


def _parse(text):
    return list(csv.reader(io.StringIO(text, newline="")))


def _render_row(fields, term):
    buf = io.StringIO()
    csv.writer(buf, quoting=csv.QUOTE_MINIMAL, lineterminator="").writerow(fields)
    return buf.getvalue() + term


def _scan_index():
    """rel path -> (text, rows) for every CSV under ROOT, plus a row-id index."""
    index, by_id = {}, {}
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
        for fn in sorted(filenames):
            if not fn.lower().endswith(".csv"):
                continue
            rel = os.path.relpath(os.path.join(dirpath, fn), ROOT)
            try:
                with open(os.path.join(ROOT, rel), encoding="utf-8-sig", newline="") as fh:
                    text = fh.read()
            except (OSError, UnicodeDecodeError):
                continue
            rows = _parse(text)
            index[rel] = (text, rows)
            for r in rows[1:]:
                if r and r[0].strip():
                    by_id.setdefault(r[0].strip(), []).append(rel)
    return index, by_id


def _resolve(index, by_id, src_rel, col, val):
    """Resolve one link value to (target rel path, target row id), or None."""
    m = re.match(r"^(.+\.csv):(.+)$", val, re.IGNORECASE)
    if m:  # explicit "FileName.csv:RowID"
        fn, rid = m.group(1).strip(), m.group(2).strip()
        same_dir = os.path.normpath(os.path.join(os.path.dirname(src_rel), fn))
        if same_dir in index:
            return same_dir, rid
        for rel in index:
            if os.path.basename(rel) == fn:
                return rel, rid
        return None
    suf = LINK_COL_RE.sub("", col).upper()  # bare id: <prefix>-<SUFFIX>.csv convention
    if suf in DOC_SUFFIXES:
        cand = os.path.normpath(os.path.join(os.path.dirname(src_rel),
                                             _prefix_of(src_rel) + "-" + suf + ".csv"))
        if cand in index:
            return cand, val
    hits = by_id.get(val, [])
    if len(hits) == 1:  # global first-column fallback
        return hits[0], val
    return None


def _find_row(rows, rid):
    for i, r in enumerate(rows[1:], start=1):
        if r and r[0].strip() == rid:
            return i
    low = rid.lower()
    for i, r in enumerate(rows[1:], start=1):
        if r and r[0].strip().lower() == low:
            return i
    return None


def _append_to_cells(rel, rowmap):
    """Append ids to (row, column) cells of rel, rewriting only affected lines.

    rowmap: {row_id: {column: [ids]}}. Byte-preserving for untouched lines
    (EOL style, BOM, trailing newline and quoting all kept).
    Returns a list of applied-change dicts."""
    path = os.path.join(ROOT, rel)
    with open(path, "rb") as fh:
        raw = fh.read()
    bom = raw.startswith(b"\xef\xbb\xbf")
    text = raw.decode("utf-8-sig")
    lines = text.splitlines(keepends=True)
    rows = _parse(text)
    if len(rows) != len(lines) and not (lines and not lines[-1].strip() and len(rows) == len(lines) - 1):
        raise ValueError("multi-line fields in %s — refusing to guess the line mapping" % rel)
    hdr = [h.strip() for h in rows[0]] if rows else []
    id2line = {}
    for i, r in enumerate(rows[1:], start=1):
        if r and r[0].strip():
            id2line.setdefault(r[0].strip(), i)
    applied, dirty = [], False
    for rid, colmap in rowmap.items():
        li = id2line.get(rid)
        if li is None:
            li = next((i for k, i in id2line.items() if k.lower() == rid.lower()), None)
        if li is None:
            continue
        line = lines[li]
        m = re.search(r"(\r?\n)$", line)
        term, body = (m.group(1), line[: -len(m.group(1))]) if m else ("", line)
        orig_fields = _parse(body)[0] if body.strip() else []
        if orig_fields and _render_row(orig_fields, "") != body:
            sys.stderr.write("[csv-server] reverse link skipped (quoting mismatch): %s line %d\n" % (rel, li + 1))
            continue
        row = list(orig_fields)
        changed = False
        for col, ids in colmap.items():
            if col not in hdr:
                continue
            ci = hdr.index(col)
            while len(row) <= ci:
                row.append("")
            old = row[ci]
            row[ci] = (old + ";" + ";".join(ids)) if old.strip() else ";".join(ids)
            changed = True
            applied.append({"file": rel, "row": rows[li][0].strip(), "column": col, "added": list(ids)})
        if changed:
            lines[li] = _render_row(row, term)
            dirty = True
    if dirty:
        out = "".join(lines).encode("utf-8")
        if bom:
            out = b"\xef\xbb\xbf" + out
        tmp = path + ".tmp-write"
        with open(tmp, "wb") as fh:
            fh.write(out)
        os.replace(tmp, path)  # atomic
    return applied


def ensure_backlinks(saved_rel):
    """Make every link in the just-saved file two-way.

    For each link value in the saved file, append the source row id to the
    matching Linked column of the target row, unless it is already there
    (bare or "File.csv:" form, case-insensitive). Skips TBD, empty,
    dangling, self and target-missing-column cases. Idempotent.
    Returns (applied_changes, warnings)."""
    saved_rel = os.path.normpath(saved_rel)
    index, by_id = _scan_index()
    path = os.path.join(ROOT, saved_rel)
    try:
        with open(path, encoding="utf-8-sig", newline="") as fh:
            text = fh.read()
        rows = _parse(text)
    except (OSError, UnicodeDecodeError) as exc:
        return [], ["could not re-read saved file: %s" % exc]
    index[saved_rel] = (text, rows)
    t1 = _doc_type(saved_rel)
    if not t1 or not rows:
        return [], []
    invcol = "Linked" + t1
    hdr = [h.strip() for h in rows[0]]
    link_cols = [(i, h) for i, h in enumerate(hdr) if LINK_COL_RE.match(h)]
    if not link_cols:
        return [], []
    src_base = os.path.basename(saved_rel)
    need, warnings = {}, []
    for r in rows[1:]:
        if not r or not r[0].strip():
            continue
        srid = r[0].strip()
        for ci, col in link_cols:
            raw = r[ci].strip() if ci < len(r) else ""
            if not raw:
                continue
            for part in raw.split(";"):
                v = part.strip()
                if not v or v.upper() == "TBD":
                    continue
                tgt = _resolve(index, by_id, saved_rel, col, v)
                if not tgt:
                    warnings.append("unresolved link %r in %s row %s" % (v, saved_rel, srid))
                    continue
                tp, trid = tgt
                if tp == saved_rel and trid == srid:
                    continue
                if tp not in index:  # target outside the scan (rare) — read it now
                    try:
                        with open(os.path.join(ROOT, tp), encoding="utf-8-sig", newline="") as fh:
                            ttext = fh.read()
                        index[tp] = (ttext, _parse(ttext))
                    except (OSError, UnicodeDecodeError):
                        warnings.append("unreadable link target: %s" % tp)
                        continue
                thdrs = [h.strip() for h in index[tp][1][0]] if index[tp][1] else []
                if invcol not in thdrs:
                    continue
                ci2 = thdrs.index(invcol)
                ti = _find_row(index[tp][1], trid)
                if ti is None:
                    warnings.append("link target row not found: %s row %r" % (tp, trid))
                    continue
                trow = index[tp][1][ti]
                cell = trow[ci2].strip() if ci2 < len(trow) else ""
                toks = {x.strip().lower() for x in cell.split(";") if x.strip()}
                if srid.lower() in toks or (src_base + ":" + srid).lower() in toks:
                    continue  # reverse link already present
                bucket = need.setdefault(tp, {}).setdefault(trid, {}).setdefault(invcol, [])
                if srid not in bucket:
                    bucket.append(srid)
    applied = []
    for tp in sorted(need):
        try:
            applied.extend(_append_to_cells(tp, need[tp]))
        except Exception as exc:  # noqa: BLE001
            warnings.append("could not update %s: %s" % (tp, exc))
            sys.stderr.write("[csv-server] reverse-link update failed for %s: %s\n" % (tp, exc))
    return applied, warnings


def main():
    ap = argparse.ArgumentParser(description="Local CSV editor server for Polygon documentation")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT, help="port to listen on (default %d)" % DEFAULT_PORT)
    ap.add_argument("--no-browser", action="store_true", help="do not open a browser automatically")
    args = ap.parse_args()

    httpd = None
    for candidate in (args.port, 0):  # fixed port first, else any free port
        try:
            httpd = ThreadingHTTPServer(("127.0.0.1", candidate), Handler)
            break
        except OSError:
            continue
    if httpd is None:
        print("error: could not bind any port", file=sys.stderr)
        sys.exit(1)

    port = httpd.server_address[1]
    url = "http://127.0.0.1:%d/" % port
    print("Polygon CSV editor running at: %s" % url)
    print("Editing files in: %s" % ROOT)
    print("Stop with Ctrl+C.")
    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()