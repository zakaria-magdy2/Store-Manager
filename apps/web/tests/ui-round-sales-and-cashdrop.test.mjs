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

test('GET /api/sales returns preDiscount, discounts, and preDiscountNetSales and reconciles 100% with P&L and Trial Balance', async () => {
  const dataDir = await createTestTempDir('retailos-sales-prediscount-');
  const port = await getFreePort();
  const issuedMs = Date.now() - 60_000;
  const expiresMs = issuedMs + 7 * 24 * 60 * 60 * 1000;

  process.env.NODE_ENV = 'test';
  process.env.PORT = String(port);
  process.env.RETAILOS_DATA_DIR = dataDir;
  process.env.RETAILOS_DB_PATH = join(dataDir, 'retailos.sqlite');
  process.env.RETAILOS_COMPANY_NAME = 'متجر المصالحة';
  process.env.RETAILOS_COMPANY_CODE = 'RECON1';
  process.env.RETAILOS_CURRENCY = 'EGP';
  process.env.RETAILOS_STORE_NAME = 'الفرع الرئيسي';

  const app = await createServerApp({
    host: '127.0.0.1',
    port,
    dataDir,
    watermarkSecret: randomBytes(32).toString('hex'),
    dailyBackupSecret: randomBytes(32).toString('base64url'),
    betaTrialConfig: {
      enabled: true,
      autoLogin: true,
      issuedAt: new Date(issuedMs).toISOString(),
      expiresAt: new Date(expiresMs).toISOString(),
    },
  });

  try {
    const baseUrl = app.origin;
    const headers = { Origin: baseUrl, 'Content-Type': 'application/json' };

    const bootRes = await fetch(`${baseUrl}/api/bootstrap`);
    assert.equal(bootRes.status, 200);

    const initData = await (await fetch(`${baseUrl}/api/data`)).json();
    const storeId = initData.selectedStoreId;

    const catRes = await fetch(`${baseUrl}/api/categories`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'ملابس' }),
    });
    assert.equal(catRes.status, 201);
    const cat = await catRes.json();

    const supRes = await fetch(`${baseUrl}/api/suppliers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'مورد الجملة' }),
    });
    assert.equal(supRes.status, 201);
    const sup = await supRes.json();

    // Purchase 10 units @ 200.00 EGP cost (20000 minor), retail 500.00 EGP (50000 minor)
    const purRes = await fetch(`${baseUrl}/api/purchases`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        supplierId: sup.id,
        storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'INV-PRE-01',
        totalAmount: '200000',
        paidAmount: '200000',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'جاكيت شتوي',
          sku: 'JKT-500',
          categoryId: cat.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['L'] }],
          variants: [{ sku: 'JKT-500-L', attributes: { option_1: 'L' }, quantity: '10', unitCost: '20000', retailPrice: '50000', reorderPoint: '2' }],
        }],
      }),
    });
    assert.equal(purRes.status, 201);

    const refreshed = await (await fetch(`${baseUrl}/api/data`)).json();
    const variantId = refreshed.products[0].variants[0].id;

    const shiftRes = await fetch(`${baseUrl}/api/shifts/start`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ storeId, openingCash: '0' }),
    });
    assert.equal(shiftRes.status, 201);

    // Sale #1: 2 units @ 500.00 EGP = 1,000.00 EGP subtotal, cartDiscount = 150.00 EGP (15000 minor) -> sale.total = 850.00 EGP (85000)
    const sale1Res = await fetch(`${baseUrl}/api/checkout`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId, quantity: '2' }],
        cartDiscount: '15000',
        paymentMethod: 'CASH',
        amountPaidMinor: '85000',
      }),
    });
    assert.equal(sale1Res.status, 201);
    const sale1 = await sale1Res.json();
    assert.equal(sale1.subtotal.amount, '100000');
    assert.equal(sale1.discountTotal.amount, '15000');
    assert.equal(sale1.total.amount, '85000');

    // Sale #2: 1 unit @ 500.00 EGP, zero discount -> subtotal = 50000, total = 50000
    const sale2Res = await fetch(`${baseUrl}/api/checkout`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId, quantity: '1' }],
        paymentMethod: 'CASH',
        amountPaidMinor: '50000',
      }),
    });
    assert.equal(sale2Res.status, 201);

    // Return 1 unit from Sale #1 -> pro-rata refund = 425.00 EGP (42500 minor)
    const sale1ItemId = sale1.items[0].id;
    const retRes = await fetch(`${baseUrl}/api/sales/${sale1.id}/returns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        storeId,
        idempotencyKey: randomUUID(),
        paymentMethod: 'CASH',
        items: [{ originalSaleItemId: sale1ItemId, quantity: '1' }],
      }),
    });
    assert.equal(retRes.status, 201);

    // Verify GET /api/sales summary & rows
    const salesRes = await fetch(`${baseUrl}/api/sales?storeId=${encodeURIComponent(storeId)}&limit=50&offset=0`);
    assert.equal(salesRes.status, 200);
    const { payload } = await salesRes.json();
    const { summary, sales } = payload;

    // Pre-discount = 100000 + 50000 = 150000 (1,500.00 EGP)
    // Discounts = 15000 (150.00 EGP)
    // Returns = 42500 (425.00 EGP)
    // Pre-discount minus returns = 150000 - 42500 = 107500 (1,075.00 EGP)
    // Net sales (after discounts & returns) = 150000 - 15000 - 42500 = 92500 (925.00 EGP)
    assert.equal(summary.preDiscount.amount, '150000');
    assert.equal(summary.discounts.amount, '15000');
    assert.equal(summary.returnsTotal.amount, '42500');
    assert.equal(summary.preDiscountNetSales.amount, '107500');
    assert.equal(summary.grossSales.amount, '135000');
    assert.equal(summary.netSales.amount, '92500');

    // Sum of row (subtotal - returnedAmount) matches summary.preDiscountNetSales
    const rowPreDiscountNetSum = sales.reduce(
      (acc, s) => acc + BigInt(s.subtotal.amount) - BigInt(s.returnedAmount?.amount ?? '0'),
      0n,
    );
    assert.equal(rowPreDiscountNetSum.toString(), summary.preDiscountNetSales.amount);

    // Reconcile 100% with Profit & Loss
    const today = new Date().toISOString().slice(0, 10);
    const plRes = await fetch(`${baseUrl}/api/reports/profit-loss?storeId=${encodeURIComponent(storeId)}&from=2020-01-01&to=${today}`);
    assert.equal(plRes.status, 200);
    const { profitLoss } = await plRes.json();

    assert.equal(profitLoss.grossSales.amount, summary.preDiscount.amount);
    assert.equal(profitLoss.discounts.amount, summary.discounts.amount);
    assert.equal(profitLoss.returns.amount, summary.returnsTotal.amount);
    assert.equal(profitLoss.netSales.amount, summary.netSales.amount);
    assert.equal(
      BigInt(profitLoss.grossSales.amount) - BigInt(profitLoss.discounts.amount) - BigInt(profitLoss.returns.amount),
      BigInt(profitLoss.netSales.amount),
    );

    // Reconcile Trial Balance
    const tbRes = await fetch(`${baseUrl}/api/reports/trial-balance?storeId=${encodeURIComponent(storeId)}`);
    assert.equal(tbRes.status, 200);
    const tb = await tbRes.json();
    assert.equal(tb.totals.isBalanced, true);
  } finally {
    await app.shutdown();
    await cleanupTempDir(dataDir);
  }
});
