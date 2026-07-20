# Knowledge evals with Corelore

Corelore treats your docs like code: write golden questions, and CI fails when a doc edit breaks an answer. There are two layers — a deterministic one that needs no API key, and an opt-in LLM-judged one.

## Layer 1 — deterministic (default, zero keys)

A golden question passes iff every doc in `cites` appears in the production top-k retrieval. No LLM, no flakiness.

```yaml
# evals/core.yaml
- q: Which table should I use for order data?
  cites: [tables/orders.md]
```

```bash
corelore eval ./docs                    # ✓/✗ per question; exit 1 on any failure
corelore eval ./docs --update-baseline  # commit evals/baseline.json so CI can diff
corelore eval ./docs --format github    # ::error annotations in GitHub Actions
```

## Bootstrap questions with an LLM (`eval init`)

Writing 25+ good questions by hand is tedious, so `eval init` drafts them from your docs — but **nothing becomes a live eval without your approval**.

```bash
corelore eval init ./docs --count 30          # NVIDIA NIM (free credits) by default
corelore eval init ./docs --llm ollama --llm-model llama3   # 100% local, nothing leaves your machine
corelore eval approve ./docs                  # review each candidate: [a]pprove [e]dit [c]hange-cites [s]kip
```

- Candidates land in `evals/candidates.yaml` and are **never** loaded as evals.
- Approval is one keypress per question — there is deliberately no bulk-approve.
- Approved questions go to `evals/synthetic.yaml` stamped `source: synthetic` with the model and date.
- A consent screen lists exactly which docs are sent, to where, before anything leaves your machine.

**Synthetic questions measure *regression*; hand-written questions measure *coverage*.** Both matter. A suite that is all synthetic-and-passing validates that nothing changed, not that your coverage is good.

## Layer 2 — Grounded Accuracy (opt-in, LLM-judged)

Deterministic eval checks *were the right docs found?* Grounded Accuracy goes further: *given those docs, is the answer correct and actually supported by them?* Add an `answer:` to a question to opt it in.

```yaml
- q: Which table should I use for order data?
  cites: [tables/orders.md]
  answer: Use tables/orders.md — it is the canonical source; orders_legacy is deprecated.
```

```bash
corelore eval ./docs --grounded                      # report-only
corelore eval ./docs --grounded --grounded-gate 90   # conscious CI gate
corelore eval ./docs --grounded --llm ollama --llm-model llama3   # local judge
```

An answerer LLM answers using **only** the retrieved chunks; a separate, blinded judge scores correctness and groundedness. Results are cached by content, so re-runs on an unchanged corpus make zero API calls and are byte-identical; a doc edit re-judges only the questions it touches. **Grounded results never gate CI unless you pass `--grounded-gate`** — flaky LLM gates get deleted, so it's off by default.

### Grounded Accuracy is a regression tripwire, not a certificate

With a competent judge over chunks that usually contain the answer, this number sits high and moves little. Treat it as *"did answer quality drift when I changed chunking/rerank/docs?"* — not as an absolute quality score. The deterministic cites metric remains the load-bearing claim.

## The public-claim floor

Before quoting a corelore accuracy number publicly (README badge, blog post):

1. **≥25 human-reviewed questions** (hand-written or approved synthetic). Below this, every report says so and `--badge` refuses to render.
2. For Grounded Accuracy, **audit the judge**: hand-check ≥20 judged answers and confirm ≥90% agreement with your own judgment. Record disagreements in `evals/audit.yaml`. A metric you haven't audited is decoration.

## Reproducibility (`corelore.lock`)

```bash
corelore lock ./docs                 # fingerprint corpus + models + eval files
corelore eval ./docs --check-lock    # warn if results aren't comparable to the lock
```

Unsigned — a comparability aid, not a trust boundary.
