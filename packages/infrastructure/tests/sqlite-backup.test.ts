import Database from 'better-sqlite3';
import { mkdtemp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createCipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkSqliteFileQuick, createEncryptedSqliteBackup, decryptBackupArchive, installPreparedSqliteRestore, prepareEncryptedSqliteRestore, preparePlainSqliteRestore, recoverPendingSqliteRestore, removeBackupArtifact, verifySqliteFile } from '../src/backup/sqlite-backup.service.js';
import { SqliteDatabaseManager } from '../src/database/sqlite.js';
import { DatabaseMigrator } from '../src/database/migrator.js';

const restorePassphrase = 'correct horse battery staple';
const restoreTenant = { id: 'tenant-restore-test', code: 'RESTORE_TEST', currency: 'EGP' };
const replacementHostTenant = { id: 'fresh-replacement-pc-id', code: restoreTenant.code, currency: restoreTenant.currency };

async function makeMigratedDatabase(
  path: string,
  markerValue: string | null,
  tenant: { id: string; code: string; currency: string } = restoreTenant,
): Promise<SqliteDatabaseManager> {
  await mkdir(dirname(path), { recursive: true });
  const manager = new SqliteDatabaseManager({ filename: path });
  manager.connect();
  const migration = await new DatabaseMigrator(manager.getDb()).migrateToLatest();
  if (!migration.success) throw new Error('Temporary restore test database migration failed', { cause: migration.error });
  await manager.getDb().insertInto('tenants').values({ id: tenant.id, name: 'Restore Test Shop', code: tenant.code, currency: tenant.currency }).execute();
  if (markerValue !== null) {
    manager.getRawDatabase().exec('CREATE TABLE restore_probe (value TEXT NOT NULL)');
    manager.getRawDatabase().prepare('INSERT INTO restore_probe(value) VALUES (?)').run(markerValue);
  }
  return manager;
}

function readProbe(path: string): string {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try { return (db.prepare('SELECT value FROM restore_probe').get() as { value: string }).value; }
  finally { db.close(); }
}

