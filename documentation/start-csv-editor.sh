#!/usr/bin/env bash
# Launcher helper for the Polygon documentation CSV editor.
# Starts csv-server.py from this folder; the server then opens your
# browser automatically at http://127.0.0.1:8765/
set -e
DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
cd "$DIR"
if command -v python3 >/dev/null 2>&1; then
    exec python3 csv-server.py "$@"
elif command -v python >/dev/null 2>&1 && python -c 'import sys; sys.exit(0 if sys.version_info[0] >= 3 else 1)' 2>/dev/null; then
    exec python csv-server.py "$@"
else
    echo "Python 3 is required but was not found." >&2
    exit 1
fi