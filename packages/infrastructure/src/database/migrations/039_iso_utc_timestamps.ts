import type { Kysely } from 'kysely';
import { sql } from 'kysely';

const NAIVE_UTC_SECOND =
  '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]';
const NAIVE_UTC_MS =
  '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]';

async function normalizeNaiveUtcColumn(
  db: Kysely<unknown>,
  table: string,
  column: string,
): Promise<void> {
  await sql`
    UPDATE ${sql.raw(table)}
    SET ${sql.raw(column)} = replace(${sql.raw(column)}, ' ', 'T') || 'Z'
    WHERE (
      ${sql.raw(column)} GLOB ${NAIVE_UTC_SECOND}
      OR ${sql.raw(column)} GLOB ${NAIVE_UTC_MS}
    );
  `.execute(db);
}

/**
 * Migration 039:
 * Converts existing naive UTC timestamps ('YYYY-MM-DD HH:MM:SS[.SSS]' written by SQLite's
 * legacy `datetime('now')` / `CURRENT_TIMESTAMP` defaults) to ISO-8601 UTC with trailing `Z`
 * across all tables carrying those defaults:
 *   - 007_suppliers_purchases: suppliers.created_at, supplier_purchases.created_at, supplier_payments.created_at
 *   - 009_supplier_purchase_items: supplier_purchase_items.created_at
 *   - 023_business_timezone_shifts_sequences: cashier_shifts.created_at, cashier_shifts.updated_at
 *   - 027_supplier_refunds: supplier_refunds.created_at
 *
 * Guarded by strict GLOB patterns so already-ISO values are untouched and the migration is idempotent.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // 1. suppliers (007) — no immutability trigger
  await normalizeNaiveUtcColumn(db, 'suppliers', 'created_at');

  // 2. supplier_purchases (007) — trg_supplier_purchases_locked_financials permits created_at normalization
  await normalizeNaiveUtcColumn(db, 'supplier_purchases', 'created_at');

  // 3. supplier_payments (007) — temporarily lift locked-identity trigger so voided rows normalize too
  await sql`DROP TRIGGER IF EXISTS trg_supplier_payments_locked_identity;`.execute(db);
  await sql`DROP TRIGGER IF EXISTS trg_supplier_payments_no_update;`.execute(db);
  try {
    await normalizeNaiveUtcColumn(db, 'supplier_payments', 'created_at');
  } finally {
    await sql`
      CREATE TRIGGER trg_supplier_payments_locked_identity
      BEFORE UPDATE ON supplier_payments
      WHEN
        OLD.deleted_at IS NOT NULL OR
        NEW.id != OLD.id OR
        NEW.tenant_id != OLD.tenant_id OR
        NEW.supplier_id != OLD.supplier_id OR
        NEW.purchase_id != OLD.purchase_id OR
        NEW.currency != OLD.currency OR
        NEW.idempotency_key != OLD.idempotency_key OR
        NEW.created_by_user_id != OLD.created_by_user_id
      BEGIN
        SELECT RAISE(ABORT, 'Identity or voided fields on supplier_payments are append-only');
      END;
    `.execute(db);
  }

  // 4. supplier_purchase_items (009) — temporarily lift append-only update trigger
  await sql`DROP TRIGGER IF EXISTS trg_supplier_purchase_items_no_update;`.execute(db);
  try {
    await normalizeNaiveUtcColumn(db, 'supplier_purchase_items', 'created_at');
  } finally {
    await sql`
      CREATE TRIGGER trg_supplier_purchase_items_no_update
      BEFORE UPDATE ON supplier_purchase_items
      BEGIN
        SELECT RAISE(ABORT, 'Supplier purchase history is append-only');
      END;
    `.execute(db);
  }

  // 5. cashier_shifts (023) — no update-blocking trigger
  await normalizeNaiveUtcColumn(db, 'cashier_shifts', 'created_at');
  await normalizeNaiveUtcColumn(db, 'cashier_shifts', 'updated_at');

  // 6. supplier_refunds (027) — temporarily lift append-only update trigger
  await sql`DROP TRIGGER IF EXISTS trg_supplier_refunds_no_update;`.execute(db);
  try {
    await normalizeNaiveUtcColumn(db, 'supplier_refunds', 'created_at');
  } finally {
    await sql`
      CREATE TRIGGER trg_supplier_refunds_no_update
      BEFORE UPDATE ON supplier_refunds
      BEGIN
        SELECT RAISE(ABORT, 'Supplier financial history is append-only');
      END;
    `.execute(db);
  }
}

export async function down(): Promise<void> {
  // Normalization to ISO-8601 UTC is a lossless representation fix; no rollback needed.
}
