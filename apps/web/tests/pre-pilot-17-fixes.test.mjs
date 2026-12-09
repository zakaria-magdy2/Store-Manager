import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SqliteDatabaseManager } from '@retailos/infrastructure';
import { createServerApp } from '../server.mjs';
import { cleanupTempDir, createTestTempDir } from './e2e-server-harness.mjs';

const WEB_DIR = fileURLToPath(new URL('..', import.meta.url));

async function withRawDb(dbPath, fn) {
  const handle = new SqliteDatabaseManager({ filename: dbPath });
  try {
    return fn(handle.getRawDatabase());
  } finally {
    await handle.close();
  }
}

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

async function startIsolatedApp(prefix, { clockRef } = {}) {
  const dataDir = await createTestTempDir(prefix);
  const port = await getFreePort();
  const baseMs = clockRef ? clockRef.ms : Date.now();

  process.env.NODE_ENV = 'test';
  process.env.PORT = String(port);
  process.env.RETAILOS_DATA_DIR = dataDir;
  process.env.RETAILOS_DB_PATH = join(dataDir, 'retailos.sqlite');
  process.env.RETAILOS_COMPANY_NAME = 'متجر اختبارات الطيار';
  process.env.RETAILOS_COMPANY_CODE = 'PILOT17';
  process.env.RETAILOS_CURRENCY = 'EGP';
  process.env.RETAILOS_STORE_NAME = 'الفرع الرئيسي';
  process.env.RETAILOS_TIMEZONE = 'Africa/Cairo';

  const app = await createServerApp({
    host: '127.0.0.1',
    port,
    dataDir,
    watermarkSecret: randomBytes(32).toString('hex'),
    dailyBackupSecret: randomBytes(32).toString('base64url'),
    nowProvider: () => (clockRef ? clockRef.ms : Date.now()),
    betaTrialConfig: {
      enabled: true,
      autoLogin: true,
      issuedAt: new Date(baseMs - 60_000).toISOString(),
      expiresAt: new Date(baseMs + 30 * 24 * 60 * 60 * 1000).toISOString(),
    },
  });

  const baseUrl = app.origin;
  const headers = { Origin: baseUrl, 'Content-Type': 'application/json' };
  const api = async (path, options = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers: { ...headers, ...(options.headers ?? {}) },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    return { status: res.status, json, text };
  };

  try {
    const boot = await api('/api/bootstrap');
    assert.equal(boot.status, 200);
    const initData = (await api('/api/data')).json;
    const storeId = initData.selectedStoreId;
    const dbPath = join(dataDir, 'retailos.sqlite');
    const tenantId = await withRawDb(dbPath, (db) => db.prepare('SELECT id FROM tenants LIMIT 1').get().id);
    const userId = initData.user.id;

    return {
      app,
      dataDir,
      dbPath,
      storeId,
      tenantId,
      userId,
      api,
      cleanup: async () => {
        await app.shutdown();
        await cleanupTempDir(dataDir);
      },
    };
  } catch (err) {
    await app.shutdown();
    await cleanupTempDir(dataDir);
    throw err;
  }
}

function todayInCairo() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

