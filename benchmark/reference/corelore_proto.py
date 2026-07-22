#!/usr/bin/env python3
"""corelore_proto — minimal 'point at a markdown folder, get cited retrieval' prototype.
Subcommands:
  ask <corpus_dir> "<question>"      answer-ready cited chunks (structured-hybrid)
  experiment <corpus_dir> <evals>    run 4-condition retrieval experiment
Conditions:
  A naive-dense       fixed 500-char chunks, dense embeddings only (typical quickstart RAG)
  B naive-bm25        same chunks, lexical BM25
  C naive-hybrid      RRF fusion of A+B
  D structured-hybrid heading-scoped chunks + breadcrumb context + RRF (the Corelore default)
"""
import sys, os, re, json, math
import numpy as np
from rank_bm25 import BM25Okapi
from fastembed import TextEmbedding

TOK = re.compile(r"[a-z0-9]+")
def toks(s): return TOK.findall(s.lower())

def parse(fp):
    raw = open(fp).read()
    fm = {}
    body = raw
    if raw.startswith("---"):
        parts = raw.split("---", 2)
        if len(parts) >= 3:
            for line in parts[1].strip().splitlines():
                if ":" in line:
                    k, v = line.split(":", 1); fm[k.strip()] = v.strip()
            body = parts[2]
    return fm, body.strip()

def load(corpus):
    docs = {}
    for root, _, files in os.walk(corpus):
        for f in files:
            if f.endswith(".md"):
                fp = os.path.join(root, f)
                rel = os.path.relpath(fp, corpus)
                fm, body = parse(fp)
                docs[rel] = {"fm": fm, "body": body}
    return docs

def chunk_fixed(docs, size=500, overlap=100):
    out = []
    for rel, d in docs.items():
        t = d["body"]; i = 0
        while i < len(t):
            out.append({"doc": rel, "text": t[i:i+size], "index_text": t[i:i+size], "loc": f"chars {i}-{i+size}"})
            i += size - overlap
    return out

def chunk_headings(docs):
    out = []
    for rel, d in docs.items():
        title = d["fm"].get("title", rel); typ = d["fm"].get("type", ""); desc = d["fm"].get("description", "")
        parts = re.split(r"(?m)^(#{1,3} .*)$", d["body"])
        cur_head, buf = "Overview", []
        def flush():
            if buf and "".join(buf).strip():
                text = "".join(buf).strip()
                bc = f"[{title} | {typ}] {desc} > {cur_head}: "
                out.append({"doc": rel, "text": text, "index_text": bc + text, "loc": cur_head})
        for p in parts:
            if re.match(r"^#{1,3} ", p or ""):
                flush(); cur_head = p.lstrip("# ").strip(); buf = []
            else:
                buf.append(p or "")
        flush()
    return out

class Index:
    def __init__(self, chunks, model):
        self.chunks = chunks
        self.bm25 = BM25Okapi([toks(c["index_text"]) for c in chunks])
        vecs = np.array(list(model.embed([c["index_text"] for c in chunks])))
        self.vecs = vecs / np.linalg.norm(vecs, axis=1, keepdims=True)
        self.model = model
    def dense(self, q, k):
        qv = np.array(list(self.model.embed([q]))[0]); qv /= np.linalg.norm(qv)
        s = self.vecs @ qv
        return list(np.argsort(-s)[:k])
    def lex(self, q, k):
        s = self.bm25.get_scores(toks(q))
        return list(np.argsort(-s)[:k])
    def hybrid(self, q, k, pool=20):
        d, l = self.dense(q, pool), self.lex(q, pool)
        rrf = {}
        for lst in (d, l):
            for r, i in enumerate(lst):
                rrf[i] = rrf.get(i, 0) + 1.0 / (60 + r)
        return [i for i, _ in sorted(rrf.items(), key=lambda x: -x[1])[:k]]

def run_experiment(corpus, evalfile, k=5):
    docs = load(corpus)
    evals = json.load(open(evalfile))
    nchars = sum(len(d["body"]) for d in docs.values())
    model = TextEmbedding("BAAI/bge-small-en-v1.5")
    fixed, structured = chunk_fixed(docs), chunk_headings(docs)
    ix_fixed, ix_struct = Index(fixed, model), Index(structured, model)
    conds = {
        "A naive-dense":       lambda q: ix_fixed.dense(q, k),
        "B naive-bm25":        lambda q: ix_fixed.lex(q, k),
        "C naive-hybrid":      lambda q: ix_fixed.hybrid(q, k),
        "D structured-hybrid": lambda q: ix_struct.hybrid(q, k),
    }
    results = {name: {"all": [], "bycat": {}} for name in conds}
    detail = []
    for e in evals:
        row = {"q": e["q"], "cat": e["cat"], "gold": e["gold"]}
        for name, fn in conds.items():
            ix = ix_struct if name.startswith("D") else ix_fixed
            found_docs = []
            for i in fn(e["q"]):
                d = ix.chunks[i]["doc"]
                if d not in found_docs: found_docs.append(d)
            ok = all(g in found_docs for g in e["gold"])
            rec = sum(1 for g in e["gold"] if g in found_docs) / len(e["gold"])
            results[name]["all"].append((ok, rec))
            results[name]["bycat"].setdefault(e["cat"], []).append((ok, rec))
            row[name] = {"allrecall": ok, "recall": round(rec, 2), "docs": found_docs[:5]}
        detail.append(row)
    # report
    print(f"\nCorpus: {len(docs)} docs, ~{nchars} chars (~{nchars//4} tokens) | "
          f"{len(evals)} questions | top-{k} chunks\n")
    hdr = f"{'condition':<20} {'fail%':>6} {'recall':>7} | " + " ".join(f"{c:>16}" for c in ["lookup fail%","multihop fail%","global fail%"])
    print(hdr); print("-" * len(hdr))
    summary = {}
    for name, r in results.items():
        fail = 100 * (1 - sum(1 for ok, _ in r["all"] if ok) / len(r["all"]))
        rec = 100 * (sum(x for _, x in r["all"]) / len(r["all"]))
        cats = []
        for cat in ["lookup", "multihop", "global"]:
            rr = r["bycat"].get(cat, [])
            cats.append(100 * (1 - sum(1 for ok, _ in rr if ok) / len(rr)) if rr else float("nan"))
        print(f"{name:<20} {fail:>5.1f} {rec:>6.1f}% | " + " ".join(f"{c:>16.1f}" for c in cats))
        summary[name] = {"fail_pct": round(fail, 1), "recall_pct": round(rec, 1),
                         "lookup_fail": round(cats[0], 1), "multihop_fail": round(cats[1], 1),
                         "global_fail": round(cats[2], 1)}
    json.dump({"summary": summary, "detail": detail}, open("results.json", "w"), indent=1)
    print("\nSaved results.json")

def ask(corpus, question, k=5):
    docs = load(corpus)
    model = TextEmbedding("BAAI/bge-small-en-v1.5")
    ix = Index(chunk_headings(docs), model)
    print(f"\nQ: {question}\n" + "=" * 60)
    for rank, i in enumerate(ix.hybrid(question, k), 1):
        c = ix.chunks[i]
        fm = docs[c["doc"]]["fm"]
        flag = " [DEPRECATED]" if fm.get("status") == "deprecated" else ""
        print(f"\n#{rank}  {c['doc']} > {c['loc']}{flag}")
        print("    " + c["text"][:220].replace("\n", " ") + ("…" if len(c["text"]) > 220 else ""))

if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "experiment": run_experiment(sys.argv[2], sys.argv[3])
    elif cmd == "ask": ask(sys.argv[2], sys.argv[3])
