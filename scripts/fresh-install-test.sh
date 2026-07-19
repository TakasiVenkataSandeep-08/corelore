#!/usr/bin/env bash
# M6 acceptance: prove a fresh `npm pack` install serves real cited answers.
# Usage: bash scripts/fresh-install-test.sh   (run from the repo root)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CORPUS="$ROOT/benchmark/corpus"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/corelore-fresh-XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

echo "==> npm pack (prepack builds dist)"
cd "$ROOT"
TARBALL="$ROOT/$(npm pack --silent | tail -1)"
trap 'rm -rf "$TMP" "$TARBALL"' EXIT

echo "==> fresh install into $TMP"
cd "$TMP"
npm init -y >/dev/null 2>&1
npm install --silent "$TARBALL" >/dev/null

CORELORE="$TMP/node_modules/.bin/corelore"
echo "==> corelore --version"
VERSION="$("$CORELORE" --version)"
echo "    $VERSION"

echo "==> corelore serve + one MCP query (search_knowledge over the benchmark corpus)"
QUERY='Which table should I use for order data?'
RESPONSE="$(printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"fresh-install-test","version":"0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"search_knowledge\",\"arguments\":{\"query\":\"$QUERY\",\"k\":3}}}" \
  | "$CORELORE" serve "$CORPUS" 2>/dev/null)"

echo "$RESPONSE" | node -e '
let data = "";
process.stdin.on("data", (c) => (data += c));
process.stdin.on("end", () => {
  const lines = data.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const init = lines.find((m) => m.id === 1);
  const call = lines.find((m) => m.id === 2);
  if (!init || init.result.serverInfo.name !== "corelore") throw new Error("initialize failed");
  const results = call?.result?.structuredContent?.results;
  if (!Array.isArray(results) || results.length === 0) throw new Error("no search results");
  const docs = results.map((r) => r.doc);
  if (!docs.includes("tables/orders.md")) throw new Error("gold doc missing: " + docs.join(", "));
  if (!results.every((r) => typeof r.deprecated === "boolean" && r.heading)) {
    throw new Error("citations missing metadata");
  }
  console.log("    cited: " + results[0].doc + " > " + results[0].heading);
});
'

echo
echo "FRESH INSTALL TEST PASSED — corelore $VERSION serves cited answers from a clean install."