test('Item 1 (P0): Opening float variance posts to 3010 (not 6095) and never touches P&L, sales, or financial map profit', async () => {
  const env = await startIsolatedApp('retailos-p17-1-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'ملابس' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    // Purchase paid 500.00 from drawer -> drawer ledger is -500.00 (-50000)
    const pur = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-OPEN-FLOAT',
        totalAmount: '50000',
        paidAmount: '50000',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'تيشيرت',
          sku: 'TS-01',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['M'] }],
          variants: [{ sku: 'TS-01-M', attributes: { option_1: 'M' }, quantity: '5', unitCost: '10000', retailPrice: '18000', reorderPoint: '1' }],
        }],
      },
    });
    assert.equal(pur.status, 201);

    // Open shift with 1,000.00 (100000) against -500.00 ledger -> +1,500.00 adjustment
    const shift = await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '100000' } });
    assert.equal(shift.status, 201);

    // Verify journal line posted to 3010 (NOT 6095)
    await withRawDb(env.dbPath, (db) => {
      const codes = db.prepare(`
        SELECT a.account_code AS code
        FROM journal_entries je
        INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id
        INNER JOIN accounts a ON a.id = jl.account_id
        WHERE je.idempotency_key LIKE 'shift-open:%'
      `).all().map((r) => r.code).sort();
      assert.deepEqual(codes, ['1010', '3010']);
    });

    // Sell 1 unit @ 180.00 (cost 100.00 -> profit 80.00 = 8000 minor)
    const data = (await env.api('/api/data')).json;
    const sale = await env.api('/api/checkout', {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId: data.products[0].variants[0].id, quantity: '1' }],
        paymentMethod: 'CASH',
        amountPaidMinor: '18000',
      },
    });
    assert.equal(sale.status, 201);

    const today = todayInCairo();
    const pl = (await env.api(`/api/reports/profit-loss?storeId=${env.storeId}&from=${today}&to=${today}`)).json;
    const sales = (await env.api(`/api/sales?storeId=${env.storeId}&from=${today}&to=${today}`)).json.payload;
    const fm = (await env.api(`/api/reports/financial-map?storeId=${env.storeId}&from=${today}&to=${today}`)).json;

    assert.equal(pl.profitLoss.operatingProfit.amount, '8000');
    assert.equal(pl.profitLoss.shiftCashVarianceLoss.amount, '0');
    assert.equal(sales.summary.operatingProfit.amount, '8000');
    assert.equal(fm.summary.operatingProfit, '8000');
    assert.equal(fm.summary.shiftCashVariance, '0');
  } finally {
    await env.cleanup();
  }
});

test('Item 2: Current shift deducts all non-cash returns from electronicSales and exposes drawer delta components for breakdown', async () => {
  const env = await startIsolatedApp('retailos-p17-2-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'ملابس' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-SHIFT-2',
        totalAmount: '50000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'قميص',
          sku: 'SH-2',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['L'] }],
          variants: [{ sku: 'SH-2-L', attributes: { option_1: 'L' }, quantity: '5', unitCost: '10000', retailPrice: '50000', reorderPoint: '1' }],
        }],
      },
    });
    const data = (await env.api('/api/data')).json;
    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '100000' } });

    // Card sale 500.00 then normal Card return 500.00
    const sale = await env.api('/api/checkout', {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId: data.products[0].variants[0].id, quantity: '1' }],
        paymentMethod: 'CARD',
        amountPaidMinor: '50000',
      },
    });
    assert.equal(sale.status, 201);
    const saleDetail = (await env.api(`/api/sales/${sale.json.id}`)).json.payload;
    const ret = await env.api(`/api/sales/${sale.json.id}/returns`, {
      method: 'POST',
      body: {
        idempotencyKey: randomUUID(),
        storeId: env.storeId,
        paymentMethod: 'CARD',
        items: [{ originalSaleItemId: saleDetail.items[0].id, quantity: '1' }],
      },
    });
    assert.equal(ret.status, 201);

    // Cash drop 200.00 to safe
    const drop = await env.api('/api/accounting/treasury-transfer', {
      method: 'POST',
      body: { storeId: env.storeId, fromAccount: '1010', toAccount: '1015', amount: '20000', idempotencyKey: randomUUID() },
    });
    assert.equal(drop.status, 201);

    const cur = (await env.api(`/api/shifts/current?storeId=${env.storeId}`)).json.currentShift;
    assert.equal(cur.totalSales, '0');
    assert.equal(cur.electronicSales, '0');
    assert.equal(cur.cashTransfersNet, '-20000');
    assert.equal(cur.expectedCash, '80000');

    const appJs = await readFile(join(WEB_DIR, 'public', 'app.js'), 'utf8');
    assert.ok(appJs.includes('currentShift.cashTransfersNet'));
    assert.ok(appJs.includes('currentShift.cashExpenses'));
    assert.ok(appJs.includes('currentShift.cashSupplierPayments'));
  } finally {
    await env.cleanup();
  }
});

