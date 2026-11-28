# RetailOS — Developer Onboarding & Handover Guide

> **Purpose**: This guide provides any software engineer or technical contributor with everything needed to immediately understand, build, run, and extend RetailOS without architectural ambiguity.

---

## 1. High-Level Architecture & Layering

RetailOS follows **Clean Architecture** (Hexagonal / Ports & Adapters) with a strict unidirectional dependency graph:

```text
               ┌──────────────────────────────┐
               │         apps/desktop         │
               │           apps/web           │
               └──────────────┬───────────────┘
                              │
               ┌──────────────▼───────────────┐
               │    packages/infrastructure   │
               │ (SQLite, Kysely, Argon2, FS) │
               └──────────────┬───────────────┘
                              │
               ┌──────────────▼───────────────┐
               │     packages/application     │
               │ (Services, Ports, Use Cases) │
               └───────┬──────────────┬───────┘
                       │              │
      ┌────────────────▼─┐          ┌─▼────────────────┐
      │  packages/core   │          │ packages/shared  │
      │  (Pure Domain)   │          │  (DTOs, Schemas) │
      └──────────────────┘          └──────────────────┘
```

### Layer Responsibilities:
1. **`packages/core` (Pure Domain)**:
   - Business entities (`User`, `Tenant`, `Store`), Value Objects (`Money`), Domain Errors, and pure calculation algorithms (Banker's Rounding, Hamilton-Hare discount allocation, monthly expense daily amortization).
   - **Constraint**: Zero external runtime dependencies. Completely agnostic of databases, UI, and network.
2. **`packages/shared` (Contracts & DTOs)**:
   - Shared data transfer objects (DTOs) and Zod validation schemas used across backend and frontend boundaries.
3. **`packages/application` (Application Layer)**:
   - Coordinates use cases (`AuthService`, `TenantService`).
   - Defines interfaces/ports (`PasswordHasher`, `TokenService`, `TenantRepository`, `UnitOfWork`).
   - Carries security context via `ExecutionContext` (`tenantId`, `storeId`, `userId`, `roleId`, `permissions`).
4. **`packages/infrastructure` (Adapters & Persistence)**:
   - Database managers (`SqliteDatabaseManager`), Kysely table schemas, migrations, concrete repositories (`SqliteUserRepository`, `SqliteStoreRepository`), and security implementations (`Argon2PasswordHasher`, `CryptoTokenService`).
5. **`apps/desktop` & `apps/web` (Presentation & Packaging)**:
   - UI layers and native wrappers.

---

## 2. Development Setup & Workflow

### 2.1 Tooling & Environment
- **Node.js**: `>= 22.0.0` (Verified on Node v24.21.0).
- **Package Manager**: `pnpm` (v12).
- **Build Orchestrator**: `Turborepo` (v2).
- **SQLite Driver**: `better-sqlite3` 13 (compiled natively via `node-gyp`; version 13 is required for Node 24).

### 2.2 Standard Commands

```powershell
# 1. Install all dependencies across monorepo
pnpm install

# 2. Compile TypeScript across all packages in dependency order
pnpm run build

# 3. Typecheck all packages without emitting output
pnpm run typecheck

# 4. Execute all Vitest unit and integration test suites
pnpm run test

# 5. Run ESLint across workspace with strict financial and typing rules
pnpm run lint

# 6. Clean all build outputs and tsbuildinfo caches
pnpm run clean
```

---

## 3. Core Architectural Patterns (Cookbook)

### 3.1 How to Handle Money & Arithmetic
**NEVER use JavaScript numbers or floats for currency.**

```typescript
import { Money, Currencies } from '@retailos/core';

// Correct: Minor unit integer arithmetic
const price = Money.fromDecimal('19.99', Currencies.USD); // 1999n minor units
const quantity = 3n;
const total = price.multiply(quantity); // 5997n -> $59.97

// Adding money
const fee = Money.fromDecimal('2.50', Currencies.USD);
const grandTotal = total.add(fee); // 6247n -> $62.47

// Banker's Rounding for percentage calculations
const discountShare = total.multiply(0.15, 'HALF_EVEN'); // 15% discount
```

### 3.2 How to Author a Database Migration
All schema changes are versioned sequentially under `packages/infrastructure/src/database/migrations/`:

1. Create a new file: `003_your_migration_name.ts`:
```typescript
import type { Kysely } from 'kysely';
import { sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('your_table')
    .addColumn('id', 'text', (col) => col.primaryKey())
    .addColumn('tenant_id', 'text', (col) =>
      col.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('created_at', 'text', (col) => col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`))
    .execute();

  await db.schema
    .createIndex('idx_your_table_tenant')
    .on('your_table')
    .column('tenant_id')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('your_table').execute();
}
```

2. Register the migration in [`DatabaseMigrator`](file:///d:/Store%20Manager/packages/infrastructure/src/database/migrator.ts).
3. Update `RetailOSDatabase` interface in [`types.ts`](file:///d:/Store%20Manager/packages/infrastructure/src/database/types.ts).

### 3.3 How to Write a Tenant-Safe Repository
**EVERY database query MUST enforce tenant isolation.**

```typescript
export class SqliteSampleRepository {
  constructor(private readonly db: Kysely<RetailOSDatabase>) {}

