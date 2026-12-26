# Cash-flow delivery benchmark

At 25,001 transactions, the cash-flow page using the finished report took 498 ms on the slow browser link. The same page on #51 took 1,420 ms. Both delivered the same graph, metrics, visible report text, and SVG labels. The compressed Next response shrank from 470,471 to 2,235 bytes. The fixture supplied five accounts and capped every service response at 1,000 rows.

Median milliseconds to a frame after the complete report committed, across five measured mounts after one warm-up per cell. Trial order alternated between variants. The slow browser link used 80 ms latency, 5 Mb/s down and 1.5 Mb/s up. The last column added Chromium's 4× CPU throttle.

| Transactions | Page | Loopback | Slow link | Slow link and 4× CPU |
| ---: | --- | ---: | ---: | ---: |
| 180 | #51 | 26 | 188 | 200 |
| 180 | Report action | 21 | 98 | 114 |
| 25,001 | #51 | 728 | 1,420 | 1,816 |
| 25,001 | Report action | 492 | 498 | 599 |

At 180 rows the encoded bodies totaled 5,967 and 1,899 bytes. At 25,001 rows both variants made 27 service requests, receiving 11,990,723 and 11,990,357 uncompressed JSON bytes. Median server time on the slow link was 32 and 20 ms at 180 rows, and 646 and 490 ms at 25,001 rows. These timings sum Next POST handler durations through response finish. The baseline serves two actions and their durations can overlap.

## Four large reports at once

Four independent browser contexts loaded the same synthetic owner on loopback. Each report had 25,001 transactions and 1,001 accounts, including archived accounts. The references used every account. The last account was unreferenced for this timing comparison, so both pages produced the complete expected output. A separate correctness case referenced the 1,001st archived account from an incoming transaction and a deduction.

| Per four-report batch | #51 | Report action |
| --- | ---: | ---: |
| Median elapsed | 2,532 ms | 1,753 ms |
| Range over five trials | 2,251–8,063 ms | 1,699–1,898 ms |
| Median sampled Next peak RSS | 504 MiB | 483 MiB |
| Highest sampled Next RSS | 569 MiB | 510 MiB |
| Service requests | 108 | 112 |

Both variants ran in one warm Next process, with a single in-memory PGlite service on the same machine. RSS includes shared runtime memory, retained heap and earlier trials. Ten-millisecond sampling can miss short peaks. Large reports still materialize all transactions on the server. CPU throttling approximates a slower browser. Hardware memory pressure, deployed service latency, Clerk, cold navigation, real PostgREST/RLS execution, concurrent ledger writes and a production serverless memory limit require separate measurement. The independent paged reads do not provide a database snapshot across writes.

## Correctness

The reference sends the complete synthetic input directly to the original #51 reducers, bypassing auth, service queries, paging, mapping and the action. The driver deep-compares the entire graph and every summary field, then compares rendered text and ordered SVG labels between pages. The fixtures include tied dates, partial spending, explicit and legacy reimbursements, grouped employers and expense categories, incomplete transfers, non-cash exclusions, investment accounts, deductions, foreign-owner rows, and records outside the period.

The driver also checks a paycheck with 1,008 deductions. It truncates a transaction continuation and an account continuation, drops a completed action, and truncates a Flight body after 48 bytes. Each fault must display the error with the prior complete report and period, then pass the full reference comparison after retry. The application suite covers an older retry resolving after a newer period, signed-out requests, account count changes and the public return shape.

## Reproduce

From this checkout with the base Git object available, use Node 23.11.0 (or compatible), npm, Python 3 and the matching Playwright Chromium.

```sh
npm ci
npm ci --prefix benchmarks/cash-flow/driver
benchmarks/cash-flow/driver/node_modules/.bin/playwright-core install chromium
benchmarks/cash-flow/reproduce.sh
```

The runner reads the committed base and candidate with Git, builds both pages in an isolated temporary Next app and prints the scratch path containing the raw measurements. It binds to loopback and replaces Clerk and Supabase configuration with a synthetic owner and a local HTTP adapter. The adapter validates query filters and executes SQL against PGlite. The shell omits app-wide styling and times the report after hydration. Set `SAMPLES`, `SIZES`, or an absolute `OUTPUT` path to customize a run. `BASE` can identify an updated #51 commit after integration, and `CANDIDATE` defaults to HEAD. The recorded run used an Apple M4, Chromium 145.0.7632.6, Next 16.0.10, Supabase JS 2.84.0 and PGlite 0.5.14. [Trial-level measurements](measurements.json)
