#!/usr/bin/env python3
"""Generate spec golden fixtures for the tokenizer, parser, and chunker.
Originally derived verbatim from the reference implementation; updated to the
ADR-012 spec: line-anchored frontmatter delimiters and fence-aware chunking."""
import json, re, sys

TOK = re.compile(r"[a-z0-9]+")
def toks(s): return TOK.findall(s.lower())

def parse_raw(raw):
    fm = {}
    body = raw
    m = re.match(r"^---[ \t]*\r?\n", raw)
    if m:
        rest = raw[m.end():]
        c = re.search(r"(?m)^---[ \t]*(?:\r?\n|$)", rest)
        if c:
            for line in rest[:c.start()].strip().splitlines():
                if ":" in line:
                    k, v = line.split(":", 1); fm[k.strip()] = v.strip()
            body = rest[c.end():]
    return fm, body.strip()

def chunk_headings_one(rel, fm, body):
    out = []
    title = fm.get("title", rel); typ = fm.get("type", ""); desc = fm.get("description", "")
    cur_head, buf, in_fence = "Overview", [], False
    def flush():
        text = "\n".join(buf).strip()
        if buf and text:
            bc = f"[{title} | {typ}] {desc} > {cur_head}: "
            out.append({"doc": rel, "text": text, "index_text": bc + text, "loc": cur_head})
    for line in re.split(r"\r?\n", body):
        if re.match(r"^ {0,3}(`{3,}|~{3,})", line):
            in_fence = not in_fence; buf.append(line)
        elif not in_fence and re.match(r"^#{1,3} ", line):
            flush(); cur_head = line.lstrip("# ").strip(); buf = []
        else:
            buf.append(line)
    flush()
    return out

tokenizer_fixtures = [
    "What is the freshness SLA on the orders table?",
    "Join to customers via customer_id (FK).",
    "GDPR: 30-day erasure; SEV-2 within 4h!",
    "total_usd NUMERIC pre-refund",
    "Rate-limits are 100 req/s per API key",
    "  MiXeD CaSe   And---dashes__underscores  ",
    "unicode café naïve résumé ok",
    "",
    "12345 67a89 a1b2c3",
    "C'est l'été: qu'est-ce que c'est?",
]
tok_golden = [{"input": s, "tokens": toks(s)} for s in tokenizer_fixtures]

# Parse edge-case goldens (ADR-012 semantics: line-anchored delimiters)
parse_fixtures = [
    "---\ntitle: Orders\ntype: Table\n---\n\n# Body\ntext\n",
    "no frontmatter at all\n# Heading\n",
    "---\ntitle: Unclosed\nnever closes",
    "---\nurl: https://example.com/x\nowner: data-team\nnot a kv line\n---\nbody",
    "---\n---\nempty fm",
    "--- starts with dashes but inline second --- here\nrest of body",
    "---\nkey:   spaced value   \n---\n  body with --- inside  \n",
    "---\ntitle: alpha --- beta\nstatus: deprecated\nowner: bob\n---\nbody survives",
]
parse_golden = []
for raw in parse_fixtures:
    fm, body = parse_raw(raw)
    parse_golden.append({"raw": raw, "fm": fm, "body": body})

# Chunker golden on the benchmark corpus's orders doc
orders_path = sys.argv[1]
raw = open(orders_path).read()
fm, body = parse_raw(raw)
chunk_golden = {"fm": fm, "chunks": chunk_headings_one("tables/orders.md", fm, body)}

out = {"tokenizer": tok_golden, "parse": parse_golden, "chunk_orders": chunk_golden}
json.dump(out, open(sys.argv[2], "w"), indent=1, ensure_ascii=False)
print(f"wrote {sys.argv[2]}: {len(tok_golden)} tokenizer, {len(parse_golden)} parse, {len(chunk_golden['chunks'])} chunks")