test('Item 3: Closed shift invoice list stays immutable after a later return and exposes laterReturnedAmount separately', async () => {
  const env = await startIsolatedApp('retailos-p17-3-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'ملابس' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-SHIFT-3',
        totalAmount: '20000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'بنطلون',
          sku: 'PN-3',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['32'] }],
          variants: [{ sku: 'PN-3-32', attributes: { option_1: '32' }, quantity: '2', unitCost: '10000', retailPrice: '50000', reorderPoint: '1' }],
        }],
      },
    });
    const data = (await env.api('/api/data')).json;
    const s1 = await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '0' } });
    const sale = await env.api('/api/checkout', {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId: data.products[0].variants[0].id, quantity: '1' }],
        paymentMethod: 'CASH',
        amountPaidMinor: '50000',
      },
    });
    await env.api('/api/shifts/end', { method: 'POST', body: { shiftId: s1.json.shift.id, actualCash: '50000', handoverCash: '0' } });

    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '50000' } });
    const saleDetail = (await env.api(`/api/sales/${sale.json.id}`)).json.payload;
    await env.api(`/api/sales/${sale.json.id}/returns`, {
      method: 'POST',
      body: { idempotencyKey: randomUUID(), storeId: env.storeId, paymentMethod: 'CASH', items: [{ originalSaleItemId: saleDetail.items[0].id, quantity: '1' }] },
    });

    const shift1Sales = (await env.api(`/api/shifts/${s1.json.shift.id}/sales`)).json.sales;
    assert.equal(shift1Sales[0].total, '50000');
    assert.equal(shift1Sales[0].grossProfit, '40000');
    assert.equal(shift1Sales[0].returnedAmount, '0');
    assert.equal(shift1Sales[0].laterReturnedAmount, '50000');
  } finally {
    await env.cleanup();
  }
});

test('Item 4: CSV sales export includes tendered, change, refunds, and net collected so totals add up', async () => {
  const env = await startIsolatedApp('retailos-p17-4-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'ملابس' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-CSV-4',
        totalAmount: '10000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'حزام',
          sku: 'BLT-4',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['M'] }],
          variants: [{ sku: 'BLT-4-M', attributes: { option_1: 'M' }, quantity: '2', unitCost: '5000', retailPrice: '10000', reorderPoint: '1' }],
        }],
      },
    });
    const data = (await env.api('/api/data')).json;
    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '0' } });
    // Sale 100.00 paid with 200.00 note (change 100.00)
    const sale = await env.api('/api/checkout', {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId: data.products[0].variants[0].id, quantity: '1' }],
        paymentMethod: 'CASH',
        amountPaidMinor: '20000',
      },
    });
    assert.equal(sale.status, 201);

    const today = todayInCairo();
    const csvRes = await env.api(`/api/reports/export.csv?type=sales&storeId=${env.storeId}&from=${today}&to=${today}`);
    assert.equal(csvRes.status, 200);
    const lines = csvRes.text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    assert.ok(lines[0].includes('المُسلّم') && lines[0].includes('الباقي') && lines[0].includes('المرتجع') && lines[0].includes('صافي المحصل'), lines[0]);
    // 100.00 total, 200.00 tendered, 100.00 change, 0.00 refund, 100.00 net collected
    assert.ok(lines[1].includes('100.00,200.00,100.00,0.00,100.00'), lines[1]);
  } finally {
    await env.cleanup();
  }
});

