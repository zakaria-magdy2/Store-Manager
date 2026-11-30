import type { Kysely } from 'kysely';
import { sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE INDEX IF NOT EXISTS idx_journal_entries_tenant_store_created_source ON journal_entries(tenant_id, store_id, created_at, source_type);`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_customer_returns_tenant_store_created ON customer_returns(tenant_id, store_id, created_at);`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_supplier_returns_tenant_store_created ON supplier_returns(tenant_id, store_id, created_at);`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_supplier_refunds_tenant_store_refunded ON supplier_refunds(tenant_id, store_id, refunded_at);`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_expenses_tenant_store_date_deleted ON operating_expense_records(tenant_id, store_id, expense_date, deleted_at);`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_supplier_purchase_items_tenant_store_purchase ON supplier_purchase_items(tenant_id, store_id, purchase_id);`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_customer_return_items_tenant_original_sale ON customer_return_items(tenant_id, original_sale_item_id);`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_supplier_return_items_tenant_purchase_item ON supplier_return_items(tenant_id, purchase_item_id);`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_supplier_purchases_tenant_store_normalized_time ON supplier_purchases(tenant_id, store_id, replace(COALESCE(purchased_at, created_at), ' ', 'T'));`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_supplier_refunds_tenant_store_normalized_time ON supplier_refunds(tenant_id, store_id, replace(COALESCE(refunded_at, created_at), ' ', 'T'));`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX IF EXISTS idx_expenses_tenant_store_date_deleted;`.execute(db);
  await sql`DROP INDEX IF EXISTS idx_supplier_purchase_items_tenant_store_purchase;`.execute(db);
  await sql`DROP INDEX IF EXISTS idx_supplier_return_items_tenant_purchase_item;`.execute(db);
  await sql`DROP INDEX IF EXISTS idx_customer_return_items_tenant_original_sale;`.execute(db);
  await sql`DROP INDEX IF EXISTS idx_supplier_refunds_tenant_store_normalized_time;`.execute(db);
  await sql`DROP INDEX IF EXISTS idx_supplier_purchases_tenant_store_normalized_time;`.execute(db);
  await sql`DROP INDEX IF EXISTS idx_supplier_refunds_tenant_store_refunded;`.execute(db);
  await sql`DROP INDEX IF EXISTS idx_supplier_returns_tenant_store_created;`.execute(db);
  await sql`DROP INDEX IF EXISTS idx_customer_returns_tenant_store_created;`.execute(db);
  await sql`DROP INDEX IF EXISTS idx_journal_entries_tenant_store_created_source;`.execute(db);
}
