#!/bin/sh
set -eu

ROOT=$(CDPATH= cd "$(dirname "$0")" && pwd)
cd "$ROOT"

if [ ! -x .venv/api/bin/python ]; then
    python_bin=''
    for candidate in python3.12 python3.11 python3.10 python3; do
        if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c 'import sys; raise SystemExit(sys.version_info < (3, 10))'; then
            python_bin=$candidate
            break
        fi
    done
    if [ -z "$python_bin" ]; then
        echo 'Python 3.10 or newer is required.' >&2
        exit 1
    fi
    "$python_bin" -m venv .venv/api
fi
.venv/api/bin/python -m pip install -r backend/requirements.txt
if [ ! -d frontend/node_modules ]; then
    (cd frontend && npm install)
fi

if [ ! -d local-data ] || [ -z "$(find local-data -mindepth 1 -print -quit)" ]; then
    export PERSONAL_OS_AUTO_SEED_DEMO=1
fi

(cd backend && exec "$ROOT/.venv/api/bin/python" -m uvicorn app:app --host 127.0.0.1 --port 8000) &
api_pid=$!
cleanup() {
    kill "$api_pid" 2>/dev/null || true
    wait "$api_pid" 2>/dev/null || true
}
trap cleanup EXIT HUP INT TERM
sleep 1
if ! kill -0 "$api_pid" 2>/dev/null; then
    echo 'The API could not start on 127.0.0.1:8000.' >&2
    exit 1
fi
printf '%s\n' 'Personal OS is live at http://127.0.0.1:3000'
(cd frontend && npm run dev -- --host 127.0.0.1 --port 3000)