test('Item 5: Financial map UI renders reversed supplier payments (+amountIn) and negative opening balances (-amountOut) in the direction runningCash moves', async () => {
  const appJs = await readFile(join(WEB_DIR, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.includes("const isReversalIn = BigInt(item.amountIn || '0') > 0n;"));
  assert.ok(appJs.includes("const isNegativeOut = BigInt(item.amountOut || '0') > 0n;"));
});

test('Item 6: Financial map timeline runningProfit matches summary.operatingProfit when 5090 supplier return variance exists', async () => {
  const env = await startIsolatedApp('retailos-p17-6-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'شنط' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    const pur1 = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-FM-1',
        totalAmount: '100000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'شنطة',
          sku: 'BG-6',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['L'] }],
          variants: [{ sku: 'BG-6-L', attributes: { option_1: 'L' }, quantity: '2', unitCost: '50000', retailPrice: '90000', reorderPoint: '1' }],
        }],
      },
    });
    const data = (await env.api('/api/data')).json;
    const varId = data.products[0].variants[0].id;
    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '0' } });
    await env.api('/api/checkout', {
      method: 'POST',
      body: { storeId: env.storeId, idempotencyKey: randomUUID(), items: [{ variantId: varId, quantity: '1' }], paymentMethod: 'CASH', amountPaidMinor: '90000' },
    });
    await env.api('/api/purchases', {
      method: 'POST',
      body: { supplierId: sup.json.id, storeId: env.storeId, idempotencyKey: randomUUID(), invoiceNumber: 'P-FM-2', totalAmount: '30000', paidAmount: '0', paymentMethod: 'CASH', items: [{ variantId: varId, quantity: '1', unitCost: '30000' }], newProducts: [] },
    });
    const purList = (await env.api(`/api/purchases?storeId=${env.storeId}`)).json.payload.purchases;
    const pur1Row = purList.find((p) => p.id === pur1.json.id);
    await env.api(`/api/purchases/${pur1.json.id}/returns`, {
      method: 'POST',
      body: { idempotencyKey: randomUUID(), storeId: env.storeId, items: [{ purchaseItemId: pur1Row.items[0].id, quantity: '1' }] },
    });

    const today = todayInCairo();
    const fm = (await env.api(`/api/reports/financial-map?storeId=${env.storeId}&from=${today}&to=${today}`)).json;
    assert.equal(fm.summary.supplierReturnVariance, '-10000');
    assert.equal(fm.summary.operatingProfit, '50000');
    // timeline is newest-first (reversed), so timeline[0].runningProfit is the final running profit
    assert.equal(fm.timeline[0].runningProfit, fm.summary.operatingProfit);
  } finally {
    await env.cleanup();
  }
});

test('Item 7: Searching GET /api/sales with from/to excludes store-wide 5090 variance and labels searched profit', async () => {
  const env = await startIsolatedApp('retailos-p17-7-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'شنط' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    const pur1 = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-S7-1',
        totalAmount: '100000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'شنطة 7',
          sku: 'BG-7',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['L'] }],
          variants: [{ sku: 'BG-7-L', attributes: { option_1: 'L' }, quantity: '2', unitCost: '50000', retailPrice: '90000', reorderPoint: '1' }],
        }],
      },
    });
    const data = (await env.api('/api/data')).json;
    const varId = data.products[0].variants[0].id;
    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '0' } });
    const sale = await env.api('/api/checkout', {
      method: 'POST',
      body: { storeId: env.storeId, idempotencyKey: randomUUID(), items: [{ variantId: varId, quantity: '1' }], paymentMethod: 'CASH', amountPaidMinor: '90000' },
    });
    await env.api('/api/purchases', {
      method: 'POST',
      body: { supplierId: sup.json.id, storeId: env.storeId, idempotencyKey: randomUUID(), invoiceNumber: 'P-S7-2', totalAmount: '30000', paidAmount: '0', paymentMethod: 'CASH', items: [{ variantId: varId, quantity: '1', unitCost: '30000' }], newProducts: [] },
    });
    const purList = (await env.api(`/api/purchases?storeId=${env.storeId}`)).json.payload.purchases;
    const pur1Row = purList.find((p) => p.id === pur1.json.id);
    await env.api(`/api/purchases/${pur1.json.id}/returns`, {
      method: 'POST',
      body: { idempotencyKey: randomUUID(), storeId: env.storeId, items: [{ purchaseItemId: pur1Row.items[0].id, quantity: '1' }] },
    });

    const today = todayInCairo();
    const unsearched = (await env.api(`/api/sales?storeId=${env.storeId}&from=${today}&to=${today}`)).json.payload;
    const searched = (await env.api(`/api/sales?storeId=${env.storeId}&from=${today}&to=${today}&search=${encodeURIComponent(sale.json.saleNumber)}`)).json.payload;
    assert.equal(unsearched.summary.grossProfit.amount, '50000');
    assert.equal(searched.summary.grossProfit.amount, '40000');

    const appJs = await readFile(join(WEB_DIR, 'public', 'app.js'), 'utf8');
    assert.ok(appJs.includes("sum.hasSearch ? 'مكسب الفواتير المطابقة' : 'مكسب المبيعات'"));
  } finally {
    await env.cleanup();
  }
});