  public async findById(ctx: ExecutionContext, id: string): Promise<Sample | null> {
    const row = await this.db
      .selectFrom('sample_table')
      .selectAll()
      .where('id', '=', id)
      .where('tenant_id', '=', ctx.tenantId) // MANDATORY TENANT SCOPING
      .executeTakeFirst();

    if (!row) return null;
    return mapToEntity(row);
  }

  public async save(ctx: ExecutionContext, entity: Sample): Promise<void> {
    // Defense in depth: Verify entity tenantId matches caller's context
    if (entity.tenantId !== ctx.tenantId) {
      throw new Error('TenantIsolationViolation: Tenant ID mismatch');
    }

    await this.db
      .insertInto('sample_table')
      .values({
        id: entity.id,
        tenant_id: entity.tenantId,
        // ...
      })
      .onConflict((oc) => oc.column('id').doUpdateSet({ /* ... */ }))
      .execute();
  }
}
```

### 3.4 How to Shut Down SQLite in Tests
`SqliteDatabaseManager.close()` is **async** because it destroys the Kysely driver pool (which owns the native `better-sqlite3` handle). Always await it, or the process may crash during teardown.

```typescript
let dbManager: SqliteDatabaseManager;

afterEach(async () => {
  await dbManager.close();
});
```

When tests or repositories read `BIGINT` columns, normalize the runtime value with `toBigInt` from `packages/infrastructure/src/database/values.ts`: `better-sqlite3` returns integers as JavaScript numbers even though Kysely types them as `bigint`.

---

## 4. Current State, Migrations (`001`–`037`), Chart of Accounts & Endpoints

All contributions must follow the lint, unit-test, integration-test, and merge
rules in [`docs/QUALITY_GATES.md`](QUALITY_GATES.md).

### 4.1 Chart of Accounts (`accountDefaults` in `accounting-journal.executor.ts`)

Missing accounts are auto-created idempotently per tenant on journal posting:

| Code | Account Name (Arabic) | Type | Normal Balance | Purpose |
|---|---|---|---|---|
| `1010` | درج النقدية | `ASSET` | `DEBIT` | POS cash drawer balance |
| `1015` | الخزينة | `ASSET` | `DEBIT` | Store safe / vault treasury |
| `1020` | البنك والتحصيل الإلكتروني | `ASSET` | `DEBIT` | Card / wallet / bank clearing |
| `1300` | المخزون | `ASSET` | `DEBIT` | Inventory valuation at WAC |
| `1390` | حساب تسوية التحويلات بين الفروع | `ASSET` | `DEBIT` | Inter-branch transfer clearing (nets to `0` across branches) |
| `2010` | مستحقات التجار | `LIABILITY` | `CREDIT` | Supplier payables & opening debt |
| `2020` | التزامات مستحقة | `LIABILITY` | `CREDIT` | Accrued liabilities (settled cash-basis) |
| `3010` | رأس المال والأرصدة الافتتاحية | `EQUITY` | `CREDIT` | Opening cash, inventory, and supplier debt equity offset |
| `4010` | إيرادات المبيعات | `REVENUE` | `CREDIT` | Net sales revenue (sales & customer returns) |
| `5010` | تكلفة البضاعة المباعة | `EXPENSE` | `DEBIT` | COGS at historical WAC snapshot |
| `5090` | فروق تكلفة المورد والمخزون | `EXPENSE` | `DEBIT` | Supplier return cost variance, damage, & stocktake adjustments |
| `6090` | مصروفات تشغيل عامة | `EXPENSE` | `DEBIT` | Direct daily expenses & cash-basis monthly obligation payments |
| `6095` | فروقات الصندوق | `EXPENSE` | `DEBIT` | Cash drawer shortage (`Dr 6095 / Cr 1010`) & overage (`Dr 1010 / Cr 6095`) on shift close |

### 4.2 Registered SQLite Migrations (`001`–`037`)

All 37 migrations in `packages/infrastructure/src/database/migrator.ts` (`packages/infrastructure/src/database/migrations/`):
- `001`–`006`: `001_initial_foundation`, `002_identity_sessions`, `003_catalog_inventory`, `004_pos_checkout`, `005_pos_checkout_ordering`, `006_tenant_relationship_guards`.
- `007`–`019`: `007_suppliers_purchases`, `008_product_service_kind`, `009_supplier_purchase_items`, `010_supplier_journal_idempotency`, `011_expense_idempotency`, `012_customer_returns`, `013_monthly_expense_safety`, `014_supplier_returns`, `015_employee_profiles`, `016_products_require_stock`, `017_product_variants_metadata`, `018_audit_logs`, `019_enterprise_accounting_and_indexes`.
- `020`–`029`: `020_attendance_schedule`, `021_stocktake_sessions`, `022_purchase_retail_pricing`, `023_business_timezone_shifts_sequences`, `024_stress_hardening_expenses_and_shifts`, `025_customer_return_exchange_flag`, `026_accounting_cash_basis_and_supplier_invoice_index`, `027_supplier_refunds`, `028_system_licensing`, `029_system_licensing_guard`.
- `030`–`037`: `030_editable_purchases_payments_expenses`, `031_password_reset_tokens`, `032_single_open_shift_per_store`, `033_shift_reconciliation_status`, `034_clock_reset_recovery`, `035_supplier_opening_debt`, `036_opening_debt_uniqueness`, `037_supplier_payments_purchase_index`.

### 4.3 Web Server API Endpoints (`apps/web/server.mjs`)

- **Bootstrap, Auth & Licensing**: `GET /api/bootstrap`, `GET /api/license/status`, `POST /api/license/activate`, `POST /api/license/reset-clock`, `POST /api/setup`, `POST /api/login`, `POST /api/logout`, `POST /api/account/password`, `POST /api/auth/vendor-password-reset`, `POST /api/internal/shutdown`.
- **Dashboard & Paged History**: `GET /api/data`, `GET /api/sales`, `GET /api/sales/:id`, `GET /api/sales/:id/receipt`, `GET /api/purchases`, `GET /api/journal-entries`, `GET /api/customer-returns`, `GET /api/expenses`, `GET /api/audit-logs`.
- **Reports & Exports**: `GET /api/reports/profit-loss`, `GET /api/reports/top-products`, `GET /api/reports/purchases`, `GET /api/reports/financial-map`, `GET /api/reports/trial-balance`, `GET /api/reports/growth-forecast`, `GET /api/reports/export.csv`.
- **Shifts & Attendance**: `GET /api/shifts/current`, `GET /api/shifts`, `GET /api/shifts/:id/sales`, `POST /api/shifts/start`, `POST /api/shifts/end`, `POST /api/attendance/check-in`, `GET /api/attendance/history`.
- **Users, Stores, Catalog & Inventory**: `POST /api/users`, `PATCH /api/users/:id`, `PATCH /api/users/shift-schedule`, `POST /api/stores`, `PATCH /api/stores/:id`, `POST /api/categories`, `PATCH /api/categories/:id`, `POST /api/products`, `GET /api/products/:id/image`, `PATCH /api/products/:id`, `DELETE /api/products/:id`, `DELETE /api/variants/:id`, `POST /api/inventory/transfer`, `POST /api/inventory/damage`, `POST /api/inventory/adjust`, `GET /api/inventory/opening-template.xlsx`, `POST /api/inventory/opening-import/preview`, `POST /api/inventory/opening-import/commit`, deprecated `410` `/api/inventory/receive*`.
- **Stocktake Sessions**: `GET /api/stocktakes`, `POST /api/stocktakes`, `GET /api/stocktakes/:id`, `GET /api/stocktakes/:id/export.csv`, `PATCH /api/stocktakes/:id/settings`, `PATCH /api/stocktakes/:id/lines`, `POST /api/stocktakes/:id/commit`, `POST /api/stocktakes/:id/cancel`.
- **POS, Suppliers, Expenses & Accounting**: `POST /api/checkout`, `GET /api/checkout/status/:idempotencyKey`, `POST /api/sales/:id/returns`, `POST /api/sales/:id/exchange`, `POST /api/suppliers`, `PATCH /api/suppliers/:id`, `PATCH /api/suppliers/:id/archive`, `POST /api/purchases`, `PATCH /api/purchases/:id`, `POST /api/purchases/:id/payments`, `PATCH/DELETE /api/purchases/:id/payments/:paymentId`, `POST /api/purchases/:id/returns`, `POST /api/suppliers/:id/refunds`, `POST /api/suppliers/opening-debt`, `PATCH /api/suppliers/opening-debt/:id`, `POST /api/expenses`, `PATCH/DELETE /api/expenses/:id`, `POST /api/recurring-expenses`, `PATCH /api/recurring-expenses/:id`, `POST /api/recurring-expenses/:id/actual`, `POST /api/monthly-expenses/:id/payments`, `POST /api/accounting/treasury-transfer`, `POST /api/accounting/shift-close`, `POST /api/accounting/periods/close`, `POST /api/accounting/opening-balances`.
- **Encrypted Backups & Restore**: `GET /api/backups/daily`, `GET /api/backups/daily/:filename`, `POST /api/backups/daily/key-export`, `POST /api/backups/daily/master-key`, `POST /api/backups/daily/run-now`, `POST /api/backups/settings`, `POST /api/backups/mirror/sync-now`, `POST /api/backups/daily/restore`, `POST /api/backups/export`, `POST /api/backups/restore`, `POST /api/dev/reset-operational-data`.

### 4.4 Historical Phase Summary (`0`–`8`)
  - **Phase 0–8 (All Core Architecture Phases Completed)**:
    - **Phase 0**: Architecture Blueprint v2.5 (`docs/architecture/retailos_architecture_blueprint.md`).
    - **Phase 1**: Monorepo, Strict TypeScript, `@retailos/core` Money VO, SQLite WAL manager, Initial Migrations.
    - **Phase 2**: Argon2id password hashing, SHA-256 session management, RBAC matrix, and multi-tenant isolation.
    - **Phase 3**: Universal catalog (categories, products, variants, JSON attributes), WAC inventory engine, tenant negative-stock policy, and DB-enforced append-only stock ledger.
    - **Phase 4**: POS Checkout, Fast Cart, ESC/POS receipt formatter, cash drawer & barcode scanner drivers, and Arabic RTL local store web app (`apps/web`).
    - **Phase 5**: Integrated double-entry accounting sub-ledger, supplier purchases/payments/returns, customer returns, direct & recurring monthly expenses, 3-tier cash treasury transfers (`1010` Drawer / `1015` Safe / `1020` Bank), inventory damage write-offs & stock adjustments, Z-Report shift closing, monthly (`YYYY-MM`) accounting period locking, and SQLite trigger-enforced immutable general ledger (`019_enterprise_accounting_and_indexes`).
    - **Phase 6**: AES-256-GCM encrypted SQLite online backups, 4-stage atomic restore & rollback recovery, dynamic migration validation (`001`–`019`), and `SqliteUnitOfWork`.
    - **Phase 7**: 8-Tier P&L & cash-flow reports, top products/suppliers analytics, UTF-8 BOM CSV exports (`sales`, `inventory`, `accounting`, `audit`) with formula-injection sanitization, and SHA-256 hash-chained tamper-evident `audit_logs`.
    - **Phase 8**: `SqliteOutboxRepository` & `OutboxSyncWorker` CDC synchronization, `DesktopHostSupervisor` & context-isolated IPC security policy (`apps/desktop`), and 76/76 automated unit, integration, and E2E tests passing.
