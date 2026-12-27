# Cash-flow delivery benchmark

In the original stacked comparison at `32bc22b`, the finished 25,001-transaction report took 422 ms on the slow browser link. The same page on #51 took 1,371 ms. Both delivered the same graph, metrics, visible report text, and SVG labels. The compressed Next response shrank from 470,477 to 2,235 bytes. The fixture supplied five accounts and capped every service response at 1,000 rows.

Median milliseconds to a frame after the complete report committed, across five measured mounts after one warm-up per cell. Trial order alternated between variants. The slow browser link used 80 ms latency, 5 Mb/s down and 1.5 Mb/s up. The last column added Chromium's 4× CPU throttle.

| Transactions | Page | Loopback | Slow link | Slow link and 4× CPU |
| ---: | --- | ---: | ---: | ---: |
| 180 | #51 | 15 | 196 | 189 |
| 180 | Report action | 14 | 101 | 101 |
| 25,001 | #51 | 627 | 1,371 | 1,608 |
| 25,001 | Report action | 416 | 422 | 450 |

At 180 rows the encoded bodies totaled 5,973 and 1,899 bytes. At 25,001 rows both variants made 27 service requests, receiving 11,990,723 and 11,990,357 uncompressed JSON bytes. Median server time on the slow link was 30 and 18 ms at 180 rows, and 552 and 415 ms at 25,001 rows. These timings sum Next POST handler durations through response finish. The baseline serves two actions and their durations can overlap.

## Four large reports at once

Four independent browser contexts loaded the same synthetic owner on loopback. Each report had 25,001 transactions and 1,001 accounts, including archived accounts. The references used every account. The last account was unreferenced for this timing comparison, so both pages produced the complete expected output. A separate correctness case referenced the 1,001st archived account from an incoming transaction and a deduction.

| Per four-report batch | #51 | Report action |
| --- | ---: | ---: |
| Median elapsed | 2,020 ms | 1,559 ms |
| Range over five trials | 2,002–2,053 ms | 1,528–1,593 ms |
| Median sampled Next peak RSS | 511 MiB | 463 MiB |
| Highest sampled Next RSS | 531 MiB | 522 MiB |
| Service requests | 108 | 112 |

Both variants ran in one warm Next process, with a single in-memory PGlite service on the same machine. RSS includes shared runtime memory, retained heap and earlier trials. Ten-millisecond sampling can miss short peaks. Large reports still materialize all transactions on the server. CPU throttling approximates a slower browser. Hardware memory pressure, deployed service latency, Clerk, cold navigation, real PostgREST/RLS execution, concurrent ledger writes and a production serverless memory limit require separate measurement. The independent paged reads do not provide a database snapshot across writes.

## Fresh-process memory comparison

The report keeps the fields its reducers use and skips the full ledger object with its three date objects, notes, owner and tracking metadata. #51's existing action and this report use the same query and deduction pagination loop with different row mappers. The full action retains its original transaction shape.

Each variant ran in its own fresh production Next process per trial. Four hydrated browser contexts shared one owner. A 180-row warm-up loaded the action code before collection of the starting memory values. Each measured batch then read 25,001 transactions and 1,001 accounts per report. The single-batch experiment used all six variant orderings. The repeated-load experiment used three trials with five successive batches per process and normal automatic GC between batches. The driver deep-compared every graph, metric, rendered text and SVG label and observed at least four overlapping action requests in every process.

| Median MiB per Next process | #51 | Original #82 | Compact #82 |
| --- | ---: | ---: | ---: |
| RSS before large reports | 115 | 122 | 122 |
| Peak RSS, one batch | 348 | 214 | 174 |
| Post-GC RSS, one batch | 308 | 212 | 172 |
| Post-GC JS heap used, one batch | 24.4 | 24.3 | 24.1 |
| Peak RSS, five successive batches | 491 | 236 | 194 |
| Post-GC RSS, five batches | 356 | 231 | 189 |
| Post-GC JS heap used, five batches | 27.1 | 26.2 | 25.8 |

Peak uses Node's OS-reported lifetime high-water RSS. Before and after snapshots use three full V8 collections across event-loop turns, enabled only in the benchmark worker. The driver, Chromium and the PGlite service run outside that worker. RSS includes resident memory outside the live JS heap.

Removing the unused fields saved 40 MiB of peak memory per paired four-report trial against the original #82 (38–44 MiB across six). Both #82 variants received exactly 48,422,808 service bytes over 112 requests per batch. The highest compact-process peak across the repeated-load trials was 205 MiB. The mixed-process benchmark above still sampled 522 MiB during a compact batch after serving both routes. Peak memory depends on workload history, allocator behavior, period size and concurrency. The change reduces the retained per-row payload, but the action still holds one input row per transaction through both reductions. These experiments do not establish a production memory ceiling. [Paired process measurements](memory-measurements.json)

## Main integration

The independently mergeable report includes the complete reader from #51 and uses main’s graph, transfer rules, and reusable currency formatters. The integration harness renders the two-action #51 page with main’s original graph and compares it with the one-action page. The reference graph, summary and formatting source are pinned to main at `c558b79`. The three-way memory harness uses the candidate graph and layout for the full-row control so all variants compute the same report. The tables above describe the original stacked revisions.

## Correctness

The reference sends the complete synthetic input directly to main’s original reducers, bypassing auth, service queries, paging, mapping and the action. The driver deep-compares the entire graph and every summary field, then compares rendered text and ordered SVG labels between pages. The fixtures include tied dates, partial spending, explicit and legacy reimbursements, grouped employers and expense categories, incomplete transfers, non-cash exclusions, investment accounts, deductions, foreign-owner rows, and records outside the period.

The driver also checks a paycheck with 1,008 deductions. It truncates transaction, deduction, and account continuations, drops a completed action, and truncates a Flight body after 48 bytes. Each fault must display the error with the prior complete report and period, then pass the full reference comparison after retry. The application suite covers an older retry resolving after a newer period, signed-out requests, account count changes and the public return shape.

## Reproduce

From this checkout with the base Git object available, use Node 23.11.0 (or compatible), npm, Python 3 and the matching Playwright Chromium.

```sh
npm ci
npm ci --prefix benchmarks/cash-flow/driver
benchmarks/cash-flow/driver/node_modules/.bin/playwright-core install chromium
benchmarks/cash-flow/reproduce.sh
MEMORY=1 benchmarks/cash-flow/reproduce.sh
MEMORY=1 SAMPLES=3 BATCHES=5 benchmarks/cash-flow/reproduce.sh
```

The runner reads the committed base and candidate with Git, builds both pages in an isolated temporary Next app and prints the scratch path containing the raw measurements. It binds to loopback and replaces Clerk and Supabase configuration with a synthetic owner and a local HTTP adapter. The adapter validates query filters and executes SQL against PGlite. The shell omits app-wide styling and times the report after hydration. Set `SAMPLES`, `SIZES`, or an absolute `OUTPUT` path to customize a run. `BASE` defaults to the #51 two-action page and `CANDIDATE` defaults to HEAD. The recorded run used an Apple M4, Chromium 145.0.7632.6, Next 16.0.10, Supabase JS 2.84.0 and PGlite 0.5.14. [Trial-level measurements](measurements.json)
