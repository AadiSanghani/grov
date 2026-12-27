# Trip list summaries

The original list action at `f329770` returned $10,000 for 2,500 linked $10 expenses. Replaying the network-waterfalls fixture before editing reproduced its three GETs and 235,209 compact JSON response bytes. At 2 ms and 40 ms injected delay per request, median elapsed time was 9 ms and 128 ms. Lifting the cap returned the full $25,000 in 590,709 bytes, 13 ms and 135 ms. Dropping the third response rejected the action in both cases.

## Complete results with SQL execution

A loopback HTTP fixture ran each checkout's list action and locked Supabase SDK against the same local PGlite database. The fixture translated each reader's requests to SQL, including ownership, RLS, counts, limits and joins. The grouped reader executed its migration function. This fixture includes the two nullable timestamps on trip rows, adding 144 bytes to the original four-trip response. The original reader received an elevated limit and HTTP header allowance to establish a complete reference. The joined and grouped readers ran with the standard 1,000-row cap.

| Trips / linked expenses | Complete reader | Requests | Response bytes | Median at 2 ms | Median at 40 ms | Process CPU at 40 ms |
|---|---|---:|---:|---:|---:|---:|
| 4 / 24 | Original, uncapped | 3 | 6,141 | 12 ms | 128 ms | 7 ms |
| 4 / 24 | Paginated join | 2 | 6,212 | 8 ms | 85 ms | 4 ms |
| 4 / 24 | Grouped SQL | 1 | 845 | 4 ms | 43 ms | 3 ms |
| 4 / 2,500 | Original, uncapped | 3 | 590,853 | 27 ms | 144 ms | 26 ms |
| 4 / 2,500 | Paginated join | 5 | 598,356 | 38 ms | 228 ms | 29 ms |
| 4 / 2,500 | Grouped SQL | 1 | 861 | 10 ms | 46 ms | 5 ms |
| 1,201 / 25,000 | Paginated join | 44 | 6,253,944 | 441 ms | 2,200 ms | 518 ms |
| 1,201 / 25,000 | Grouped SQL | 1 | 260,806 | 40 ms | 77 ms | 37 ms |

Every successful run checked all four metrics and the trip ordering. Each reader rejected a connection dropped halfway through its first response body. Byte counts cover uncompressed compact JSON sent by the fixture. Times are medians of five runs after two warmups. Process CPU includes the action, SDK, HTTP fixture, database and output checks in one Node process. The fixture models request delay without bandwidth throttling. Production PostgreSQL, PostgREST, Clerk and browser rendering can have different costs.

Run `node research/trip-list-summaries.mjs <checkout> <expense-count> <trip-count> <row-cap>` from the grouped checkout with dependencies installed. Select the old checkout with cap 10000 for the complete original. Select the published PR #41 checkout at `345ac5905b5ad8082eb310ea1a00c8bc79311d24` with cap 1000 for the paginated reader. Select the grouped checkout with cap 1000 for the new reader.

## Compatibility under concurrent edits

A second fixture used PostgreSQL 17.8, PostgREST 13.0.4, a 1,000-row limit and the published #41 action. Each of 25,000 expenses had exactly one link across 1,201 trips. After the first linked-expense response, an atomic update moved one $10 expense from trip 1 to trip 201, on the next trip page. The single edit preserved the account’s $250,000 spend.

| Read | Trips | Expenses counted | Total |
|---|---:|---:|---:|
| #41 before the edit | 1,201 | 25,000 | $250,000 |
| #41 spanning the edit | 1,201 | 25,001 | $250,010 |
| #41 on retry | 1,201 | 25,000 | $250,000 |
| Grouped read after cache reload | 1,201 | 25,000 | $250,000 |

The paginated reader combines snapshots taken by separate HTTP requests. Even an authenticated HTTP 404 naming exactly `public.get_trip_list_summaries` with code `PGRST202` cannot make that fallback consistent during edits. The grouped action therefore surfaces the error and allows a fresh retry. To reproduce the relink on PGlite, run `RELINK_DURING_READ=1 node research/trip-list-summaries.mjs <pr-41-checkout> 25000 1201 1000`.

On the first action call in a fresh PGlite process at 40 ms of injected delay, the large fixture took 2,201 ms for #41 and 101 ms for the grouped read. The database had just been seeded. These are single first-call observations. The harness also interrupts a response mid-body and verifies every metric on the next call.

## Rollout and limits

Apply `20261226125419_trip_list_summaries.sql` first. It grants the authenticated role access to a read-only, invoker-rights function and sends `NOTIFY pgrst, 'reload schema'` on commit. Verify an authenticated call through the Data API succeeds before deploying the server action. If cache notifications are disabled, refresh the Data API schema cache through the deployment environment first. The current main application can continue reading while the additive migration rolls out.

On native PostgREST the new action received `PGRST202` before installation and again with the function installed but absent from the schema cache. Following cache reload, one response returned all 1,201 trips, 25,000 linked expenses and $250,000. Dropping and reapplying the published migration also restored the list through its own cache notification. Anonymous access returned HTTP 401. Revoking execute produced HTTP 403 (`42501`), and restoring the grant allowed a complete retry. The trips page offers **Try again** and retains the last successful totals when a refresh fails.

The action requests an exact count of the single scalar SQL result. PostgREST returns `Content-Range: 0-0/1` for both populated and empty trip arrays. This distinguishes a valid empty list from the SDK's normalization of an HTTP 404 with an array body. A proxy stripping that header or an invalid summary row causes a visible read error.

Removing the function while a cache still advertises it can return PostgreSQL error `42883`. The new action also propagates that error. To roll back, deploy the preceding main application first and leave the function installed while grouped readers drain. If removing the database change, use a follow-up migration containing `drop function public.get_trip_list_summaries();`. Reinstall the function and verify its cache entry before rolling forward again.

The grouped query matches the Clerk subject to the trip owner and requires the same owner on each join. Each read has a single database snapshot. PostgreSQL still aggregates every linked expense and materializes one summary per trip, so database work and response memory grow with account size. A statement timeout or transport failure rejects the list. Spending follows the existing linked outgoing transaction and split rules, including the existing nominal sum across currencies.
