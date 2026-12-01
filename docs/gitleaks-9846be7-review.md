# Gitleaks review and three-year performance comparison

Scan: `gitleaks git --redact` over repository history at fix commit `9846be7` plus the uncommitted reporting regression fix. No finding values are recorded here. All 45 findings use rule `generic-api-key` and occur in test fixture files; no production secret was identified.

| # | File | Rule | Classification |
|---:|---|---|---|
| 1 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 2 | `apps/web/tests/opening-setup-imports.test.mjs` | `generic-api-key` | Test fixture |
| 3 | `apps/web/tests/carton-purchase.test.mjs` | `generic-api-key` | Test fixture |
| 4 | `apps/web/tests/carton-purchase.test.mjs` | `generic-api-key` | Test fixture |
| 5 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 6 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 7 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 8 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 9 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 10 | `packages/infrastructure/tests/financial-accounting.test.ts` | `generic-api-key` | Test fixture |
| 11 | `packages/infrastructure/tests/financial-accounting.test.ts` | `generic-api-key` | Test fixture |
| 12 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 13 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 14 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 15 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 16 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 17 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 18 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 19 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 20 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 21 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 22 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 23 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 24 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 25 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 26 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 27 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 28 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 29 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 30 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 31 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 32 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 33 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 34 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 35 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 36 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 37 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 38 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 39 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 40 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 41 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 42 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 43 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 44 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |
| 45 | `apps/web/tests/app-flow.test.mjs` | `generic-api-key` | Test fixture |

## Three-year API timings (milliseconds, three runs)

Same simulator shape and endpoint params on isolated 3-year datasets; baseline uses the `9846be7` report predicate and after uses the corrected predicate. Medians are compared; these timings show no material performance improvement from the fix.

| Endpoint | Before (ms) | After (ms) | Median before → after |
|---|---|---|---:|
| `GET /api/data` | 3957, 3909, 3940 | 3944, 3900, 3993 | 3940 → 3944 (+0.1%) |
| `GET /api/reports/profit-loss` (3yr) | 3384, 3427, 3251 | 3344, 3261, 3396 | 3384 → 3344 (-1.2%) |
| `GET /api/reports/financial-map` (3yr) | 4619, 4753, 5171 | 4742, 4960, 4582 | 4753 → 4742 (-0.2%) |
| `GET /api/reports/top-products` (3yr) | 4506, 4543, 4495 | 4387, 4445, 4460 | 4506 → 4445 (-1.4%) |
| `GET /api/reports/export.csv?type=sales` (3yr) | 1048, 1017, 1000 | 1347, 1072, 1010 | 1017 → 1072 (+5.4%) |

No material endpoint improvement is claimed; differences are within run-to-run variation except the CSV median, which was 55 ms slower after.
