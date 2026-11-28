import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdtemp, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip, gunzipSync } from 'node:zlib';
import Database, { type Database as DatabaseInstance } from 'better-sqlite3';
import {
  MINIMUM_SUPPORTED_BACKUP_MIGRATION,
  parseNonNegativeRowid,
  REGISTERED_MIGRATION_NAMES,
} from '../database/migrator.js';

const MAGIC_V1 = Buffer.from('RFBK1');
const MAGIC_V2 = Buffer.from('RFBK2');
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC_V1.length + SALT_BYTES + IV_BYTES;
const MAX_DATABASE_BYTES = 2 * 1024 * 1024 * 1024;
const RESTORE_MARKER = '.retailos-restore.json';

/**
 * Complete whitelist of triggers created across registered RetailOS migrations
 * (active triggers + historical triggers from older supported migration levels 014..029).
 * Rejects any custom/unexpected trigger before `preserveDeviceLicenseState` writes to the DB.
 */
const KNOWN_MIGRATION_TRIGGER_NAMES: ReadonlySet<string> = new Set([
  'trg_accounting_periods_closed_delete',
  'trg_accounting_periods_closed_update',
  'trg_audit_logs_immutable_delete',
  'trg_audit_logs_immutable_update',
  'trg_audit_logs_tenant_guard_insert',
  'trg_cashier_shifts_scope_insert',
  'trg_categories_category_parent_tenant_guard_insert',
  'trg_categories_category_parent_tenant_guard_update',
  'trg_customer_return_items_immutable_delete',
  'trg_customer_return_items_immutable_update',
  'trg_customer_return_items_scope_insert',
  'trg_customer_returns_immutable_delete',
  'trg_customer_returns_immutable_update',
  'trg_customer_returns_scope_insert',
  'trg_inventory_items_inventory_scope_tenant_guard_insert',
  'trg_inventory_items_inventory_scope_tenant_guard_update',
  'trg_journal_entries_closed_period_guard',
  'trg_journal_entries_immutable_delete',
  'trg_journal_entries_immutable_update',
  'trg_journal_entries_journal_entry_scope_tenant_guard_insert',
  'trg_journal_entries_journal_entry_scope_tenant_guard_update',
  'trg_journal_lines_immutable_delete',
  'trg_journal_lines_immutable_update',
  'trg_journal_lines_journal_line_scope_tenant_guard_insert',
  'trg_journal_lines_journal_line_scope_tenant_guard_update',
  'trg_monthly_actuals_locked_fields',
  'trg_monthly_expense_actuals_immutable_delete',
  'trg_monthly_expense_actuals_monthly_actual_scope_tenant_guard_insert',
  'trg_monthly_expense_actuals_monthly_actual_scope_tenant_guard_update',
  'trg_operating_expense_records_expense_record_scope_tenant_guard_insert',
  'trg_operating_expense_records_expense_record_scope_tenant_guard_update',
  'trg_operating_expense_records_immutable_delete',
  'trg_operating_expense_records_immutable_update',
  'trg_operating_expense_records_locked_fields',
  'trg_operating_expense_records_locked_identity',
  'trg_outbox_events_outbox_scope_tenant_guard_insert',
  'trg_outbox_events_outbox_scope_tenant_guard_update',
  'trg_product_variants_variant_product_tenant_guard_insert',
  'trg_product_variants_variant_product_tenant_guard_update',
  'trg_products_product_category_tenant_guard_insert',
  'trg_products_product_category_tenant_guard_update',
  'trg_recurring_expense_obligations_obligation_scope_tenant_guard_insert',
  'trg_recurring_expense_obligations_obligation_scope_tenant_guard_update',
  'trg_sale_items_no_delete',
  'trg_sale_items_no_update',
  'trg_sale_items_sale_item_scope_tenant_guard_insert',
  'trg_sale_items_sale_item_scope_tenant_guard_update',
  'trg_sale_payments_no_delete',
  'trg_sale_payments_no_update',
  'trg_sale_payments_sale_payment_scope_tenant_guard_insert',
  'trg_sale_payments_sale_payment_scope_tenant_guard_update',
  'trg_sales_no_delete',
  'trg_sales_no_update',
  'trg_sales_sale_scope_tenant_guard_insert',
  'trg_sales_sale_scope_tenant_guard_update',
  'trg_sessions_session_scope_tenant_guard_insert',
  'trg_sessions_session_scope_tenant_guard_update',
  'trg_stock_movements_movement_scope_tenant_guard_insert',
  'trg_stock_movements_movement_scope_tenant_guard_update',
  'trg_stock_movements_no_delete',
  'trg_stock_movements_no_update',
  'trg_stocktake_lines_immutable_delete',
  'trg_stocktake_lines_immutable_update',
  'trg_stocktake_lines_scope_insert',
  'trg_stocktake_sessions_immutable_delete',
  'trg_stocktake_sessions_immutable_update',
  'trg_stocktake_sessions_scope_insert',
  'trg_supplier_payment_tenant_guard',
  'trg_supplier_payments_locked_identity',
  'trg_supplier_payments_no_delete',
  'trg_supplier_payments_no_update',
  'trg_supplier_purchase_items_no_delete',
  'trg_supplier_purchase_items_no_update',
  'trg_supplier_purchase_items_scope',
  'trg_supplier_purchase_tenant_guard',
  'trg_supplier_purchases_locked_financials',
  'trg_supplier_purchases_no_delete',
  'trg_supplier_purchases_no_update',
  'trg_supplier_refund_tenant_guard',
  'trg_supplier_refunds_no_delete',
  'trg_supplier_refunds_no_update',
  'trg_supplier_return_items_immutable_delete',
  'trg_supplier_return_items_immutable_update',
  'trg_supplier_return_items_scope_insert',
  'trg_supplier_returns_immutable_delete',
  'trg_supplier_returns_immutable_update',
  'trg_supplier_returns_scope_insert',
  'trg_system_licensing_no_delete',
  'trg_users_user_store_tenant_guard_insert',
  'trg_users_user_store_tenant_guard_update',
]);