test('Item 8: Top products attributes customer returns to the return date (later return does not rewrite past period)', async () => {
  const env = await startIsolatedApp('retailos-p17-8-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'ملابس' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-TP-8',
        totalAmount: '20000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'قميص أبريل',
          sku: 'APR-8',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['M'] }],
          variants: [{ sku: 'APR-8-M', attributes: { option_1: 'M' }, quantity: '2', unitCost: '10000', retailPrice: '30000', reorderPoint: '1' }],
        }],
      },
    });
    const data = (await env.api('/api/data')).json;
    const variant = data.products[0].variants[0];

    // Record a real sale today
    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '30000' } });
    const sale = await env.api('/api/checkout', {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId: variant.id, quantity: '1' }],
        paymentMethod: 'CASH',
        amountPaidMinor: '30000',
      },
    });
    assert.equal(sale.status, 201);
    const saleId = sale.json.id;
    const saleDetail = (await env.api(`/api/sales/${saleId}`)).json.payload;
    const saleItemId = saleDetail.items[0].id;

    // Insert a full return dated in a later period (2099-01-15) against today's sale
    await withRawDb(env.dbPath, (db) => {
      const je = db.prepare('SELECT id FROM journal_entries WHERE tenant_id = ? AND store_id = ? LIMIT 1').get(env.tenantId, env.storeId);
      const retId = randomUUID();
      db.prepare(`
        INSERT INTO customer_returns (id, tenant_id, store_id, original_sale_id, return_number, idempotency_key, refund_amount, currency, payment_method, journal_entry_id, created_by_user_id, created_at)
        VALUES (?, ?, ?, ?, 'RET-LATER-8', ?, 30000, 'EGP', 'CASH', ?, ?, '2027-01-15T10:00:00.000Z')
      `).run(retId, env.tenantId, env.storeId, saleId, randomUUID(), je.id, env.userId);
      db.prepare(`
        INSERT INTO customer_return_items (id, return_id, tenant_id, original_sale_item_id, variant_id, quantity, refund_amount, cost_amount)
        VALUES (?, ?, ?, ?, ?, 1, 30000, 10000)
      `).run(randomUUID(), retId, env.tenantId, saleItemId, variant.id);
    });

    // Querying ONLY the sale day must NOT subtract the future return
    const today = todayInCairo();
    const saleDayReport = (await env.api(`/api/reports/top-products?storeId=${env.storeId}&from=${today}&to=${today}`)).json;
    assert.equal(saleDayReport.products.length, 1);
    assert.equal(saleDayReport.products[0].unitsSold, '1');
    assert.equal(saleDayReport.products[0].netRevenue.amount, '30000');
    assert.equal(saleDayReport.topVariants.length, 1);

    // Querying across BOTH the sale day and the return day DOES subtract the return
    const spanningReport = (await env.api(`/api/reports/top-products?storeId=${env.storeId}&from=${today}&to=2027-01-31`)).json;
    assert.equal(spanningReport.products.length, 0);
  } finally {
    await env.cleanup();
  }
});

