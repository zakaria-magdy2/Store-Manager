import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Migration 037:
 * Adds a composite `(tenant_id, purchase_id)` index on `supplier_payments`
 * so report joins (e.g. profit-loss supplier payment queries) avoid full-table scans.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE INDEX IF NOT EXISTS idx_supplier_payments_tenant_purchase
    ON supplier_payments(tenant_id, purchase_id);
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    DROP INDEX IF EXISTS idx_supplier_payments_tenant_purchase;
  `.execute(db);
}
