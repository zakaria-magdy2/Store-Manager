# RetailOS — Project Context & Master State

---

## 1. Executive Overview & Product Vision
**رَفّ (RetailOS)** is an enterprise-grade, offline-capable retail management system. The product brand belongs to the vendor; each customer deployment receives its own company/store configuration and database. End users do not create a company or enter company codes in the app.

The system supports:
- **Desktop (Electron, planned)** and a local-first **Web operations app**.
- **Per-company deployment** on SQLite (WAL mode), with no shared database between customer companies.
- **Multi-store** hierarchy within each company's installation, with strict store and record scoping.
- Fast, keyboard- and barcode-optimized **Point of Sale (POS)**.
- **Universal product catalog** with dynamic attributes (industry-agnostic).
- **Weighted Average Cost (WAC)** inventory valuation with immutable historical snapshots.
- **Sub-ledger double-entry accounting** with 3-tier cash management (Drawer, Safe, Bank).
- Comprehensive **Sales & Operating Profit reporting** with **upfront monthly recurring expense entry**, daily presentation-layer amortization, non-fabricated missing-value alerts, and decoupled cash flow.
- Zero-corruption **backup and disaster recovery** with automated failure rollback.

---

## 2. Current Project State
- **Completed Through**: Core Phases 1–8 + Pre-Pilot & Post-Audit Hardening (Migrations `001` through `037`), including Foundation, Identity & RBAC, Universal Catalog & WAC Inventory (`items`, `variants`, carton presets), POS Checkout & Returns/Exchanges, Cash-Basis Expenses & Double-Entry Sub-Ledger (`1010`–`6095`), Shift & Z-Report Reconciliation (single-open-shift per store + unified `6095` `فروقات الصندوق` posting), Blind/Standard Stocktake Sessions, Supplier Opening Debt & Refunds, Offline Ed25519 Licensing + Clock/Password Recovery, `RFBK2` Compressed Encrypted Backup/Restore & Security Hardening, Financial Map / Trial Balance / P&L / Growth Forecast / Audit Logging, and Electron Desktop Shell (`apps/desktop` packaged via NSIS as `Raff-Setup`).
- **Current Phase**: **Post-Audit Hardening Completed on `main` (37 SQLite migrations).**
- **Workspace Directory**: `d:\Store Manager`
- **Application Code Status**: Domain, identity, catalog, inventory, POS services, `SqliteUnitOfWork`, `SqliteAuditLogRepository` (SHA-256 hash-chained audit trail), `SqliteOutboxRepository` + `OutboxSyncWorker`, `DesktopHostSupervisor` + `createDesktopWindowSecurityPolicy` (`apps/desktop`), and **37 SQLite migrations (`001_initial_foundation` through `037_supplier_payments_purchase_index`)** are implemented; `apps/web` runs an Arabic RTL UI and authenticated SQLite API (`GET /api/bootstrap`, `/api/data`, `/api/sales`, `/api/purchases`, `/api/journal-entries`, `/api/customer-returns`, `/api/expenses`, `/api/shifts/*`, `/api/stocktakes/*`, `/api/accounting/*`, `/api/suppliers/*`, `/api/backups/*`, `/api/reports/*`, `/api/audit-logs`, `/api/attendance/*`, `/api/inventory/*`, `/api/license/*`). Shift variance posting is unified across `POST /api/shifts/end` and `POST /api/accounting/shift-close` using shift-scoped key `shift-close:<shiftId>` onto dedicated account `6095` (`فروقات الصندوق`), and support WhatsApp config is centralized in `apps/web/public/support-config.mjs` (configurable via `RETAILOS_SUPPORT_WHATSAPP`).
- **Architecture Blueprint Status**: **v2.5 Approved** (with cash-basis monthly expense settlement via migration `026`).
- **Test Suite Status**: Verified via un-cached `pnpm exec turbo run test --concurrency=1 --force` across `@retailos/core`, `@retailos/application`, `@retailos/infrastructure`, `@retailos/desktop`, and `@retailos/web`, plus Playwright Chromium RTL E2E tests (`apps/web/tests/e2e-browser.spec.mjs`).
- **Linter Status**: ESLint flat config with strict financial safety (`BigInt`-only monetary rules) and type-checked rules passing with `0` warnings and `0` errors.
- **Compiler Status**: Strict TypeScript (`NodeNext`, zero implicit `any`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`) passing across all `typecheck` and `build` tasks with zero warnings.
- **Security Baseline**: [`docs/SECURITY_POLICY.md`](docs/SECURITY_POLICY.md) uses OWASP ASVS 5.0.0 as an engineering verification guide. Server enforces loopback-only binding (`127.0.0.1`), `requireSameOrigin` CSRF checks, strict CSP including `form-action 'self'`, Argon2id password hashing, SHA-256 session tokens, persistent SQLite auth throttling (`auth_rate_limits`), pre-restore trigger allowlist (`sqlite-backup.service.ts`), and CodeQL + `pnpm audit --prod` (`0` prod vulnerabilities).

---

## 3. Approved Architecture Decisions (ADR Summary)

| ID | Title | Approved Decision | Rationale |
| :---: | :--- | :--- | :--- |
| **ADR-001** | Monorepo Tooling | **pnpm Workspaces + Turborepo** | Maximum speed, strict symlinked boundaries, and cached builds. |
| **ADR-002** | Database Query Builder | **Kysely (Type-safe SQL)** | Zero-overhead, dialect-agnostic (SQLite & PostgreSQL), no heavy binaries in Electron. |
| **ADR-003** | Monetary Precision | **Currency-Aware `BIGINT` Minor Units** | Eliminates floating-point rounding errors; dynamically supports 0, 2, and 3-decimal currencies. |
| **ADR-004** | Inventory Valuation | **Weighted Average Cost (WAC)** | Compliant with GAAP/IFRS; paired with immutable `unit_cost_snapshot` on every sale item. |
| **ADR-005** | Multi-Store Inventory Scope | **Partitioned Store Inventories** | Each store maintains independent stock levels; prevents overselling during offline partitions. |
| **ADR-006** | Accounting Depth | **Integrated Double-Entry Sub-Ledger** | Guarantees balanced transactions ($\sum \text{Debits} = \sum \text{Credits}$), auditability, and immutability. |
| **ADR-007** | Backup & Recovery | **SQLite Online Backup API + 4-Stage Atomic Swap & Rollback** | Safe WAL checkpoints, same-filesystem staging, crash recovery marker file. |
| **ADR-008** | Revenue Presentation | **Net Revenue Method (Default Accounting) with 8-Tier Daily Report** | General ledger records net revenue; user reports explicitly show Gross Sales, Discounts/Returns, Net Sales, and Expenses. |
| **ADR-009** | Negative Stock Policy | **Strict Prohibition by default** | Prevents inventory drift; configurable per-tenant toggle retained for explicit future overrides. |
| **ADR-010** | Value Added Tax (VAT) | **Excluded from Current Scope** | RetailOS currently operates without VAT calculations or VAT accounts; keeps reporting focused. |
| **ADR-011** | Upfront Monthly Expense Entry | **Upfront Monthly Entry + Reporting Amortization + Zero Inventions** | User confirms actuals at beginning of month; single monthly ledger accrual; dynamic daily reporting; missing values yield $0 + warning banner. |
| **ADR-012** | Product Attributes & Quantities | **JSON `attributes_json` on variants + integer `BIGINT` quantities** | Industry-agnostic catalog without schema churn; exact stock arithmetic with no fractional-unit drift. |
| **ADR-013** | Inventory Ledger Immutability & WAC Rounding | **DB-enforced append-only `stock_movements` + Half-Even WAC division** | Corrections must be compensating entries; cost valuation never loses or invents minor units. |
| **ADR-014** | Company Deployment Boundary | **Separate installation and database per company** | Removes shared-customer-database isolation as a deployment dependency; internal company scope remains a defense-in-depth data integrity boundary. |
| **ADR-015** | Product Brand and Customer Provisioning | **Vendor-owned product brand; company identity comes from deployment configuration** | End users manage their shop and do not create companies or enter deployment codes in the UI. |

---

## 4. Approved Financial Reporting & Operating Expenses Rules (v2.5)

### 4.1 Daily Sales & Operating Profit Report (8-Tier Breakdown)
The primary performance report defaults to **TODAY** and displays the exact progression:
1. **Gross Sales**: Sum of all line item list prices before discounts or returns.
2. **Discounts and Returns**: Sum of cart discounts, line item discounts, and sales refunds.
3. **Net Sales**: Gross Sales minus Discounts and Returns.
4. **Cost of Goods Sold (COGS)**: Historical unit cost snapshot multiplied by quantity sold (net of restocked returns).
5. **Gross Profit**: Net Sales minus COGS.
6. **Direct Daily Operating Expenses**: Spontaneous one-off daily expenses incurred on that specific day (cleaning, hospitality, tips).
7. **Daily Amortized Share of Monthly Recurring Expenses**: Proportional daily share of confirmed monthly commitments:
   $$\text{Daily Share} = \sum \left( \left\lfloor \frac{\text{Monthly Confirmed Amount}}{\text{Days In Current Month}} \right\rfloor + \text{Remainder Allocation} \right)$$
8. **Operating Profit**: Gross Profit minus Direct Daily Expenses minus Daily Amortized Recurring Expenses.

#### Decoupled Cash Flow Panel (Shown Separately Below P&L):
- **Cash from Sales** (POS Drawer)
- **Electronic/Card Inflows** (Bank)
- **Cash Outflow for Direct Daily Expenses** (Drawer/Safe)
- **Cash Outflow for Monthly Obligations Settled Today** (Safe/Bank)
- **Pending Unpaid Due Obligations** (Accrued Liabilities)

### 4.2 Upfront Entry, Missing Values & Anti-Double-Counting Mechanics
- **Upfront Entry at Beginning of Month**: The user enters and confirms the actual monthly amount for each recurring template at month start.
- **Single Ledger Accrual**: Exactly **one** journal entry is posted per month for each recurring expense (`Debit 60xx Expense / Credit 2020 Accrued Liabilities`).
- **Zero Fictitious Data**: If a month begins and an expense has not yet been entered, daily share calculates as **$0.00** and a prominent dashboard/report notice is displayed:
  `[ACTION REQUIRED: Monthly expense for <Template> has not been entered for <Month>. Click to input actuals.]`
- **Closed Period Lock**: Past closed accounting periods remain **strictly immutable**.
- **Payment Invariant (No Double-Counting)**: Settling a monthly bill is a balance sheet movement (`Debit 2020 Accrued Liabilities / Credit Cash or Bank`); it is never deducted as an operating expense on the payment date.
- **Reporting Hierarchy**:
  - *Daily*: Direct Daily $+$ Daily Amortized Share.
  - *Custom Range*: Direct Daily in range $+$ Amortized Share for days in range.
  - *Full Month*: Direct Daily in month $+$ Confirmed Monthly Actual (deducted once).
  - *Year*: Direct Daily in year $+$ Sum of 12 Confirmed Monthly Actuals.

---

## 5. Scope & Progress Tracking

| Phase | Description | Status | Verification Gate |
| :---: | :--- | :---: | :--- |
| **Phase 0** | Architecture Analysis, Threat Modeling & Blueprint | **COMPLETED** | Blueprint v2.5 approved, ADRs logged. |
| **Phase 1** | Project Foundation (Monorepo, TS, Core Domain, DB Abstraction) | **COMPLETED** | Strict TS build (0 errors), Vitest (11/11 pass), Money VO verified, Kysely SQLite migrations work. |
| **Phase 2** | Identity, RBAC, Company Scope & Store Assignment | **COMPLETED** | Argon2id, session tokens, company scoping, store isolation, identity integration tests pass. |
| **Phase 3** | Product Catalog, Dynamic Attributes & WAC Inventory | **COMPLETED** | Migration 003, JSON variant attributes, WAC engine, append-only ledger triggers, atomic transfers, 42/42 tests pass. |
| **Phase 4** | POS Checkout, Local Operations UI & Peripheral Drivers | **COMPLETED** | SQLite-backed POS, WAC snapshots, ESC/POS receipts, cash drawer & barcode wedge drivers verified. |
| **Phase 5** | Financial Accounting, Purchasing, Expenses & Returns | **COMPLETED** | Supplier invoices/payments/returns, customer returns, direct & recurring monthly expenses, and 8-tier P&L verified with SQLite integration tests. |
| **Phase 6** | Backup, Disaster Recovery & Security Hardening | **COMPLETED** | AES-256-GCM backups, 4-stage atomic swap & rollback recovery, dynamic migration validation (`014`–`018`) verified. |
| **Phase 7** | Dashboards, Analytics & Audit Logging | **COMPLETED** | Custom date-range P&L & cash-flow analytics, cashier redaction, and SHA-256 hash-chained immutable `audit_logs` (`018_audit_logs`) verified. |
| **Phase 8** | Electron Desktop Host Supervisor, Outbox Sync & Web Deployment | **COMPLETED** | `SqliteOutboxRepository`, `OutboxSyncWorker`, `DesktopHostSupervisor`, context-isolated IPC whitelist, and production builds passing with 0 warnings. |

---

## 6. Exact Stopping Point & Next Step
- **Current Stopping Point**: Migrations `001` through `037` are registered and verified; `accountDefaults` includes all 13 ledger accounts (`1010`, `1015`, `1020`, `1300`, `1390`, `2010`, `2020`, `3010`, `4010`, `5010`, `5090`, `6090`, `6095`); shift variance is unified on account `6095` (`فروقات الصندوق`) with `shift-close:<shiftId>` idempotency across `/api/shifts/end` and `/api/accounting/shift-close`; CSP includes `form-action 'self'`; and support contact config is centralized in `apps/web/public/support-config.mjs`.
- **Verification**: Full un-cached `pnpm exec turbo run build --force`, `lint --force`, `typecheck --force`, `test --concurrency=1 --force`, and Playwright Chromium `test:e2e` are green.