describe('Encrypted SQLite backups', { timeout: 30000 }, () => {
  let workingDirectory: string | undefined;
  let backupPath: string | undefined;

  afterEach(async () => {
    if (backupPath) await removeBackupArtifact(backupPath);
    if (workingDirectory) await rm(workingDirectory, { recursive: true, force: true });
    workingDirectory = undefined;
    backupPath = undefined;
  });

  it('creates a consistent encrypted snapshot and rejects a wrong passphrase', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-backup-test-'));
    const source = new Database(':memory:');
    source.exec('CREATE TABLE tenants (id TEXT PRIMARY KEY, name TEXT NOT NULL);');
    source.prepare('INSERT INTO tenants VALUES (?, ?)').run('tenant-1', 'Shop');
    try {
      const backup = await createEncryptedSqliteBackup(source, workingDirectory, 'correct horse battery staple');
      backupPath = backup.path;
      const archive = await readFile(backup.path);
      expect(archive.subarray(0, 5).toString()).toBe('RFBK2');
      expect(backup.size).toBe(archive.length);
      const snapshot = decryptBackupArchive(archive, 'correct horse battery staple');
      const restoredPath = join(workingDirectory, 'restored.sqlite');
      await writeFile(restoredPath, snapshot);
      const restored = new Database(restoredPath, { readonly: true });
      try {
        expect(restored.prepare('SELECT name FROM tenants WHERE id = ?').get('tenant-1')).toEqual({ name: 'Shop' });
      } finally {
        restored.close();
      }
      expect(() => decryptBackupArchive(archive, 'incorrect passphrase')).toThrow();
    } finally {
      source.close();
    }
  });

  it('restores a verified same-company backup, then startup recovery finalizes the swap', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-success-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'snapshot.sqlite'), 'from-backup');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'current-data');
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      await installPreparedSqliteRestore(active.getRawDatabase(), () => active.close(), activePath, workingDirectory, prepared);

      await expect(recoverPendingSqliteRestore(workingDirectory, activePath)).resolves.toBe(true);
      expect(readProbe(activePath)).toBe('from-backup');
      expect(await readFile(join(workingDirectory, '.retailos-restore.json')).catch(() => null)).toBeNull();
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('strict restore shutdown checkpoints, closes the native handle, and forbids lazy reconnection', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-close-'));
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'kept-before-restore');
    const raw = active.getRawDatabase();
    try {
      active.beginMaintenanceMode();
      await active.closeForRestore();
      expect(raw.open).toBe(false);
      expect(() => active.getRawDatabase()).toThrow(/maintenance is in progress/);

      const reopened = new Database(activePath, { readonly: true, fileMustExist: true });
      try {
        expect(reopened.prepare('SELECT value FROM restore_probe').get()).toEqual({ value: 'kept-before-restore' });
      } finally {
        reopened.close();
      }
    } finally {
      await active.close();
    }
  });

  it('aborts strict restore shutdown when WAL checkpoint reports a live reader', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-checkpoint-busy-'));
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'kept-on-checkpoint-failure');
    const writer = active.getRawDatabase();
    const reader = new Database(activePath);
    try {
      writer.exec('CREATE TABLE checkpoint_probe(value TEXT NOT NULL)');
      reader.exec('BEGIN');
      reader.prepare('SELECT * FROM checkpoint_probe').all();
      writer.prepare('INSERT INTO checkpoint_probe(value) VALUES (?)').run('committed-after-reader-snapshot');

      active.beginMaintenanceMode();
      await expect(active.closeForRestore()).rejects.toThrow(/WAL checkpoint did not finish/);
      expect(writer.open).toBe(true);
      expect(() => active.connect()).toThrow(/maintenance is in progress/);
      expect(await stat(activePath).then(() => true, () => false)).toBe(true);
    } finally {
      if (reader.inTransaction) reader.exec('ROLLBACK');
      reader.close();
      await active.close();
    }
  });

  it('rolls back immediately when the installed candidate fails post-swap verification', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-rollback-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'source.sqlite'), 'candidate-data');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'original-data');
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      await writeFile(prepared.candidatePath, 'tampered after preparation');

      active.beginMaintenanceMode();
      await expect(installPreparedSqliteRestore(
        active.getRawDatabase(),
        () => active.closeForRestore(),
        activePath,
        workingDirectory,
        prepared,
      )).rejects.toThrow(/does not match/);

      expect(checkSqliteFileQuick(activePath).ok).toBe(true);
      expect(readProbe(activePath)).toBe('original-data');
      expect(await readFile(join(workingDirectory, '.retailos-restore.json')).catch(() => null)).toBeNull();
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('preserves the original database when native shutdown fails before the swap', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-close-failure-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'source.sqlite'), 'candidate-data');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'original-data');
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      active.beginMaintenanceMode();

      await expect(installPreparedSqliteRestore(
        active.getRawDatabase(),
        () => { throw new Error('simulated native close failure'); },
        activePath,
        workingDirectory,
        prepared,
      )).rejects.toThrow(/simulated native close failure/);

      expect(active.getRawDatabase().open).toBe(true);
      expect(checkSqliteFileQuick(activePath).ok).toBe(true);
      expect(readProbe(activePath)).toBe('original-data');
      expect(await readFile(join(workingDirectory, '.retailos-restore.json')).catch(() => null)).toBeNull();
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('keeps the original recoverable when WAL cleanup fails and finalizes rollback on restart', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-wal-delete-failure-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'source.sqlite'), 'candidate-data');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'original-data');
    let obstructionPath: string | undefined;
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      active.beginMaintenanceMode();

      await expect(installPreparedSqliteRestore(
        active.getRawDatabase(),
        async () => {
          await active.closeForRestore();
          obstructionPath = `${activePath}-wal`;
          await mkdir(obstructionPath);
        },
        activePath,
        workingDirectory,
        prepared,
      )).rejects.toThrow();

      expect(await stat(join(workingDirectory, '.retailos-restore.json')).then(() => true, () => false)).toBe(true);
      expect(await stat(join(prepared.workspace, 'previous.sqlite')).then(() => true, () => false)).toBe(true);
      expect(await stat(activePath).then(() => true, () => false)).toBe(false);

      await rm(obstructionPath!, { recursive: true, force: true });
      await expect(recoverPendingSqliteRestore(workingDirectory, activePath)).resolves.toBe(false);
      expect(checkSqliteFileQuick(activePath).ok).toBe(true);
      expect(readProbe(activePath)).toBe('original-data');
      expect(await readFile(join(workingDirectory, '.retailos-restore.json')).catch(() => null)).toBeNull();
    } finally {
      await source.close();
      await active.close();
    }
  });

  it.each(['-wal', '-shm'] as const)('restores the original when deleting the %s sidecar fails', async (sidecar) => {
    workingDirectory = await mkdtemp(join(tmpdir(), `retailos-restore-delete-${sidecar.slice(1)}-`));
    const source = await makeMigratedDatabase(join(workingDirectory, 'source.sqlite'), 'candidate-data');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'original-data');
    let injected = false;
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      active.beginMaintenanceMode();
      await expect(installPreparedSqliteRestore(active.getRawDatabase(), async () => {
        await active.closeForRestore();
        await writeFile(`${activePath}${sidecar}`, 'synthetic sidecar obstruction');
      }, activePath, workingDirectory, prepared, {
        removeFile: async (path, options) => {
          if (!injected && path === `${activePath}${sidecar}`) {
            injected = true;
            throw new Error(`simulated ${sidecar} deletion failure`);
          }
          return rm(path, options);
        },
      })).rejects.toThrow(`simulated ${sidecar} deletion failure`);
      expect(checkSqliteFileQuick(activePath).ok).toBe(true);
      expect(readProbe(activePath)).toBe('original-data');
      expect(await readFile(join(workingDirectory, '.retailos-restore.json')).catch(() => null)).toBeNull();
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('does not report success when moving the candidate into place fails', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-install-move-failure-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'source.sqlite'), 'candidate-data');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'original-data');
    let injected = false;
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      active.beginMaintenanceMode();
      await expect(installPreparedSqliteRestore(active.getRawDatabase(), () => active.closeForRestore(), activePath, workingDirectory, prepared, {
        renameFile: async (from, to) => {
          if (!injected && from === prepared.candidatePath && to === activePath) {
            injected = true;
            throw new Error('simulated candidate install move failure');
          }
          return rename(from, to);
        },
      })).rejects.toThrow('simulated candidate install move failure');
      expect(checkSqliteFileQuick(activePath).ok).toBe(true);
      expect(readProbe(activePath)).toBe('original-data');
      expect(await readFile(join(workingDirectory, '.retailos-restore.json')).catch(() => null)).toBeNull();
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('preserves recovery artifacts if the rollback move fails, then recovers the original safely', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-rollback-move-failure-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'source.sqlite'), 'candidate-data');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'original-data');
    let candidateMoveFailed = false;
    let rollbackMoveFailed = false;
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      active.beginMaintenanceMode();
      await expect(installPreparedSqliteRestore(active.getRawDatabase(), () => active.closeForRestore(), activePath, workingDirectory, prepared, {
        renameFile: async (from, to) => {
          if (!candidateMoveFailed && from === prepared.candidatePath && to === activePath) {
            candidateMoveFailed = true;
            throw new Error('simulated candidate install failure');
          }
          if (candidateMoveFailed && !rollbackMoveFailed && typeof from === 'string' && from.endsWith('previous.sqlite') && to === activePath) {
            rollbackMoveFailed = true;
            throw new Error('simulated rollback move failure');
          }
          return rename(from, to);
        },
      })).rejects.toThrow(/rollback was incomplete/);
      const markerPath = join(workingDirectory, '.retailos-restore.json');
      const marker = JSON.parse(await readFile(markerPath, 'utf8')) as { previousPath: string; rollbackPath: string };
      expect(await stat(marker.previousPath).then(() => true, () => false)).toBe(true);
      expect(await stat(marker.rollbackPath).then(() => true, () => false)).toBe(true);
      expect(await stat(activePath).then(() => true, () => false)).toBe(false);
      await expect(recoverPendingSqliteRestore(workingDirectory, activePath)).resolves.toBe(false);
      expect(checkSqliteFileQuick(activePath).ok).toBe(true);
      expect(readProbe(activePath)).toBe('original-data');
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('reports post-install validation failure and restores the original database', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-validation-failure-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'source.sqlite'), 'candidate-data');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'original-data');
    let injected = false;
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      active.beginMaintenanceMode();
      await expect(installPreparedSqliteRestore(active.getRawDatabase(), () => active.closeForRestore(), activePath, workingDirectory, prepared, {
        verifyFile: (path, tenant) => {
          if (!injected && path === activePath) {
            injected = true;
            throw new Error('simulated post-install validation failure');
          }
          return verifySqliteFile(path, tenant);
        },
      })).rejects.toThrow('simulated post-install validation failure');
      expect(checkSqliteFileQuick(activePath).ok).toBe(true);
      expect(readProbe(activePath)).toBe('original-data');
      expect(await readFile(join(workingDirectory, '.retailos-restore.json')).catch(() => null)).toBeNull();
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('preserves a valid original if rollback marker creation fails before replacement', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-marker-create-failure-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'source.sqlite'), 'candidate-data');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'original-data');
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      active.beginMaintenanceMode();
      await expect(installPreparedSqliteRestore(active.getRawDatabase(), () => active.closeForRestore(), activePath, workingDirectory, prepared, {
        writeMarker: () => { throw new Error('simulated restore marker creation failure'); },
      })).rejects.toThrow('simulated restore marker creation failure');
      expect(checkSqliteFileQuick(activePath).ok).toBe(true);
      expect(readProbe(activePath)).toBe('original-data');
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('retains recovery marker and valid database when marker cleanup fails, then cleans it at recovery', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-marker-cleanup-failure-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'source.sqlite'), 'candidate-data');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'original-data');
    let failInstall = false;
    let failCleanup = false;
    const markerPath = join(workingDirectory, '.retailos-restore.json');
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      active.beginMaintenanceMode();
      await expect(installPreparedSqliteRestore(active.getRawDatabase(), () => active.closeForRestore(), activePath, workingDirectory, prepared, {
        renameFile: async (from, to) => {
          if (!failInstall && from === prepared.candidatePath && to === activePath) {
            failInstall = true;
            throw new Error('simulated candidate install failure');
          }
          return rename(from, to);
        },
        removeFile: async (path, options) => {
          if (!failCleanup && path === markerPath) {
            failCleanup = true;
            throw new Error('simulated marker cleanup failure');
          }
          return rm(path, options);
        },
      })).rejects.toThrow(/rollback was incomplete/);
      expect(readProbe(activePath)).toBe('original-data');
      expect(await stat(markerPath).then(() => true, () => false)).toBe(true);
      await expect(recoverPendingSqliteRestore(workingDirectory, activePath)).resolves.toBe(false);
      expect(readProbe(activePath)).toBe('original-data');
      expect(await stat(markerPath).then(() => true, () => false)).toBe(false);
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('rejects wrong passphrases but allows valid backups with a different company identity', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-reject-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'snapshot.sqlite'), 'from-backup');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'keep-current-data');
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      await expect(prepareEncryptedSqliteRestore(backup.path, workingDirectory, 'incorrect passphrase')).rejects.toThrow();
      const tamperedArchivePath = join(workingDirectory, 'tampered.rfbackup');
      const tamperedArchive = await readFile(backup.path);
      tamperedArchive[Math.floor(tamperedArchive.length / 2)] ^= 0x01;
      await writeFile(tamperedArchivePath, tamperedArchive);
      await expect(prepareEncryptedSqliteRestore(tamperedArchivePath, workingDirectory, restorePassphrase)).rejects.toThrow();
      const replacementPrepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      expect(replacementPrepared.tenant.code).toBe(restoreTenant.code);
      await rm(replacementPrepared.workspace, { recursive: true, force: true });
      expect(readProbe(activePath)).toBe('keep-current-data');
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('recovers the original database after an interrupted swap using the moved original', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-recovery-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'snapshot.sqlite'), 'from-backup');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'original-data');
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      const previousPath = join(prepared.workspace, 'previous.sqlite');
      const rollbackPath = join(prepared.workspace, 'rollback.sqlite');
      await active.getRawDatabase().backup(rollbackPath);
      await active.close();
      await rename(activePath, previousPath);
      const candidateSha256 = createHash('sha256').update(await readFile(prepared.candidatePath)).digest('hex');
      await writeFile(join(workingDirectory, '.retailos-restore.json'), JSON.stringify({
        version: 1, stage: 'OLD_MOVED', workspace: prepared.workspace,
        activePath, candidatePath: prepared.candidatePath, previousPath, rollbackPath,
        candidateSha256, tenant: restoreTenant,
      }), { mode: 0o600 });

      await expect(recoverPendingSqliteRestore(workingDirectory, activePath)).resolves.toBe(false);
      expect(readProbe(activePath)).toBe('original-data');
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('falls back to the rollback snapshot when the active database is damaged and the original file is missing', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-fallback-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'snapshot.sqlite'), 'from-backup');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'rollback-data');
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      const rollbackPath = join(prepared.workspace, 'rollback.sqlite');
      await active.getRawDatabase().backup(rollbackPath);
      await active.close();
      await writeFile(activePath, 'damaged database');
      const candidateSha256 = createHash('sha256').update(await readFile(prepared.candidatePath)).digest('hex');
      await writeFile(join(workingDirectory, '.retailos-restore.json'), JSON.stringify({
        version: 1, stage: 'OLD_MOVED', workspace: prepared.workspace,
        activePath, candidatePath: prepared.candidatePath,
        previousPath: join(prepared.workspace, 'previous.sqlite'), rollbackPath,
        candidateSha256, tenant: restoreTenant,
      }), { mode: 0o600 });

      await expect(recoverPendingSqliteRestore(workingDirectory, activePath)).resolves.toBe(false);
      expect(readProbe(activePath)).toBe('rollback-data');
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('verifies and prepares a plain daily sqlite snapshot and detects corrupted files via quick check', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-plain-restore-'));
    const sourcePath = join(workingDirectory, 'daily.sqlite');
    const activePath = join(workingDirectory, 'active.sqlite');
    const corruptPath = join(workingDirectory, 'corrupt.sqlite');
    const source = await makeMigratedDatabase(sourcePath, 'daily-good');
    const active = await makeMigratedDatabase(activePath, 'active-before');
    try {
      await source.close();
      expect(checkSqliteFileQuick(sourcePath).ok).toBe(true);
      await writeFile(corruptPath, 'not a valid sqlite file');
      expect(checkSqliteFileQuick(corruptPath).ok).toBe(false);

      const prepared = await preparePlainSqliteRestore(sourcePath, workingDirectory);
      await installPreparedSqliteRestore(active.getRawDatabase(), () => active.close(), activePath, workingDirectory, prepared);
      await expect(recoverPendingSqliteRestore(workingDirectory, activePath)).resolves.toBe(true);
      expect(readProbe(activePath)).toBe('daily-good');
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('produces consistent verified backups concurrently alongside continuous WAL write transactions', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-concurrent-backup-'));
    const dbPath = join(workingDirectory, 'live-wal.sqlite');
    const manager = await makeMigratedDatabase(dbPath, 'initial');
    try {
      const raw = manager.getRawDatabase();
      raw.exec('CREATE TABLE IF NOT EXISTS concurrent_writes (seq INTEGER PRIMARY KEY, marker TEXT NOT NULL);');
      const insertStmt = raw.prepare('INSERT INTO concurrent_writes (seq, marker) VALUES (?, ?)');

      let keepWriting = true;
      let writtenCount = 0;
      const writerTask = (async () => {
        for (let i = 1; i <= 150 && keepWriting; i += 1) {
          insertStmt.run(i, `row-${i}`);
          writtenCount = i;
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
      })();

      await new Promise((resolve) => setTimeout(resolve, 15));
      const backup = await createEncryptedSqliteBackup(raw, workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      keepWriting = false;
      await writerTask;

      expect(writtenCount).toBeGreaterThan(10);
      expect(checkSqliteFileQuick(prepared.candidatePath).ok).toBe(true);

      const snapshotDb = new Database(prepared.candidatePath, { readonly: true, fileMustExist: true });
      try {
        const integrity = snapshotDb.pragma('integrity_check') as Array<{ integrity_check?: string }>;
        expect(integrity.every((row) => row.integrity_check === 'ok')).toBe(true);
        const maxSeqRow = snapshotDb.prepare('SELECT COUNT(*) AS cnt, COALESCE(MAX(seq), 0) AS maxSeq FROM concurrent_writes').get() as { cnt: number; maxSeq: number };
        expect(maxSeqRow.cnt).toBe(maxSeqRow.maxSeq);
        expect(maxSeqRow.cnt).toBeGreaterThan(0);
      } finally {
        snapshotDb.close();
      }
      await rm(prepared.workspace, { recursive: true, force: true });
    } finally {
      await manager.close();
    }
  });

  it('replaces a populated host across company id, code, and currency while preserving its device license', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-replacement-install-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'snapshot.sqlite'), 'from-old-pc');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'fresh-host', replacementHostTenant);
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      expect(prepared.tenant.id).toBe(restoreTenant.id);
      await installPreparedSqliteRestore(active.getRawDatabase(), () => active.close(), activePath, workingDirectory, prepared);
      const marker = JSON.parse(await readFile(join(workingDirectory, '.retailos-restore.json'), 'utf8')) as { previousTenant?: { id: string } };
      expect(marker.previousTenant?.id).toBe(replacementHostTenant.id);
      await expect(recoverPendingSqliteRestore(workingDirectory, activePath)).resolves.toBe(true);
      expect(readProbe(activePath)).toBe('from-old-pc');
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('recovers an interrupted cross-PC replacement back to the host database using previousTenant', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-replacement-recovery-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'snapshot.sqlite'), 'from-old-pc');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'host-original', replacementHostTenant);
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase);
      const rollbackPath = join(prepared.workspace, 'rollback.sqlite');
      await active.getRawDatabase().backup(rollbackPath);
      await active.close();
      // Original moved away is missing and active file is damaged: only the rollback snapshot can restore it.
      await writeFile(activePath, 'damaged database');
      const candidateSha256 = createHash('sha256').update(await readFile(prepared.candidatePath)).digest('hex');
      await writeFile(join(workingDirectory, '.retailos-restore.json'), JSON.stringify({
        version: 1, stage: 'OLD_MOVED', workspace: prepared.workspace,
        activePath, candidatePath: prepared.candidatePath,
        previousPath: join(prepared.workspace, 'previous.sqlite'), rollbackPath,
        candidateSha256, tenant: prepared.tenant, previousTenant: replacementHostTenant,
      }), { mode: 0o600 });

      await expect(recoverPendingSqliteRestore(workingDirectory, activePath)).resolves.toBe(false);
      expect(readProbe(activePath)).toBe('host-original');
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('replaces a different company code and currency while preserving target license state', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-replacement-code-'));
    const source = await makeMigratedDatabase(join(workingDirectory, 'snapshot.sqlite'), 'from-backup');
    const activePath = join(workingDirectory, 'active.sqlite');
    const otherCompany = { id: 'other-company-id', code: 'OTHER_CO', currency: 'USD' };
    const active = await makeMigratedDatabase(activePath, 'other-company-data', otherCompany);
    try {
      const sourceLicense = { id: 1, activation_token: 'source-machine-token', last_verified_clock_ms: 1_700_000_000_000, clock_hmac: 'a'.repeat(64), updated_at: '2026-11-20T12:00:00.000Z', ignored_sales_rowid: 2, ignored_shifts_rowid: 1, ignored_audit_rowid: 5 };
      const targetLicense = { id: 1, activation_token: 'target-machine-token', last_verified_clock_ms: 1_800_000_000_000, clock_hmac: 'b'.repeat(64), updated_at: '2026-11-21T12:00:00.000Z', ignored_sales_rowid: 12, ignored_shifts_rowid: 4, ignored_audit_rowid: 33 };
      source.getRawDatabase().prepare('INSERT INTO system_licensing (id, activation_token, last_verified_clock_ms, clock_hmac, updated_at, ignored_sales_rowid, ignored_shifts_rowid, ignored_audit_rowid) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(sourceLicense.id, sourceLicense.activation_token, sourceLicense.last_verified_clock_ms, sourceLicense.clock_hmac, sourceLicense.updated_at, sourceLicense.ignored_sales_rowid, sourceLicense.ignored_shifts_rowid, sourceLicense.ignored_audit_rowid);
      active.getRawDatabase().prepare('INSERT INTO system_licensing (id, activation_token, last_verified_clock_ms, clock_hmac, updated_at, ignored_sales_rowid, ignored_shifts_rowid, ignored_audit_rowid) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(targetLicense.id, targetLicense.activation_token, targetLicense.last_verified_clock_ms, targetLicense.clock_hmac, targetLicense.updated_at, targetLicense.ignored_sales_rowid, targetLicense.ignored_shifts_rowid, targetLicense.ignored_audit_rowid);
      active.getRawDatabase().prepare('INSERT INTO categories (id, tenant_id, name, code) VALUES (?, ?, ?, ?)').run('target-category', otherCompany.id, 'Target only', 'TARGET');
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const prepared = await prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase, { deviceLicenseState: targetLicense });
      expect(prepared.tenant).toEqual(restoreTenant);
      await installPreparedSqliteRestore(active.getRawDatabase(), () => active.close(), activePath, workingDirectory, prepared);
      await expect(recoverPendingSqliteRestore(workingDirectory, activePath)).resolves.toBe(true);
      expect(readProbe(activePath)).toBe('from-backup');
      const restored = new Database(activePath, { readonly: true });
      try {
        expect(restored.prepare('SELECT id, code, currency FROM tenants').get()).toEqual(restoreTenant);
        expect(restored.prepare('SELECT id FROM categories WHERE id = ?').get('target-category')).toBeUndefined();
        expect(restored.prepare('SELECT * FROM system_licensing WHERE id = 1').get()).toEqual(targetLicense);
        expect(restored.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }]);
        expect(restored.pragma('foreign_key_check')).toEqual([]);
      } finally {
        restored.close();
      }
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('compresses migrated snapshots smaller than raw SQLite under RFBK2 and remains backward-compatible with legacy RFBK1 archives', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-rfbk-compat-'));
    const sourcePath = join(workingDirectory, 'source.sqlite');
    const source = await makeMigratedDatabase(sourcePath, 'from-legacy-and-compressed');
    const activePath = join(workingDirectory, 'active.sqlite');
    const active = await makeMigratedDatabase(activePath, 'before-legacy');
    try {
      const backup = await createEncryptedSqliteBackup(source.getRawDatabase(), workingDirectory, restorePassphrase);
      backupPath = backup.path;
      const compressedArchive = await readFile(backup.path);
      const rawSnapshotPath = join(workingDirectory, 'raw-check.sqlite');
      await source.getRawDatabase().backup(rawSnapshotPath);
      const rawBytes = await readFile(rawSnapshotPath);
      expect(compressedArchive.subarray(0, 5).toString()).toBe('RFBK2');
      expect(compressedArchive.length).toBeLessThan(rawBytes.length);

      // Construct a legacy RFBK1 (uncompressed) encrypted backup from the exact raw SQLite bytes
      const salt = randomBytes(16);
      const iv = randomBytes(12);
      const key = scryptSync(restorePassphrase, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(rawBytes), cipher.final()]);
      const tag = cipher.getAuthTag();
      const legacyArchive = Buffer.concat([Buffer.from('RFBK1'), salt, iv, ciphertext, tag]);

      const decryptedLegacy = decryptBackupArchive(legacyArchive, restorePassphrase);
      expect(decryptedLegacy.equals(rawBytes)).toBe(true);

      const legacyPath = join(workingDirectory, 'legacy.rfbackup');
      await writeFile(legacyPath, legacyArchive);
      const prepared = await prepareEncryptedSqliteRestore(legacyPath, workingDirectory, restorePassphrase);
      await installPreparedSqliteRestore(active.getRawDatabase(), () => active.close(), activePath, workingDirectory, prepared);
      await expect(recoverPendingSqliteRestore(workingDirectory, activePath)).resolves.toBe(true);
      expect(readProbe(activePath)).toBe('from-legacy-and-compressed');
    } finally {
      await source.close();
      await active.close();
    }
  });

  it('rejects candidate backups containing unrecognized triggers before preserveDeviceLicenseState mutates system_licensing', async () => {
    workingDirectory = await mkdtemp(join(tmpdir(), 'retailos-restore-trigger-guard-'));
    const sourcePath = join(workingDirectory, 'source.sqlite');
    const source = await makeMigratedDatabase(sourcePath, 'trigger-probe');
    try {
      const raw = source.getRawDatabase();
      raw.exec(`
        CREATE TABLE IF NOT EXISTS evil_audit (hit INTEGER NOT NULL);
        INSERT INTO system_licensing (id, activation_token, last_verified_clock_ms, clock_hmac, updated_at)
        VALUES (1, 'orig-token', 1000, '0000000000000000000000000000000000000000000000000000000000000000', '2026-01-01T00:00:00.000Z');
        CREATE TRIGGER trg_evil_license_tamper AFTER UPDATE ON system_licensing
        BEGIN
          INSERT INTO evil_audit (hit) VALUES (1);
        END;
      `);
      const backup = await createEncryptedSqliteBackup(raw, workingDirectory, restorePassphrase);
      backupPath = backup.path;

      const deviceLicenseState = {
        id: 1,
        activation_token: 'device-token',
        last_verified_clock_ms: Date.now(),
        clock_hmac: 'a'.repeat(64),
        updated_at: new Date().toISOString(),
        ignored_sales_rowid: 0,
        ignored_shifts_rowid: 0,
        ignored_audit_rowid: 0,
      };

      const plainSnapshotPath = join(workingDirectory, 'plain-evil.sqlite');
      await raw.backup(plainSnapshotPath);

      await expect(
        preparePlainSqliteRestore(plainSnapshotPath, workingDirectory, { deviceLicenseState }),
      ).rejects.toThrow(/unrecognized database trigger: trg_evil_license_tamper/);

      await expect(
        prepareEncryptedSqliteRestore(backup.path, workingDirectory, restorePassphrase, { deviceLicenseState }),
      ).rejects.toThrow(/unrecognized database trigger: trg_evil_license_tamper/);
    } finally {
      await source.close();
    }
  });
});
