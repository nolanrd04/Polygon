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
import json
import os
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
                self._json({"ok": True, "path": rel})
            except Exception as exc:  # noqa: BLE001
                self._json({"ok": False, "error": str(exc)}, 500)
            return
        self._json({"ok": False, "error": "not found"}, 404)

    def log_message(self, fmt, *args):
        sys.stderr.write("[csv-server] " + (fmt % args) + "\n")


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