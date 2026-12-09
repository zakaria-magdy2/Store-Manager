import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import { createServerApp } from '../server.mjs';
import { cleanupTempDir, createTestTempDir } from './e2e-server-harness.mjs';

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

test('GET /api/shifts counts a later-day return once in the returning shift without mutating the earlier closed shift', async () => {
  const dataDir = await createTestTempDir('retailos-shifts-crossday-return-');
  const port = await getFreePort();
  const baseMs = Date.now() - 10 * 24 * 60 * 60 * 1000;
  let clockMs = baseMs;

  process.env.NODE_ENV = 'test';
  process.env.PORT = String(port);
  process.env.RETAILOS_DATA_DIR = dataDir;
  process.env.RETAILOS_DB_PATH = join(dataDir, 'retailos.sqlite');
  process.env.RETAILOS_COMPANY_NAME = 'متجر فحص الشيفتات';
  process.env.RETAILOS_COMPANY_CODE = 'SHFT01';
  process.env.RETAILOS_CURRENCY = 'EGP';
  process.env.RETAILOS_STORE_NAME = 'الفرع الرئيسي';

  const app = await createServerApp({
    host: '127.0.0.1',
    port,
    dataDir,
    watermarkSecret: randomBytes(32).toString('hex'),
    dailyBackupSecret: randomBytes(32).toString('base64url'),
    nowProvider: () => clockMs,
    betaTrialConfig: {
      enabled: true,
      autoLogin: true,
      issuedAt: new Date(baseMs - 60_000).toISOString(),
      expiresAt: new Date(baseMs + 30 * 24 * 60 * 60 * 1000).toISOString(),
    },
  });

  try {
    const baseUrl = app.origin;
    const headers = { Origin: baseUrl, 'Content-Type': 'application/json' };
    const post = async (path, body) => {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      const json = await res.json();
      assert.equal(res.status, 201, `POST ${path} failed (${res.status}): ${JSON.stringify(json)}`);
      return json;
    };

    const bootRes = await fetch(`${baseUrl}/api/bootstrap`);
    assert.equal(bootRes.status, 200);
    const initData = await (await fetch(`${baseUrl}/api/data`)).json();
    const storeId = initData.selectedStoreId;

    const cat = await post('/api/categories', { name: 'معاطف' });
    const sup = await post('/api/suppliers', { name: 'مصنع النيل' });

    // Purchase 2 units @ 1,200.00 EGP cost (120000 minor), retail 2,000.00 EGP (200000 minor)
    await post('/api/purchases', {
      supplierId: sup.id,
      storeId,
      idempotencyKey: randomUUID(),
      invoiceNumber: 'INV-SH-01',
      totalAmount: '240000',
      paidAmount: '240000',
      paymentMethod: 'CASH',
      items: [],
      newProducts: [{
        name: 'بالطو صوف',
        sku: 'COAT-2000',
        categoryId: cat.id,
        options: [{ key: 'option_1', name: 'المقاس', values: ['XL'] }],
        variants: [{ sku: 'COAT-2000-XL', attributes: { option_1: 'XL' }, quantity: '2', unitCost: '120000', retailPrice: '200000', reorderPoint: '1' }],
      }],
    });

    const refreshed = await (await fetch(`${baseUrl}/api/data`)).json();
    const variantId = refreshed.products[0].variants[0].id;

    // Day 1: Open shift 1, record sale (subtotal 2,000, discount 200, COGS 1,200 -> net 1,800, profit 600), close shift 1
    clockMs = baseMs + 10_000;
    const shift1Start = await post('/api/shifts/start', { storeId, openingCash: '0' });
    const shift1Id = shift1Start.shift.id;

    clockMs += 60_000;
    const sale = await post('/api/checkout', {
      storeId,
      idempotencyKey: randomUUID(),
      items: [{ variantId, quantity: '1' }],
      cartDiscount: '20000',
      paymentMethod: 'CASH',
      amountPaidMinor: '180000',
    });

    clockMs += 60_000;
    const end1Res = await fetch(`${baseUrl}/api/shifts/end`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ shiftId: shift1Id, actualCash: '180000', handoverCash: '0' }),
    });
    assert.equal(end1Res.status, 200);

    // Day 5 (4 days later): Open shift 2, fully return Day-1 sale (refund 1,800), close shift 2
    clockMs = baseMs + 4 * 24 * 60 * 60 * 1000;
    const shift2Start = await post('/api/shifts/start', { storeId, openingCash: '180000' });
    const shift2Id = shift2Start.shift.id;

    clockMs += 60_000;
    await post(`/api/sales/${sale.id}/returns`, {
      storeId,
      idempotencyKey: randomUUID(),
      paymentMethod: 'CASH',
      items: [{ originalSaleItemId: sale.items[0].id, quantity: '1' }],
    });

    clockMs += 60_000;
    const end2Res = await fetch(`${baseUrl}/api/shifts/end`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ shiftId: shift2Id, actualCash: '0', handoverCash: '0' }),
    });
    assert.equal(end2Res.status, 200);

    // Query GET /api/shifts across both shifts
    const shiftsRes = await fetch(`${baseUrl}/api/shifts?storeId=${encodeURIComponent(storeId)}`);
    assert.equal(shiftsRes.status, 200);
    const { shifts, summary } = await shiftsRes.json();

    const earlierShift = shifts.find((s) => s.id === shift1Id);
    const laterShift = shifts.find((s) => s.id === shift2Id);
    assert.ok(earlierShift, 'Day-1 shift must be present');
    assert.ok(laterShift, 'Day-5 shift must be present');

    // Earlier closed shift is unchanged
    assert.equal(earlierShift.returnedTotal, '0');
    assert.equal(earlierShift.salesRevenue, '180000');
    assert.equal(earlierShift.grossProfit, '60000');

    // Later shift carries the refund once
    assert.equal(laterShift.returnedTotal, '180000');
    assert.equal(laterShift.salesRevenue, '-180000');
    assert.equal(laterShift.grossProfit, '-60000');

    // Grand totals: totalSales = 0, totalReturns = 1,800 (180000), totalProfit = 0
    assert.equal(summary.totalSales, '0');
    assert.equal(summary.totalReturns, '180000');
    assert.equal(summary.totalProfit, '0');
  } finally {
    await app.shutdown();
    await cleanupTempDir(dataDir);
  }
});