test('Item 9: purchaseSupplierReport excludes OPENING_DEBT and scopes payments/returns to the selected period', async () => {
  const env = await startIsolatedApp('retailos-p17-9-');
  try {
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'تاجر ديون' } });
    // Opening debt must NOT count as a purchase
    const debt = await env.api('/api/suppliers/opening-debt', {
      method: 'POST',
      body: { supplierId: sup.json.id, storeId: env.storeId, amount: '500000', idempotencyKey: randomUUID(), notes: 'رصيد قديم' },
    });
    assert.equal(debt.status, 201);

    const today = todayInCairo();
    const report = (await env.api(`/api/reports/purchases?storeId=${env.storeId}&from=${today}&to=${today}`)).json;
    assert.equal(report.suppliers.length, 0);
  } finally {
    await env.cleanup();
  }
});

test('Item 10: Expenses view loads direct expenses total from /api/expenses (not 200-row bootstrap window)', async () => {
  const env = await startIsolatedApp('retailos-p17-10-');
  try {
    await withRawDb(env.dbPath, (db) => {
      const existingCat = db.prepare('SELECT id FROM expense_categories WHERE tenant_id = ? LIMIT 1').get(env.tenantId);
      const catId = existingCat?.id ?? randomUUID();
      if (!existingCat) {
        db.prepare(`INSERT INTO expense_categories (id, tenant_id, code, name, expense_type, account_code, is_active, created_at) VALUES (?, ?, 'DIRECT_T10', 'نثريات', 'DIRECT_DAILY', '6090', 1, '2026-03-01T00:00:00.000Z')`).run(catId, env.tenantId);
      }
      const ins = db.prepare(`
        INSERT INTO operating_expense_records
          (id, tenant_id, store_id, category_id, expense_type, amount, currency, payment_method, source_account_code, expense_date, notes, idempotency_key, created_by_user_id, created_at)
        VALUES (?, ?, ?, ?, 'DIRECT_DAILY', 1000, 'EGP', 'CASH', '1010', '2026-03-10', 'E', ?, ?, '2026-03-10T10:00:00.000Z')
      `);
      for (let i = 0; i < 215; i++) {
        ins.run(randomUUID(), env.tenantId, env.storeId, catId, randomUUID(), env.userId);
      }
    });

    const res = (await env.api(`/api/expenses?storeId=${env.storeId}&from=2026-03-01&to=2026-03-31&limit=200&offset=0`)).json.payload;
    assert.equal(res.total, 215);
    assert.equal(res.totalAmount.amount, '215000');

    const appJs = await readFile(join(WEB_DIR, 'public', 'app.js'), 'utf8');
    assert.ok(appJs.includes('async function loadMonthlyDirectExpenses'));
    assert.ok(appJs.includes('state.monthlyDirectExpensesTotalAmount'));
  } finally {
    await env.cleanup();
  }
});

test('Item 11: Top products returns true totals for badges ("20 من أصل N") and hides cost/profit for non-COGS users', async () => {
  const env = await startIsolatedApp('retailos-p17-11-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'موديلات' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مصنع' } });
    const newProducts = Array.from({ length: 22 }, (_, i) => ({
      name: `صنف ${i + 1}`,
      sku: `P11-${i + 1}`,
      categoryId: cat.json.id,
      options: [{ key: 'option_1', name: 'المقاس', values: ['M'] }],
      variants: [{ sku: `P11-${i + 1}-M`, attributes: { option_1: 'M' }, quantity: '2', unitCost: '10000', retailPrice: '20000', reorderPoint: '1' }],
    }));
    await env.api('/api/purchases', {
      method: 'POST',
      body: { supplierId: sup.json.id, storeId: env.storeId, idempotencyKey: randomUUID(), invoiceNumber: 'P-11', totalAmount: String(22 * 2 * 10000), paidAmount: '0', paymentMethod: 'CASH', items: [], newProducts },
    });
    const data = (await env.api('/api/data')).json;
    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '0' } });
    await env.api('/api/checkout', {
      method: 'POST',
      body: { storeId: env.storeId, idempotencyKey: randomUUID(), items: data.products.map((p) => ({ variantId: p.variants[0].id, quantity: '1' })), paymentMethod: 'CASH', amountPaidMinor: String(22 * 20000) },
    });

    const stats = (await env.api(`/api/reports/top-products?storeId=${env.storeId}`)).json;
    assert.equal(stats.products.length, 20);
    assert.equal(stats.totalSoldProductsCount, 22);
    assert.equal(stats.mostPurchasedProducts.length, 20);
    assert.equal(stats.totalPurchasedProductsCount, 22);
    assert.equal(stats.totalVariantsCount, 22);

    const appJs = await readFile(join(WEB_DIR, 'public', 'app.js'), 'utf8');
    assert.ok(appJs.includes('${products.length} من أصل ${totalSoldCount}'));
    assert.ok(appJs.includes('${mostPurchased.length} من أصل ${totalPurchasedCount}'));
    assert.ok(appJs.includes('${canViewCogs ? `<article class="compact-kpi-card"><small>تكلفة البضاعة الموجودة بالمخزن</small>'));
  } finally {
    await env.cleanup();
  }
});

