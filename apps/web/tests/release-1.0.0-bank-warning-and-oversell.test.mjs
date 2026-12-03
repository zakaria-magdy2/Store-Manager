import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import { createServerApp } from '../server.mjs';
import { cleanupTempDir, createTestTempDir } from './e2e-server-harness.mjs';

const require = createRequire(new URL('../../../packages/infrastructure/package.json', import.meta.url));
const Database = require('better-sqlite3');

async function getFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const probe = createNetServer();
    probe.once('error', rejectPort);
    probe.listen(0, '127.0.0.1', () => {
      const addr = probe.address();
      const chosen = typeof addr === 'object' && addr ? addr.port : 0;
      probe.close(() => resolvePort(chosen));
    });
  });
}

function signLicenseToken(privateKeyPem, payload) {
  const payloadB64u = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = `ROS1.${payloadB64u}`;
  const sigB64u = sign(null, Buffer.from(signingInput, 'utf8'), privateKeyPem).toString('base64url');
  return `${signingInput}.${sigB64u}`;
}

test('API oversell: POST /api/checkout with quantity > stock returns 400 Arabic error and leaves inventory and ledger unchanged', async () => {
  const dataDir = await createTestTempDir('retailos-oversell-api-');
  const dbPath = join(dataDir, 'retailos.sqlite');
  const freePort = await getFreePort();
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const machineId = 'ROS-ABCD-2345-WXYZ';

  process.env.NODE_ENV = 'test';
  process.env.PORT = String(freePort);
  process.env.RETAILOS_DATA_DIR = dataDir;
  process.env.RETAILOS_DB_PATH = dbPath;
  process.env.RETAILOS_COMPANY_NAME = 'شركة اختبار تجاوز المخزون';
  process.env.RETAILOS_COMPANY_CODE = 'OVRSELL';
  process.env.RETAILOS_CURRENCY = 'EGP';
  process.env.RETAILOS_STORE_NAME = 'الفرع الرئيسي';

  const app = await createServerApp({
    host: '127.0.0.1',
    port: freePort,
    dataDir,
    watermarkSecret: randomBytes(32).toString('hex'),
    dailyBackupSecret: 'oversell-test-daily-secret-1234',
    onDailyBackupSecretUpdate: () => ({ ok: true }),
    licensePublicKey: publicKey,
    licenseIdentityProvider: () => ({ machineId, isHardwareBacked: true }),
  });

  const baseUrl = app.origin;
  let sessionCookie = '';
  const api = async (path, opts = {}) => {
    const headers = {
      Origin: baseUrl,
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(sessionCookie ? { Cookie: sessionCookie } : {}),
      ...(opts.headers ?? {}),
    };
    const res = await fetch(`${baseUrl}${path}`, { ...opts, headers });
    const setCookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    if (setCookie) sessionCookie = setCookie;
    const txt = await res.text();
    return {
      status: res.status,
      body: txt ? JSON.parse(txt) : null,
    };
  };

  try {
    const licToken = signLicenseToken(privateKey, {
      licenseId: randomUUID(),
      customerName: 'Oversell Test Store',
      machineId,
      issuedAt: new Date(Date.now() - 86400_000).toISOString(),
      expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString(),
      planName: 'Annual',
    });
    assert.equal((await api('/api/license/activate', { method: 'POST', body: JSON.stringify({ token: licToken }) })).status, 200);

    const setupRes = await api('/api/setup', {
      method: 'POST',
      body: JSON.stringify({
        ownerName: 'المالك',
        ownerUsername: 'owner_oversell',
        password: 'OwnerOversell2026!',
      }),
    });
    assert.equal(setupRes.status, 201);

    const loginRes = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'owner_oversell', password: 'OwnerOversell2026!' }),
    });
    assert.equal(loginRes.status, 200);

    const initialData = await api('/api/data');
    assert.equal(initialData.status, 200);
    const storeId = initialData.body.selectedStoreId;

    const supRes = await api('/api/suppliers', {
      method: 'POST',
      body: JSON.stringify({ name: 'مورد اختبار البيع الزائد', phone: '01055554444' }),
    });
    assert.equal(supRes.status, 201);

    const purRes = await api('/api/purchases', {
      method: 'POST',
      body: JSON.stringify({
        idempotencyKey: randomUUID(),
        supplierId: supRes.body.id,
        storeId,
        invoiceNumber: 'OVR-PUR-1',
        paymentMethod: 'CASH',
        totalAmount: '60000',
        paidAmount: '60000',
        items: [],
        newProducts: [
          {
            name: 'حذاء اختبار المخزون',
            sku: 'OVR-SHOE-01',
            options: [],
            variants: [
              {
                sku: 'OVR-SHOE-01',
                attributes: {},
                quantity: '3',
                unitCost: '20000',
                retailPrice: '35000',
                reorderPoint: '1',
              },
            ],
          },
        ],
      }),
    });
    assert.equal(purRes.status, 201);

    const shiftRes = await api('/api/shifts/start', {
      method: 'POST',
      body: JSON.stringify({ storeId, openingCash: '0' }),
    });
    assert.equal(shiftRes.status, 201);

    const beforeData = await api(`/api/data?storeId=${storeId}`);
    assert.equal(beforeData.status, 200);
    const product = beforeData.body.products.find((p) => p.sku === 'OVR-SHOE-01');
    assert.ok(product, 'Created product must exist');
    const variant = product.variants[0];
    assert.equal(variant.quantity, '3');

    const tbBefore = await api(`/api/reports/trial-balance?storeId=${storeId}`);
    assert.equal(tbBefore.status, 200);
    assert.equal(tbBefore.body.totals.isBalanced, true);

    const snapshotDb = () => {
      const db = new Database(dbPath, { readonly: true });
      try {
        const inv = db.prepare('SELECT quantity_on_hand FROM inventory_items WHERE store_id = ? AND variant_id = ?').get(storeId, variant.id);
        const movements = db.prepare('SELECT COUNT(*) AS cnt FROM stock_movements WHERE store_id = ?').get(storeId).cnt;
        const sales = db.prepare('SELECT COUNT(*) AS cnt FROM sales WHERE store_id = ?').get(storeId).cnt;
        const journalEntries = db.prepare('SELECT COUNT(*) AS cnt FROM journal_entries WHERE store_id = ?').get(storeId).cnt;
        const journalLines = db.prepare('SELECT COUNT(*) AS cnt FROM journal_lines').get().cnt;
        return {
          qtyOnHand: inv?.quantity_on_hand,
          movements,
          sales,
          journalEntries,
          journalLines,
        };
      } finally {
        db.close();
      }
    };

    const dbBefore = snapshotDb();
    assert.equal(dbBefore.qtyOnHand, 3);
    assert.equal(dbBefore.sales, 0);

    // Attempt oversell: request 4 units when only 3 are on hand
    const oversellRes = await api('/api/checkout', {
      method: 'POST',
      body: JSON.stringify({
        storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId: variant.id, quantity: '4' }],
        payments: [{ method: 'CASH', amount: '140000' }],
      }),
    });

    assert.equal(oversellRes.status, 400, `Expected 400 for oversell, got ${oversellRes.status}: ${JSON.stringify(oversellRes.body)}`);
    assert.equal(typeof oversellRes.body?.error, 'string');
    assert.match(oversellRes.body.error, /الكمية المطلوبة غير متوفرة في المخزون/);
    assert.match(oversellRes.body.error, /[\u0600-\u06FF]/);

    // Confirm inventory and ledger are completely unchanged
    const afterData = await api(`/api/data?storeId=${storeId}`);
    assert.equal(afterData.status, 200);
    const variantAfter = afterData.body.products.find((p) => p.sku === 'OVR-SHOE-01')?.variants?.[0];
    assert.equal(variantAfter?.quantity, '3');

    const dbAfter = snapshotDb();
    assert.deepEqual(dbAfter, dbBefore, 'SQLite inventory and ledger row counts must remain unchanged after failed oversell');

    const tbAfter = await api(`/api/reports/trial-balance?storeId=${storeId}`);
    assert.equal(tbAfter.status, 200);
    assert.equal(tbAfter.body.totals.isBalanced, true);
    assert.deepEqual(tbAfter.body.totals, tbBefore.body.totals, 'Trial Balance totals must be unchanged');
    assert.deepEqual(tbAfter.body.accounts, tbBefore.body.accounts, 'All GL account balances must be unchanged');
  } finally {
    await app.shutdown();
    await cleanupTempDir(dataDir);
  }
});
