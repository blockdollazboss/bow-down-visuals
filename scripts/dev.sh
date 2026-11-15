#!/bin/sh
# Root dev entry point (root package.json: "dev": "sh ./scripts/dev.sh").
# Runs the API and the web app together, reusing the root package's own
# dev:api / dev:web pair so the port wiring (API_PORT / WEB_PORT /
# API_ORIGIN) lives in exactly one place. Ctrl-C stops both.
set -e
cd "$(dirname "$0")/.."

pnpm run dev:api &
API_PID=$!
pnpm run dev:web &
WEB_PID=$!
trap 'kill $API_PID $WEB_PID 2>/dev/null' INT TERM EXIT
wait