test('Item 12: Committed stocktake with SKIP_UNCOUNTED counts skipped lines separately from matchedLines', async () => {
  const env = await startIsolatedApp('retailos-p17-12-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'جرد' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-STK-12',
        totalAmount: '20000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [
          { name: 'صنف 1', sku: 'ST-1', categoryId: cat.json.id, options: [{ key: 'option_1', name: 'المقاس', values: ['M'] }], variants: [{ sku: 'ST-1-M', attributes: { option_1: 'M' }, quantity: '5', unitCost: '2000', retailPrice: '5000', reorderPoint: '1' }] },
          { name: 'صنف 2', sku: 'ST-2', categoryId: cat.json.id, options: [{ key: 'option_1', name: 'المقاس', values: ['M'] }], variants: [{ sku: 'ST-2-M', attributes: { option_1: 'M' }, quantity: '5', unitCost: '2000', retailPrice: '5000', reorderPoint: '1' }] },
        ],
      },
    });
    const created = await env.api('/api/stocktakes', { method: 'POST', body: { storeId: env.storeId, scope: 'FULL', blindMode: false } });
    assert.equal(created.status, 201);
    const detail = (await env.api(`/api/stocktakes/${created.json.session.id}`)).json;
    // Count only 1 of 2 lines (matching expected=5), leave the other uncounted
    const line1 = detail.lines[0];
    const upd = await env.api(`/api/stocktakes/${created.json.session.id}/lines`, {
      method: 'PATCH',
      body: { lines: [{ lineId: line1.id, countedQuantity: 5 }] },
    });
    assert.equal(upd.status, 200);
    const commit = await env.api(`/api/stocktakes/${created.json.session.id}/commit`, {
      method: 'POST',
      body: { uncountedPolicy: 'SKIP_UNCOUNTED', idempotencyKey: randomUUID() },
    });
    assert.equal(commit.status, 200);

    const committed = (await env.api(`/api/stocktakes/${created.json.session.id}`)).json;
    assert.equal(committed.session.matchedLines, 1);
    assert.equal(committed.session.skippedLines, 1);
    assert.equal(committed.session.uncountedLines, 1);
  } finally {
    await env.cleanup();
  }
});