function resolveArchiveMagicVersion(prefix: Buffer): 1 | 2 | null {
  if (prefix.length < MAGIC_V1.length) return null;
  const tag = prefix.subarray(0, MAGIC_V1.length);
  if (tag.equals(MAGIC_V2)) return 2;
  if (tag.equals(MAGIC_V1)) return 1;
  return null;
}

function createDecompressionLimitTransform(maxBytes: number): Transform {
  let totalBytes = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      totalBytes += Buffer.byteLength(chunk as Buffer);
      if (totalBytes > maxBytes) {
        callback(new Error('Restored database size is invalid'));
        return;
      }
      callback(null, chunk);
    },
  });
}

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  if (passphrase.length < 12 || passphrase.length > 256) throw new Error('Backup passphrase must contain 12 to 256 characters');
  return scryptSync(passphrase, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

export function decryptBackupArchive(archive: Buffer, passphrase: string): Buffer {
  const version = archive.length >= HEADER_BYTES + TAG_BYTES ? resolveArchiveMagicVersion(archive) : null;
  if (!version) throw new Error('Invalid backup archive');
  const salt = archive.subarray(MAGIC_V1.length, MAGIC_V1.length + SALT_BYTES);
  const iv = archive.subarray(MAGIC_V1.length + SALT_BYTES, HEADER_BYTES);
  const tag = archive.subarray(archive.length - TAG_BYTES);
  const ciphertext = archive.subarray(HEADER_BYTES, archive.length - TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return version === 2 ? gunzipSync(decrypted, { maxOutputLength: MAX_DATABASE_BYTES }) : decrypted;
}

export async function createEncryptedSqliteBackup(
  database: DatabaseInstance,
  workingDirectory: string,
  passphrase: string,
): Promise<{ path: string; size: number }> {
  const salt = randomBytes(SALT_BYTES), iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
  const workspace = await mkdtemp(join(workingDirectory, '.retailos-backup-'));
  const snapshotPath = join(workspace, 'snapshot.sqlite');
  const ciphertextPath = join(workspace, 'snapshot.enc');
  const outputPath = join(workspace, 'retailos.rfbackup');
  try {
    await database.backup(snapshotPath);
    const snapshot = await open(snapshotPath, 'r');
    const snapshotStats = await snapshot.stat();
    await snapshot.close();
    if (snapshotStats.size === 0 || snapshotStats.size > MAX_DATABASE_BYTES) throw new Error('Database size is outside backup limits');
    const verification = new Database(snapshotPath, { readonly: true, fileMustExist: true });
    try {
      const integrity = verification.pragma('integrity_check') as { integrity_check: string }[];
      const foreignKeys = verification.pragma('foreign_key_check') as unknown[];
      if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok' || foreignKeys.length !== 0) throw new Error('Backup integrity verification failed');
      verification.prepare('SELECT id FROM tenants LIMIT 1').get();
    } finally {
      verification.close();
    }
    await pipeline(
      createReadStream(snapshotPath),
      createGzip({ level: 6 }),
      cipher,
      createWriteStream(ciphertextPath, { flags: 'wx' }),
    );
    const output = await open(outputPath, 'wx');
    try {
      await output.write(Buffer.concat([MAGIC_V2, salt, iv]));
      for await (const chunk of createReadStream(ciphertextPath)) {
        await output.write(Buffer.from(chunk as Uint8Array));
      }
      await output.write(cipher.getAuthTag());
      const result = await output.stat();
      return { path: outputPath, size: result.size };
    } finally {
      await output.close();
    }
  } catch (error) {
    await rm(workspace, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(snapshotPath, { force: true });
    await rm(ciphertextPath, { force: true });
  }
}

export async function removeBackupArtifact(path: string): Promise<void> {
  await rm(dirname(path), { recursive: true, force: true });
}

export function backupDownloadName(backupPath: string): string {
  return basename(backupPath);
}

export interface RestoreTenantIdentity { id: string; code: string; currency: string }
export interface PreparedSqliteRestore { workspace: string; candidatePath: string; candidateSha256: string; tenant: RestoreTenantIdentity }
interface RestoreMarker {
  version: 1;
  stage: 'PREPARED' | 'OLD_MOVED' | 'CANDIDATE_INSTALLED';
  workspace: string;
  activePath: string;
  candidatePath: string;
  previousPath: string;
  rollbackPath: string;
  candidateSha256: string;
  tenant: RestoreTenantIdentity;
  /** Identity of the host database being replaced; rollback artifacts are verified against it. */
  previousTenant?: RestoreTenantIdentity;
}

function readSingleTenantIdentity(database: DatabaseInstance): RestoreTenantIdentity {
  const tenants = database.prepare('SELECT id, code, currency FROM tenants').all() as RestoreTenantIdentity[];
  if (tenants.length !== 1) throw new Error('Active database must contain exactly one company before restore');
  return tenants[0]!;
}

function isSupportedBackupMigrationHistory(appliedMigrationNames: readonly string[]): boolean {
  if (appliedMigrationNames.length === 0) return false;
  const minSupportedIndex = REGISTERED_MIGRATION_NAMES.indexOf(MINIMUM_SUPPORTED_BACKUP_MIGRATION);
  if (minSupportedIndex === -1) return false;
  for (let i = 0; i < appliedMigrationNames.length; i += 1) {
    if (appliedMigrationNames[i] !== REGISTERED_MIGRATION_NAMES[i]) {
      return false;
    }
  }
  return appliedMigrationNames.length - 1 >= minSupportedIndex;
}

export function checkSqliteFileQuick(path: string): { ok: boolean; messages: string[] } {
  try {
    const db = new Database(path, { readonly: true, fileMustExist: true });
    try {
      const rows = db.pragma('quick_check') as { quick_check?: string }[];
      const messages = rows.map((row) => String(row.quick_check ?? '')).filter(Boolean);
      return {
        ok: messages.length === 1 && messages[0] === 'ok',
        messages,
      };
    } finally {
      db.close();
    }
  } catch (error) {
    return {
      ok: false,
      messages: [error instanceof Error ? error.message : String(error)],
    };
  }
}

export interface DeviceLicenseStateSnapshot {
  readonly id: number;
  readonly activation_token: string | null;
  readonly last_verified_clock_ms: number;
  readonly clock_hmac: string;
  readonly updated_at: string;
  readonly ignored_sales_rowid?: number | undefined;
  readonly ignored_shifts_rowid?: number | undefined;
  readonly ignored_audit_rowid?: number | undefined;
}

export interface RestorePreparationOptions {
  /** Keep the target installation's device-bound activation and clock watermark. */
  readonly deviceLicenseState?: DeviceLicenseStateSnapshot | undefined;
}

export interface RestoreFileOperations {
  readonly renameFile?: typeof rename;
  readonly removeFile?: typeof rm;
  readonly verifyFile?: typeof verifySqliteFile;
  readonly writeMarker?: typeof writeRestoreMarker;
}

export function verifySqliteFile(
  path: string,
  expectedTenant?: RestoreTenantIdentity,
): RestoreTenantIdentity {
  const verification = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const integrity = verification.pragma('integrity_check') as { integrity_check: string }[];
    const foreignKeys = verification.pragma('foreign_key_check') as unknown[];
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok' || foreignKeys.length !== 0) throw new Error('SQLite restore verification failed');
    const migrationsTable = verification.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kysely_migration'").get();
    if (!migrationsTable) throw new Error('Backup is missing migration history');
    const appliedMigrations = (
      verification.prepare('SELECT name FROM kysely_migration ORDER BY name ASC').all() as {
        name?: string;
      }[]
    ).map((row) => row.name ?? '');
    if (!isSupportedBackupMigrationHistory(appliedMigrations)) {
      throw new Error('Backup schema version is not supported');
    }
    const triggerRows = verification.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name?: string }[];
    for (const row of triggerRows) {
      const triggerName = row.name ?? '';
      if (!KNOWN_MIGRATION_TRIGGER_NAMES.has(triggerName)) {
        throw new Error(`Backup contains unrecognized database trigger: ${triggerName}`);
      }
    }
    const tenants = verification.prepare('SELECT id, code, currency FROM tenants').all() as RestoreTenantIdentity[];
    if (tenants.length !== 1) throw new Error('Backup must contain exactly one company');
    const tenant = tenants[0]!;
    if (expectedTenant) {
      if (tenant.id !== expectedTenant.id || tenant.code !== expectedTenant.code || tenant.currency !== expectedTenant.currency) {
        throw new Error('Backup belongs to a different company');
      }
    }
    return tenant;
  } finally {
    verification.close();
  }
}

function preserveDeviceLicenseState(path: string, state: DeviceLicenseStateSnapshot | undefined): void {
  if (!state) return;
  if (
    state.id !== 1
    || (state.activation_token !== null && typeof state.activation_token !== 'string')
    || !Number.isSafeInteger(state.last_verified_clock_ms)
    || state.last_verified_clock_ms < 0
    || !/^[a-f0-9]{64}$/i.test(state.clock_hmac)
    || typeof state.updated_at !== 'string'
    || !Number.isFinite(Date.parse(state.updated_at))
  ) {
    throw new Error('Local device licensing state is invalid; restore was not prepared');
  }
  const salesRowid = parseNonNegativeRowid(state.ignored_sales_rowid);
  const shiftsRowid = parseNonNegativeRowid(state.ignored_shifts_rowid);
  const auditRowid = parseNonNegativeRowid(state.ignored_audit_rowid);
  const target = new Database(path);
  try {
    const columns = new Set(
      (target.pragma('table_info(system_licensing)') as { name?: string }[]).map((c) => c.name ?? ''),
    );
    const hasCutoffs =
      columns.has('ignored_sales_rowid')
      && columns.has('ignored_shifts_rowid')
      && columns.has('ignored_audit_rowid');
    if (hasCutoffs) {
      const update = target.prepare(`
        UPDATE system_licensing
        SET activation_token = ?, last_verified_clock_ms = ?, clock_hmac = ?, updated_at = ?,
            ignored_sales_rowid = ?, ignored_shifts_rowid = ?, ignored_audit_rowid = ?
        WHERE id = 1
      `).run(
        state.activation_token,
        state.last_verified_clock_ms,
        state.clock_hmac,
        state.updated_at,
        salesRowid,
        shiftsRowid,
        auditRowid,
      );
      if (update.changes === 0) {
        target.prepare(`
          INSERT INTO system_licensing (
            id, activation_token, last_verified_clock_ms, clock_hmac, updated_at,
            ignored_sales_rowid, ignored_shifts_rowid, ignored_audit_rowid
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          state.id,
          state.activation_token,
          state.last_verified_clock_ms,
          state.clock_hmac,
          state.updated_at,
          salesRowid,
          shiftsRowid,
          auditRowid,
        );
      }
      return;
    }

    const update = target.prepare(`
      UPDATE system_licensing
      SET activation_token = ?, last_verified_clock_ms = ?, clock_hmac = ?, updated_at = ?
      WHERE id = 1
    `).run(state.activation_token, state.last_verified_clock_ms, state.clock_hmac, state.updated_at);
    if (update.changes === 0) {
      target.prepare(`
        INSERT INTO system_licensing (id, activation_token, last_verified_clock_ms, clock_hmac, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(state.id, state.activation_token, state.last_verified_clock_ms, state.clock_hmac, state.updated_at);
    }
  } finally {
    target.close();
  }
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(Buffer.from(chunk as Uint8Array));
  return hash.digest('hex');
}

function assertChildPath(parent: string, child: string): void {
  const path = resolve(child), rel = relative(resolve(parent), path);
  if (!isAbsolute(path) || rel.startsWith('..') || rel === '' || resolve(parent) === path) throw new Error('Restore marker contains an unsafe path');
}

export async function prepareEncryptedSqliteRestore(
  archivePath: string,
  workingDirectory: string,
  passphrase: string,
  options?: RestorePreparationOptions,
): Promise<PreparedSqliteRestore> {
  const archive = await open(archivePath, 'r');
  const header = Buffer.alloc(HEADER_BYTES), tag = Buffer.alloc(TAG_BYTES);
  const workspace = await mkdtemp(join(workingDirectory, '.retailos-restore-'));
  const candidatePath = join(workspace, 'candidate.sqlite');
  try {
    const archiveStats = await archive.stat();
    if (archiveStats.size < HEADER_BYTES + TAG_BYTES || archiveStats.size > MAX_DATABASE_BYTES + HEADER_BYTES + TAG_BYTES || archiveStats.size > 2 * 1024 * 1024 * 1024) throw new Error('Backup archive size is invalid');
    await archive.read(header, 0, HEADER_BYTES, 0);
    await archive.read(tag, 0, TAG_BYTES, archiveStats.size - TAG_BYTES);
    const version = resolveArchiveMagicVersion(header);
    if (!version) throw new Error('Invalid backup archive');
    const salt = header.subarray(MAGIC_V1.length, MAGIC_V1.length + SALT_BYTES);
    const iv = header.subarray(MAGIC_V1.length + SALT_BYTES, HEADER_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    const encryptedStream = archive.createReadStream({
      start: HEADER_BYTES,
      end: archiveStats.size - TAG_BYTES - 1,
      autoClose: false,
    });
    if (version === 2) {
      await pipeline(
        encryptedStream,
        decipher,
        createGunzip(),
        createDecompressionLimitTransform(MAX_DATABASE_BYTES),
        createWriteStream(candidatePath, { flags: 'wx', mode: 0o600 }),
      );
    } else {
      await pipeline(
        encryptedStream,
        decipher,
        createWriteStream(candidatePath, { flags: 'wx', mode: 0o600 }),
      );
    }
    const candidateStats = await stat(candidatePath);
    if (candidateStats.size === 0 || candidateStats.size > MAX_DATABASE_BYTES) throw new Error('Restored database size is invalid');
    const tenant = verifySqliteFile(candidatePath);
    preserveDeviceLicenseState(candidatePath, options?.deviceLicenseState);
    return { workspace, candidatePath, candidateSha256: await hashFile(candidatePath), tenant };
  } catch (error) {
    await rm(workspace, { recursive: true, force: true });
    throw error;
  } finally {
    await archive.close();
  }
}

export async function preparePlainSqliteRestore(
  snapshotPath: string,
  workingDirectory: string,
  options?: RestorePreparationOptions,
): Promise<PreparedSqliteRestore> {
  const workspace = await mkdtemp(join(workingDirectory, '.retailos-restore-'));
  const candidatePath = join(workspace, 'candidate.sqlite');
  try {
    const sourceStats = await stat(snapshotPath);
    if (sourceStats.size === 0 || sourceStats.size > MAX_DATABASE_BYTES) {
      throw new Error('Daily backup size is invalid');
    }
    await copyFile(snapshotPath, candidatePath);
    const tenant = verifySqliteFile(candidatePath);
    preserveDeviceLicenseState(candidatePath, options?.deviceLicenseState);
    return { workspace, candidatePath, candidateSha256: await hashFile(candidatePath), tenant };
  } catch (error) {
    await rm(workspace, { recursive: true, force: true });
    throw error;
  }
}

async function writeRestoreMarker(path: string, marker: RestoreMarker): Promise<void> {
  const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  await writeFile(temporary, JSON.stringify(marker), { flag: 'wx', mode: 0o600 });
  await rename(temporary, path);
}

export async function installPreparedSqliteRestore(
  database: DatabaseInstance,
  closeDatabase: () => Promise<void>,
  activePath: string,
  workingDirectory: string,
  prepared: PreparedSqliteRestore,
  operations: RestoreFileOperations = {},
): Promise<void> {
  const move = operations.renameFile ?? rename;
  const remove = operations.removeFile ?? rm;
  const verify = operations.verifyFile ?? verifySqliteFile;
  const writeMarker = operations.writeMarker ?? writeRestoreMarker;
  const workspace = resolve(prepared.workspace), root = resolve(workingDirectory);
  assertChildPath(root, workspace);
  assertChildPath(workspace, prepared.candidatePath);
  const markerPath = join(root, RESTORE_MARKER);
  const previousPath = join(workspace, 'previous.sqlite'), rollbackPath = join(workspace, 'rollback.sqlite');
  let previousTenant: RestoreTenantIdentity;
  try {
    previousTenant = readSingleTenantIdentity(database);
  } catch (error) {
    await rm(workspace, { recursive: true, force: true });
    throw error;
  }
  const marker: RestoreMarker = { version: 1, stage: 'PREPARED', workspace, activePath: resolve(activePath), candidatePath: resolve(prepared.candidatePath), previousPath, rollbackPath, candidateSha256: prepared.candidateSha256, tenant: prepared.tenant, previousTenant };
  let markerCreated = false;
  try {
    await database.backup(rollbackPath);
    // The rollback snapshot is the *host* database: verify it against the host identity, not the
    // candidate's (which may carry a replacement tenant id on cross-PC recovery).
    verify(rollbackPath, previousTenant);
    await writeMarker(markerPath, marker);
    markerCreated = true;
    await closeDatabase();
    if (database.open) {
      throw new Error('SQLite database handle remained open; restore swap was aborted');
    }
    await move(activePath, previousPath);
    marker.stage = 'OLD_MOVED';
    await writeMarker(markerPath, marker);
    await remove(`${activePath}-wal`, { force: true });
    await remove(`${activePath}-shm`, { force: true });
    await move(prepared.candidatePath, activePath);
    marker.stage = 'CANDIDATE_INSTALLED';
    await writeMarker(markerPath, marker);
    if (await hashFile(activePath) !== marker.candidateSha256) throw new Error('Installed database does not match the verified restore candidate');
    verify(activePath, prepared.tenant);
  } catch (error) {
    if (!markerCreated) {
      await rm(workspace, { recursive: true, force: true });
      throw error;
    }
    try {
      if (await stat(previousPath).then(() => true, () => false)) {
        await remove(activePath, { force: true });
        await remove(`${activePath}-wal`, { force: true });
        await remove(`${activePath}-shm`, { force: true });
        await move(previousPath, activePath);
      } else {
        let activeIsOriginal = false;
        if (await stat(activePath).then(() => true, () => false)) {
          try { verify(activePath, previousTenant); activeIsOriginal = await hashFile(activePath) !== prepared.candidateSha256; } catch { activeIsOriginal = false; }
        }
        if (!activeIsOriginal) {
          await remove(activePath, { force: true });
          await remove(`${activePath}-wal`, { force: true });
          await remove(`${activePath}-shm`, { force: true });
          if (!await stat(rollbackPath).then(() => true, () => false)) throw new Error('Rollback snapshot is unavailable', { cause: error });
          await copyFile(rollbackPath, activePath);
        }
      }
      verify(activePath, previousTenant);
      await remove(markerPath, { force: true });
      await remove(workspace, { recursive: true, force: true });
    } catch (rollbackError) {
      // Keep the marker and rollback artifacts for startup recovery if immediate rollback cannot finish.
      throw new AggregateError([error, rollbackError], `SQLite restore failed and immediate rollback was incomplete; recovery artifacts were preserved: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`, { cause: rollbackError });
    }
    throw error;
  }
}

export async function recoverPendingSqliteRestore(workingDirectory: string, activePath: string, operations: RestoreFileOperations = {}): Promise<boolean> {
  const remove = operations.removeFile ?? rm;
  const move = operations.renameFile ?? rename;
  const verify = operations.verifyFile ?? verifySqliteFile;
  const root = resolve(workingDirectory), markerPath = join(root, RESTORE_MARKER);
  let markerRaw: string;
  try {
    markerRaw = await readFile(markerPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
    throw error;
  }
  const marker = JSON.parse(markerRaw) as RestoreMarker;
  if (marker.version !== 1 || !['PREPARED', 'OLD_MOVED', 'CANDIDATE_INSTALLED'].includes(marker.stage) || resolve(marker.activePath) !== resolve(activePath)) throw new Error('Restore recovery marker is invalid; database was not opened');
  assertChildPath(root, marker.workspace);
  assertChildPath(marker.workspace, marker.candidatePath);
  assertChildPath(marker.workspace, marker.previousPath);
  assertChildPath(marker.workspace, marker.rollbackPath);
  // Legacy markers (written before previousTenant existed) only supported same-tenant restores.
  const rollbackTenant = marker.previousTenant ?? marker.tenant;
  if (
    typeof rollbackTenant?.id !== 'string' || typeof rollbackTenant.code !== 'string' || typeof rollbackTenant.currency !== 'string'
  ) throw new Error('Restore recovery marker is invalid; database was not opened');
  const activeIsCandidate = await stat(activePath).then(async () => await hashFile(activePath) === marker.candidateSha256, () => false);
  if (activeIsCandidate) {
    verify(activePath, marker.tenant);
    await remove(marker.workspace, { recursive: true, force: true });
    await remove(markerPath, { force: true });
    return true;
  }
  if (await stat(marker.previousPath).then(() => true, () => false)) {
    await remove(activePath, { force: true });
    await remove(`${activePath}-wal`, { force: true });
    await remove(`${activePath}-shm`, { force: true });
    await move(marker.previousPath, activePath);
  } else {
    let activeIsValidOriginal = false;
    if (await stat(activePath).then(() => true, () => false)) {
      try { verify(activePath, rollbackTenant); activeIsValidOriginal = true; } catch { activeIsValidOriginal = false; }
    }
    if (!activeIsValidOriginal) {
      await remove(activePath, { force: true });
      await remove(`${activePath}-wal`, { force: true });
      await remove(`${activePath}-shm`, { force: true });
      if (!await stat(marker.rollbackPath).then(() => true, () => false)) throw new Error('Restore recovery failed; rollback snapshot is unavailable');
      await copyFile(marker.rollbackPath, activePath);
    }
  }
  verify(activePath, rollbackTenant);
  await remove(marker.workspace, { recursive: true, force: true });
  await remove(markerPath, { force: true });
  return false;
}
