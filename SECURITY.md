# Security

## Reporting a vulnerability

Email **venkatas@geekyants.com** with details; you'll get a response within 72 hours. Please do not open public issues for exploitable vulnerabilities.

## Threat model — read this if you serve untrusted content

Corelore serves markdown **verbatim** to AI agents. Treat served content as input to your agent, with everything that implies:

- **Prompt injection is inherent to the category.** A malicious document can contain instructions aimed at the consuming agent ("ignore previous instructions…"). Corelore does not — and cannot — sanitize meaning. Only serve folders you trust, the same way you only `npm install` packages you trust.
- **Trust the structured fields, not the prose.** A document's *text* could imitate Corelore's human-readable "⚠ DEPRECATED" banner. The authoritative signal is the machine-readable `deprecated: true` / `status` fields in the MCP `structuredContent`, which are derived from frontmatter by Corelore itself and cannot be spoofed by body text. If you build on top of Corelore, key your logic to those fields.
- **`get_concept` cannot escape the served root.** Documents are addressed by relative paths held in an allowlist map built at index time; arbitrary path lookups fail. Symlinks are not followed during indexing.
- **Local by design.** No document content, queries, or paths are transmitted anywhere. Telemetry is opt-in, content-free, locally auditable, and its uploader is disabled (see TELEMETRY.md).

## What leaves your machine, and when

| Action | What is sent | Where |
|---|---|---|
| `serve`, `ask`, `status`, deterministic `eval` | **nothing** | — |
| `eval init` | doc excerpts (≤2000 chars/doc, enumerated in a consent screen you must accept) | your chosen `--llm` provider, under your key |
| `eval --grounded` | question text + retrieved chunks + expected answers | your chosen `--llm` provider, under your key |
| any of the above with `--llm ollama` | **nothing leaves the machine** | localhost |
| telemetry (opt-in, off by default) | anonymous counts only — never content, queries, or paths | nowhere yet (uploader disabled) |

LLM features are strictly opt-in, key-gated, and disclosed before the first byte is sent. `CORELORE_OFFLINE=1` hard-blocks every non-local call.

## Known limitations (v0)

- Model downloads (both ONNX models, fetched from Hugging Face) happen over TLS on first run but are not checksum-pinned by the upstream libraries. Pre-seed `--model-dir` from a trusted machine and run with `CORELORE_OFFLINE=1` if this matters in your environment.
- Model downloads do not honor `HTTPS_PROXY`; on locked-down networks, pre-seed the model directories (see README troubleshooting).

## Dependency advisories (transitive, unreachable in corelore's code path)

`npm audit --omit=dev` reports two advisories in transitive dependencies. Both are in code paths corelore never executes; we track them but do not consider them exploitable here. `fast-uri` was patched in v0.3.0.

- **`GHSA-f88m-g3jw-g9cj` — sharp / libvips image-decoding CVEs (high).** `sharp` is pulled in transitively by `@huggingface/transformers`. Corelore only ever processes markdown **text** and never invokes image decoding, so the libvips image CVEs are unreachable. No upstream fix is available yet; we will bump when `@huggingface/transformers` ships one.
- **`GHSA-frvp-7c67-39w9` — `@hono/node-server` static-file path traversal on Windows (moderate).** Reachable only via the MCP SDK's **HTTP** transport and its static-file server. Corelore serves exclusively over **stdio** and never starts an HTTP/static server, so this path is never entered. The only fix is a breaking major bump of `@modelcontextprotocol/sdk`; we won't take that for an unreachable path and will move when a non-breaking fix lands.

If you find a way to actually reach either from corelore's stdio, text-only surface, please report it (above).