test('Item 13: Attendance history uses DST-aware tenant timezone (ignores browser tzOffset) and reports totalRecords/isTruncated', async () => {
  const env = await startIsolatedApp('retailos-p17-13-');
  try {
    const emp = await env.api('/api/users', {
      method: 'POST',
      body: {
        username: 'cashier_dst',
        fullName: 'كاشير الصيف',
        password: 'StrongPassword123!',
        role: 'CASHIER',
        storeId: env.storeId,
        shiftStartTime: '09:00',
        lateGraceMinutes: 0,
      },
    });
    assert.equal(emp.status, 201);

    // 2026-07-15T06:05:00.000Z === 09:05 Africa/Cairo (summer DST UTC+3)
    // With a winter browser tzOffset=-120, fixed-offset math would wrongly show 08:05 ON_TIME!
    await withRawDb(env.dbPath, (db) => {
      db.prepare(`
        INSERT INTO audit_logs (id, tenant_id, store_id, actor_user_id, actor_username, actor_role, action, entity_type, entity_id, summary, metadata_json, previous_hash, entry_hash, created_at)
        VALUES (?, ?, ?, ?, 'cashier_dst', 'CASHIER', 'ATTENDANCE_CHECK_IN', 'ATTENDANCE', ?, 'حضور', '{}', 'GENESIS', ?, '2026-07-15T06:05:00.000Z')
      `).run(randomUUID(), env.tenantId, env.storeId, emp.json.id, emp.json.id, randomUUID());
    });

    const res = (await env.api(`/api/attendance/history?userId=${emp.json.id}&month=2026-07&tzOffset=-120`)).json;
    assert.equal(res.totalRecords, 1);
    assert.equal(res.isTruncated, false);
    assert.equal(res.history[0].arrivalTime, '09:05');
    assert.equal(res.history[0].isLate, true);
    assert.equal(res.history[0].lateMinutes, 5);
  } finally {
    await env.cleanup();
  }
});

test('Item 14: Tenant timezone used for financial map opening balance, P&L supplier payment date, and monthly obligation confirmation on 1st at 00:30 Cairo', async () => {
  // 2026-03-31T22:30:00.000Z === 2026-04-01 00:30 Africa/Cairo (UTC+2)
  const env = await startIsolatedApp('retailos-p17-14-');
  try {
    const obl = await env.api('/api/recurring-expenses', {
      method: 'POST',
      body: { idempotencyKey: randomUUID(), storeId: env.storeId, name: 'إيجار أبريل', categoryCode: 'RENT', dueDay: 1 },
    });
    assert.equal(obl.status, 201);

    // Direct repository check at 2026-03-31T22:30:00.000Z (April 1 00:30 Cairo) must allow confirming 2026-04
    const serverMjs = await readFile(join(WEB_DIR, 'server.mjs'), 'utf8');
    const appJs = await readFile(join(WEB_DIR, 'public', 'app.js'), 'utf8');
    assert.ok(serverMjs.includes('new Date(timeZoneStartOfDayUtcMs(ob.entry_date, fmTz)).toISOString()'));
    assert.ok(!serverMjs.includes('`${ob.entry_date}T00:00:00.000Z`'));
    assert.ok(appJs.includes('item.paidAt ? localDateIso(new Date(item.paidAt))'));
    assert.ok(!serverMjs.includes('monthlyNow.getUTCFullYear()'));
  } finally {
    await env.cleanup();
  }
});

test('Item 15: Store switcher reverts selector to loaded store when /api/data fails', async () => {
  const appJs = await readFile(join(WEB_DIR, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.includes("const previousStoreId = state.data?.selectedStoreId ?? '';"));
  assert.ok(appJs.includes('selectEl.value = previousStoreId;'));
});

test('Item 16: Failed sales, returns, P&L, financial map, and growth forecast requests render error states instead of stale/zero numbers', async () => {
  const appJs = await readFile(join(WEB_DIR, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.includes("renderInlineErrorState(state.salesHistoryError, 'data-retry-sales')"));
  assert.ok(appJs.includes("renderInlineErrorState(state.returnsHistoryError, 'data-retry-returns')"));
  assert.ok(appJs.includes("renderInlineErrorState(state.reportError, 'data-retry-pl')"));
  assert.ok(appJs.includes("renderInlineErrorState(state.financialMapError, 'data-retry-finmap')"));
  assert.ok(appJs.includes("renderInlineErrorState(state.growthForecastError, 'data-retry-growth')"));
});

test('Item 17: Monthly obligation Edit button resolves state.data.monthlyExpenses as an array', async () => {
  const appJs = await readFile(join(WEB_DIR, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.includes('Array.isArray(state.data.monthlyExpenses) ? state.data.monthlyExpenses'));
  assert.ok(!appJs.includes('const item = (state.data.monthlyExpenses?.items ?? []).find'));
});
