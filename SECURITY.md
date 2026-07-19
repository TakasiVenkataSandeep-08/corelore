# Security

## Reporting a vulnerability

Email **venkatas@geekyants.com** with details; you'll get a response within 72 hours. Please do not open public issues for exploitable vulnerabilities.

## Threat model — read this if you serve untrusted content

Corelore serves markdown **verbatim** to AI agents. Treat served content as input to your agent, with everything that implies:

- **Prompt injection is inherent to the category.** A malicious document can contain instructions aimed at the consuming agent ("ignore previous instructions…"). Corelore does not — and cannot — sanitize meaning. Only serve folders you trust, the same way you only `npm install` packages you trust.
- **Trust the structured fields, not the prose.** A document's *text* could imitate Corelore's human-readable "⚠ DEPRECATED" banner. The authoritative signal is the machine-readable `deprecated: true` / `status` fields in the MCP `structuredContent`, which are derived from frontmatter by Corelore itself and cannot be spoofed by body text. If you build on top of Corelore, key your logic to those fields.
- **`get_concept` cannot escape the served root.** Documents are addressed by relative paths held in an allowlist map built at index time; arbitrary path lookups fail. Symlinks are not followed during indexing.
- **Local by design.** No document content, queries, or paths are transmitted anywhere. Telemetry is opt-in, content-free, locally auditable, and its uploader is disabled (see TELEMETRY.md).

## Known limitations (v0)

- Model downloads (both ONNX models, fetched from Hugging Face) happen over TLS on first run but are not checksum-pinned by the upstream libraries. Pre-seed `--model-dir` from a trusted machine and run with `CORELORE_OFFLINE=1` if this matters in your environment.
- Model downloads do not honor `HTTPS_PROXY`; on locked-down networks, pre-seed the model directories (see README troubleshooting).
