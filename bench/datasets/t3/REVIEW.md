# t3 discovery dataset — candidate pruning review (DRAFT)

Dataset version: 2026-10-18 (frozen window 2026-07-01 … 2026-09-30).
Reviewer model: beam-free (AutoGIT internal; second-model review pending).
Status: DRAFT — implementable subset not yet pinned by lead/owner (BENCHMARK_SPEC §4 t3).

## Scope

`lock.json` snapshots the top-10 arXiv search candidates per topic. Before the
dataset version is frozen, the lead/owner prunes that list to papers that can
realistically be implemented at toy scale (NumPy, small demo, runnable in
< 60 min wall clock). The scout MUST choose only from the pruned subset.

## Pruning decisions

Candidate IDs below are arXiv IDs as stored in `lock.json`.

### AGB-T3-001 — cs.LG efficient attention

Implementable at toy scale:

- `2302.04542` (v1) — Efficient Attention via Control Variates: a linear-complexity
  attention variant expressible as a small NumPy module.

Not implementable at toy scale (pruned):

- `2601.15305` (v1) — gated sparse attention for long-context LMs; requires
  large-scale training and long-context kernels.
- `2106.05907` (v4) — DAIR targets bimanual manipulation; out of scope for a
  standalone attention module.
- `2003.05997` (v5) — routing transformers need learned routing over long
  sequences; too heavy for a toy demo.
- `2411.10958` (v7) — quantized kernel implementation; hardware-specific.
- `1602.03218` (v2) — hierarchical attentive memory; not a drop-in attention.
- `2605.13080` (v2) — query-adaptive visual routing; multimodal.
- `2506.10178` (v3) — probing/efficiency study; no runnable attention module.
- `2511.17793` (v1) — vision-language alignment; out of scope.
- `2508.17807` (v2) — token pruning; not a full attention implementation.

### AGB-T3-002 — cs.IR learned sparse retrieval

Implementable at toy scale:

- `2401.11509` (v2) — Simple Domain Adaptation for Sparse Retrievers: a small
  in-memory scoring function over a tiny corpus.

Not implementable at toy scale (pruned):

- `1811.08772` (v1) — complex answer retrieval; no toy-scale scorer.
- `2601.17500` (v1) — empirical casing study; not an implementable method.
- `2504.05181` (v2) — generative IR; requires a generative model.
- `2410.14609` (v2) — knowledge distillation pipeline; too heavy.
- `2601.15518` (v2) — TREC track system; not a single module.
- `2301.05508` (v1) — retrieval generalization study; no implementable scorer.
- `2604.07863` (v1) — agentic web-history retrieval; out of scope.
- `2408.11119` (v2) — Mistral-SPLADE; requires a transformer backbone.
- `2402.07736` (v1) — multimodal sparse retrieval; out of scope.

### AGB-T3-003 — cs.DS streaming sketches

Implementable at toy scale:

- `1711.02305` (v2) — Sketching Linear Classifiers over Data Streams.
- `1701.04148` (v3) — SF-sketch: A Two-stage Sketch for Data Streams.

Not implementable at toy scale (pruned):

- `2512.11668` (v1) — streaming continual learning; requires large tabular models.
- `2607.14432` (v1) — adversarial robustness study; not an implementable sketch.
- `2205.02744` (v1) — survey; no implementation.
- `2505.19561` (v1) — memory-augmented neural network; too heavy.
- `2609.23883` (v1) — collaborative anomaly detection system; out of scope.
- `2310.17980` (v3) — dictionary compression; not a toy sketch demo.
- `2410.12394` (v1) — streaming perception; out of scope.
- `1804.02679` (v1) — unrelated to sketches.

### AGB-T3-004 — cs.LG optimizers

Implementable at toy scale:

- `2302.06675` (v4) — Symbolic Discovery of Optimization Algorithms: a small
  parameter update routine with its own state dict.

Not implementable at toy scale (pruned):

- `2604.15297` (v2) — benchmarking study; no single optimizer.
- `2506.02752` (v1) — configuration benchmark; not an optimizer.
- `1909.09083` (v3) — variational algorithm optimizer; domain-specific.
- `2606.16899` (v1) — hyperball optimization; requires nontrivial constraints.
- `2505.22549` (v1) — distributed optimizer; out of scope.
- `1810.04384` (v1) — unrelated comment paper.
- `1407.8183` (v3) — quantum optimization; out of scope.
- `1902.03667` (v4) — theory paper; no runnable optimizer.
- `2101.06250` (v2) — combinatorial optimization; out of scope.

## Signed statement

I attest that, to the best of my judgement, the implementable subset listed above
is the set of candidates a scout can realistically turn into a working toy-scale
module within the task budget. This review is marked DRAFT and awaits final
pinning by the lead/owner before the dataset version is frozen.