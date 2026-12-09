import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SqliteDatabaseManager } from '@retailos/infrastructure';
import { createServerApp } from '../server.mjs';

const WEB_DIR = fileURLToPath(new URL('..', import.meta.url));

async function withRawDb(dbPath, fn) {
  const handle = new SqliteDatabaseManager({ filename: dbPath });
  try {
    return fn(handle.getRawDatabase());
  } finally {
    await handle.close();
  }
}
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

async function startIsolatedApp(prefix, { clockRef } = {}) {
  const dataDir = await createTestTempDir(prefix);
  const port = await getFreePort();
  const baseMs = clockRef ? clockRef.ms : Date.now();

  process.env.NODE_ENV = 'test';
  process.env.PORT = String(port);
  process.env.RETAILOS_DATA_DIR = dataDir;
  process.env.RETAILOS_DB_PATH = join(dataDir, 'retailos.sqlite');
  process.env.RETAILOS_COMPANY_NAME = 'متجر اختبارات ما قبل الإطلاق';
  process.env.RETAILOS_COMPANY_CODE = 'PRE15';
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

test('Item 1: POST /api/sales/:id/returns requires an open shift (returns 409 and writes no row)', async () => {
  const env = await startIsolatedApp('retailos-fix1-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'قمصان' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد 1' } });
    const pur = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-FIX1',
        totalAmount: '100000',
        paidAmount: '100000',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'قميص اختبار',
          sku: 'SHIRT-FIX1',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['L'] }],
          variants: [{ sku: 'SHIRT-FIX1-L', attributes: { option_1: 'L' }, quantity: '2', unitCost: '50000', retailPrice: '80000', reorderPoint: '1' }],
        }],
      },
    });
    assert.equal(pur.status, 201);
    const data = (await env.api('/api/data')).json;
    const variantId = data.products[0].variants[0].id;

    const shift = await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '100000' } });
    assert.equal(shift.status, 201);

    const sale = await env.api('/api/checkout', {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId, quantity: '1' }],
        paymentMethod: 'CASH',
        amountPaidMinor: '80000',
      },
    });
    assert.equal(sale.status, 201);

    const endShift = await env.api('/api/shifts/end', {
      method: 'POST',
      body: { shiftId: shift.json.shift.id, actualCash: '180000', handoverCash: '0' },
    });
    assert.equal(endShift.status, 200);

    const saleDetail = (await env.api(`/api/sales/${sale.json.id}`)).json.payload;
    const ret = await env.api(`/api/sales/${sale.json.id}/returns`, {
      method: 'POST',
      body: {
        idempotencyKey: randomUUID(),
        storeId: env.storeId,
        paymentMethod: 'CASH',
        items: [{ originalSaleItemId: saleDetail.items[0].id, quantity: '1' }],
      },
    });
    assert.equal(ret.status, 409);
    assert.match(String(ret.json?.error ?? ''), /شيفت/);

    await withRawDb(env.dbPath, (db) => {
      const cnt = db.prepare('SELECT COUNT(*) AS cnt FROM customer_returns').get().cnt;
      assert.equal(cnt, 0);
    });
  } finally {
    await env.cleanup();
  }
});

test('Item 2 & Item 10: P&L reports true 250 expense count / 12,000 total with 100/page, and paginates expenses & supplier payments independently', async () => {
  const env = await startIsolatedApp('retailos-fix2-10-');
  try {
    await withRawDb(env.dbPath, (db) => {
      const existingCat = db.prepare('SELECT id FROM expense_categories WHERE tenant_id = ? LIMIT 1').get(env.tenantId);
      const expCatId = existingCat?.id ?? randomUUID();
      if (!existingCat) {
        db.prepare(`
          INSERT INTO expense_categories (id, tenant_id, code, name, expense_type, account_code, is_active, created_at)
          VALUES (?, ?, 'MISC_TEST', 'نثريات اختبار', 'DIRECT_DAILY', '6090', 1, '2026-03-10T10:00:00.000Z')
        `).run(expCatId, env.tenantId);
      }

      // Insert 250 expenses totalling 12,000.00 EGP (1,200,000 minor = 250 * 4800)
      const insExp = db.prepare(`
        INSERT INTO operating_expense_records
          (id, tenant_id, store_id, category_id, expense_type, amount, currency, payment_method, source_account_code, expense_date, notes, idempotency_key, created_by_user_id, created_at)
        VALUES (?, ?, ?, ?, 'DIRECT_DAILY', 4800, 'EGP', 'CASH', '1010', '2026-03-15', ?, ?, ?, ?)
      `);
      for (let i = 0; i < 250; i++) {
        insExp.run(randomUUID(), env.tenantId, env.storeId, expCatId, `EXP-${i}`, randomUUID(), env.userId, `2026-03-15T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`);
      }
    });

    // Create 6 real supplier payments via API
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'توريد' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'تاجر تقسيط' } });
    const pur = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'SUP-P-1',
        totalAmount: '60000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'صنف تقسيط',
          sku: 'INST-01',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['M'] }],
          variants: [{ sku: 'INST-01-M', attributes: { option_1: 'M' }, quantity: '6', unitCost: '10000', retailPrice: '15000', reorderPoint: '1' }],
        }],
      },
    });
    assert.equal(pur.status, 201);
    for (let i = 0; i < 6; i++) {
      const pay = await env.api(`/api/purchases/${pur.json.id}/payments`, {
        method: 'POST',
        body: { idempotencyKey: randomUUID(), amount: '10000', paymentMethod: 'CASH', notes: `قسط ${i + 1}` },
      });
      assert.equal(pay.status, 201);
    }

    const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
    // Item 2: 250 rows totalling 12,000.00 (1200000 minor) with 100 per page
    const plPage1 = (await env.api(`/api/reports/profit-loss?storeId=${env.storeId}&from=2026-03-01&to=${todayIso}&expenseOffset=0&expenseLimit=100&supplierOffset=0&supplierLimit=2`)).json;
    assert.equal(plPage1.expenseItems.length, 100);
    assert.equal(plPage1.expenseItemsTotal, 250);
    assert.equal(plPage1.pagination.expenseItemsTotal, 250);
    assert.equal(plPage1.profitLoss.directExpenses.amount, '1200000');
    assert.equal(plPage1.supplierPayments.items.length, 2);
    assert.equal(plPage1.pagination.supplierPaymentsTotal, 6);

    // Item 10: Advancing expenseOffset does NOT move supplierPayments
    const plExpPage2 = (await env.api(`/api/reports/profit-loss?storeId=${env.storeId}&from=2026-03-01&to=${todayIso}&expenseOffset=100&expenseLimit=100&supplierOffset=0&supplierLimit=2`)).json;
    assert.equal(plExpPage2.pagination.expenseOffset, 100);
    assert.equal(plExpPage2.pagination.supplierOffset, 0);
    assert.deepEqual(
      plExpPage2.supplierPayments.items.map((x) => x.paidAt),
      plPage1.supplierPayments.items.map((x) => x.paidAt),
    );
    assert.notDeepEqual(
      plExpPage2.expenseItems.map((x) => x.notes),
      plPage1.expenseItems.map((x) => x.notes),
    );

    // Advancing supplierOffset does NOT move expenseItems
    const plSupPage2 = (await env.api(`/api/reports/profit-loss?storeId=${env.storeId}&from=2026-03-01&to=${todayIso}&expenseOffset=0&expenseLimit=100&supplierOffset=2&supplierLimit=2`)).json;
    assert.equal(plSupPage2.pagination.expenseOffset, 0);
    assert.equal(plSupPage2.pagination.supplierOffset, 2);
    assert.deepEqual(
      plSupPage2.expenseItems.map((x) => x.notes),
      plPage1.expenseItems.map((x) => x.notes),
    );
    assert.notDeepEqual(
      plSupPage2.supplierPayments.items.map((x) => x.paidAt),
      plPage1.supplierPayments.items.map((x) => x.paidAt),
    );
  } finally {
    await env.cleanup();
  }
});

test('Item 3: Dormant products computed from full soldProductIds set (>20 sold models)', async () => {
  const env = await startIsolatedApp('retailos-fix3-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'موديلات' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مصنع' } });
    const newProducts = [];
    for (let i = 1; i <= 30; i++) {
      const code = `MOD-${String(i).padStart(3, '0')}`;
      newProducts.push({
        name: `موديل ${i}`,
        sku: code,
        categoryId: cat.json.id,
        options: [{ key: 'option_1', name: 'المقاس', values: ['M'] }],
        variants: [{ sku: `${code}-M`, attributes: { option_1: 'M' }, quantity: '2', unitCost: '10000', retailPrice: '20000', reorderPoint: '1' }],
      });
    }
    const pur = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-30MOD',
        totalAmount: String(30 * 2 * 10000),
        paidAmount: String(30 * 2 * 10000),
        paymentMethod: 'CASH',
        items: [],
        newProducts,
      },
    });
    assert.equal(pur.status, 201);

    const data = (await env.api('/api/data')).json;
    const shift = await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '0' } });
    assert.equal(shift.status, 201);

    // Sell 25 out of 30 products -> 5 dormant (NOT 10!)
    const saleItems = data.products.slice(0, 25).map((p) => ({ variantId: p.variants[0].id, quantity: '1' }));
    const sale = await env.api('/api/checkout', {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        items: saleItems,
        paymentMethod: 'CASH',
        amountPaidMinor: String(25 * 20000),
      },
    });
    assert.equal(sale.status, 201);

    const analytics = (await env.api(`/api/reports/top-products?storeId=${env.storeId}`)).json;
    assert.equal(analytics.products.length, 20);
    assert.ok(Array.isArray(analytics.soldProductIds));
    assert.equal(analytics.soldProductIds.length, 25);
    const soldSet = new Set(analytics.soldProductIds);
    const dormant = data.products.filter((p) => !soldSet.has(p.id));
    assert.equal(dormant.length, 5);
  } finally {
    await env.cleanup();
  }
});

test('Item 4: GET /api/sales/:id/receipt includes subtotal, discountTotal, lineSubtotal, and ESC/POS discount lines', async () => {
  const env = await startIsolatedApp('retailos-fix4-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'جاكيت' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    const pur = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-REC',
        totalAmount: '120000',
        paidAmount: '120000',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'Jacket',
          sku: 'JKT-01',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'Size', values: ['L'] }],
          variants: [{ sku: 'JKT-01-L', attributes: { option_1: 'L' }, quantity: '2', unitCost: '60000', retailPrice: '100000', reorderPoint: '1' }],
        }],
      },
    });
    assert.equal(pur.status, 201);
    const data = (await env.api('/api/data')).json;
    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '0' } });

    const sale = await env.api('/api/checkout', {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        cartDiscount: '20000',
        items: [{ variantId: data.products[0].variants[0].id, quantity: '2' }],
        paymentMethod: 'CASH',
        amountPaidMinor: '180000',
      },
    });
    assert.equal(sale.status, 201);

    const rec = (await env.api(`/api/sales/${sale.json.id}/receipt`)).json.receipt;
    assert.equal(rec.subtotal.amount, '200000');
    assert.equal(rec.discountTotal.amount, '20000');
    assert.equal(rec.total.amount, '180000');
    assert.equal(rec.items[0].lineSubtotal.amount, '200000');
    const escText = Buffer.from(rec.escPosBase64, 'base64').toString('utf8');
    assert.ok(escText.includes('2 x 1000.00  2000.00'), escText);
    assert.ok(escText.includes('Subtotal: 2000.00 EGP'), escText);
    assert.ok(escText.includes('Discount: -200.00 EGP'), escText);
    assert.ok(escText.includes('Total: 1800.00 EGP'), escText);
  } finally {
    await env.cleanup();
  }
});

test('Item 5: GET /api/shifts returns true totalCount and hasMore=true when >200 shifts exist', async () => {
  const env = await startIsolatedApp('retailos-fix5-');
  try {
    await withRawDb(env.dbPath, (db) => {
      const ins = db.prepare(`
        INSERT INTO cashier_shifts
          (id, tenant_id, store_id, user_id, shift_number, status, opening_cash, expected_cash, actual_cash, variance, handover_cash, started_at, ended_at)
        VALUES (?, ?, ?, ?, ?, 'CLOSED', 0, 0, 0, 0, 0, ?, ?)
      `);
      for (let i = 1; i <= 205; i++) {
        const ts = new Date(Date.UTC(2026, 0, 1, 0, i, 0)).toISOString();
        ins.run(randomUUID(), env.tenantId, env.storeId, env.userId, `SH-${i}`, ts, ts);
      }
    });

    const res = (await env.api(`/api/shifts?storeId=${env.storeId}`)).json;
    assert.equal(res.shifts.length, 200);
    assert.equal(res.totalCount, 205);
    assert.equal(res.hasMore, true);
    assert.equal(res.summary.totalShifts, 205);
    assert.equal(res.summary.displayedShifts, 200);
    assert.equal(res.summary.isTruncated, true);
  } finally {
    await env.cleanup();
  }
});

test('Item 7: growthForecastReport uses tenant timezone (00:30 Cairo on Jan 1 lands in January, not December)', async () => {
  // 2025-12-31T22:30:00.000Z === 2026-01-01 00:30 Africa/Cairo (UTC+2)
  const clockRef = { ms: Date.parse('2025-12-31T22:30:00.000Z') };
  const env = await startIsolatedApp('retailos-fix7-', { clockRef });
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'رأس السنة' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    const pur = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-NYE',
        totalAmount: '30000',
        paidAmount: '30000',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'قطعة رأس السنة',
          sku: 'NYE-01',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['L'] }],
          variants: [{ sku: 'NYE-01-L', attributes: { option_1: 'L' }, quantity: '1', unitCost: '30000', retailPrice: '50000', reorderPoint: '1' }],
        }],
      },
    });
    assert.equal(pur.status, 201);
    const data = (await env.api('/api/data')).json;
    const prod = data.products[0];
    const variant = prod.variants[0];
    await withRawDb(env.dbPath, (db) => {
      const saleId = randomUUID();
      const cairoJan1Ts = '2025-12-31T22:30:00.000Z';
      db.prepare(`
        INSERT INTO sales (id, tenant_id, store_id, sale_number, cashier_user_id, status, subtotal, discount_total, total, paid_total, change_given, currency, idempotency_key, created_at)
        VALUES (?, ?, ?, 'S-NYE', ?, 'COMPLETED', 50000, 0, 50000, 50000, 0, 'EGP', ?, ?)
      `).run(saleId, env.tenantId, env.storeId, env.userId, randomUUID(), cairoJan1Ts);
      db.prepare(`
        INSERT INTO sale_items (id, tenant_id, store_id, sale_id, item_type, product_id, variant_id, sku, product_name, quantity, unit_price, line_discount, cart_discount_share, net_revenue, unit_cost_snapshot, cost_of_goods_sold, currency)
        VALUES (?, ?, ?, ?, 'PRODUCT', ?, ?, ?, 'قطعة رأس السنة', 1, 50000, 0, 0, 50000, 30000, 30000, 'EGP')
      `).run(randomUUID(), env.tenantId, env.storeId, saleId, prod.id, variant.id, variant.sku);
    });

    const janReport = (await env.api(`/api/reports/growth-forecast?storeId=${env.storeId}&year=2026&month=1`)).json;
    assert.equal(janReport.currentMonth.revenue, '50000');
    assert.equal(janReport.previousMonth.revenue, '0');
    const janHist = janReport.monthlyHistory.find((m) => m.yearMonth === '2026-01');
    const decHist = janReport.monthlyHistory.find((m) => m.yearMonth === '2025-12');
    assert.equal(janHist?.revenue, '50000');
    assert.equal(decHist?.revenue ?? '0', '0');
  } finally {
    await env.cleanup();
  }
});

test('Item 8: Dashboard todayRevenue uses tenant timezone and ignores browser tzOffset', async () => {
  const env = await startIsolatedApp('retailos-fix8-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'اليوم' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    const pur = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-TZ',
        totalAmount: '40000',
        paidAmount: '40000',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'صنف اليوم',
          sku: 'TZ-01',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['M'] }],
          variants: [{ sku: 'TZ-01-M', attributes: { option_1: 'M' }, quantity: '1', unitCost: '40000', retailPrice: '75000', reorderPoint: '1' }],
        }],
      },
    });
    assert.equal(pur.status, 201);
    const data = (await env.api('/api/data')).json;
    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '0' } });
    const sale = await env.api('/api/checkout', {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId: data.products[0].variants[0].id, quantity: '1' }],
        paymentMethod: 'CASH',
        amountPaidMinor: '75000',
      },
    });
    assert.equal(sale.status, 201);

    const resPos = (await env.api('/api/data?tzOffset=720')).json;
    const resNeg = (await env.api('/api/data?tzOffset=-720')).json;
    assert.equal(resPos.summary.todayRevenue.amount, '75000');
    assert.equal(resNeg.summary.todayRevenue.amount, '75000');
  } finally {
    await env.cleanup();
  }
});

test('Item 11: pendingUnpaidObligations only includes months inside [from..to] (excludes month after and before)', async () => {
  const env = await startIsolatedApp('retailos-fix11-');
  try {
    const obl = await env.api('/api/recurring-expenses', {
      method: 'POST',
      body: { idempotencyKey: randomUUID(), storeId: env.storeId, name: 'إيجار المحل', categoryCode: 'RENT', dueDay: 1 },
    });
    assert.equal(obl.status, 201);
    // Feb 2026 (before), Mar 2026 (inside), Apr 2026 (after)
    assert.equal((await env.api(`/api/recurring-expenses/${obl.json.id}/actual`, { method: 'POST', body: { year: 2026, month: 2, amount: '100000' } })).status, 201);
    assert.equal((await env.api(`/api/recurring-expenses/${obl.json.id}/actual`, { method: 'POST', body: { year: 2026, month: 3, amount: '250000' } })).status, 201);
    assert.equal((await env.api(`/api/recurring-expenses/${obl.json.id}/actual`, { method: 'POST', body: { year: 2026, month: 4, amount: '400000' } })).status, 201);

    const pl = (await env.api(`/api/reports/profit-loss?storeId=${env.storeId}&from=2026-03-01&to=2026-03-31`)).json;
    assert.equal(pl.cashFlow.pendingUnpaidObligations.amount, '250000');
  } finally {
    await env.cleanup();
  }
});

test('Item 12: GET /api/customer-returns exposes isExchange=true for exchanges', async () => {
  const env = await startIsolatedApp('retailos-fix12-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'أحذية' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    const pur = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-EX',
        totalAmount: '100000',
        paidAmount: '100000',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [
          {
            name: 'حذاء A',
            sku: 'SHOE-A',
            categoryId: cat.json.id,
            options: [{ key: 'option_1', name: 'المقاس', values: ['42'] }],
            variants: [{ sku: 'SHOE-A-42', attributes: { option_1: '42' }, quantity: '2', unitCost: '25000', retailPrice: '50000', reorderPoint: '1' }],
          },
          {
            name: 'حذاء B',
            sku: 'SHOE-B',
            categoryId: cat.json.id,
            options: [{ key: 'option_1', name: 'المقاس', values: ['42'] }],
            variants: [{ sku: 'SHOE-B-42', attributes: { option_1: '42' }, quantity: '2', unitCost: '25000', retailPrice: '50000', reorderPoint: '1' }],
          },
        ],
      },
    });
    assert.equal(pur.status, 201);
    const data = (await env.api('/api/data')).json;
    const varA = data.products.find((p) => p.sku === 'SHOE-A').variants[0].id;
    const varB = data.products.find((p) => p.sku === 'SHOE-B').variants[0].id;

    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '0' } });
    const sale = await env.api('/api/checkout', {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId: varA, quantity: '1' }],
        paymentMethod: 'CASH',
        amountPaidMinor: '50000',
      },
    });
    assert.equal(sale.status, 201);
    const saleDetail = (await env.api(`/api/sales/${sale.json.id}`)).json.payload;
    const ex = await env.api(`/api/sales/${sale.json.id}/exchange`, {
      method: 'POST',
      body: {
        idempotencyKey: randomUUID(),
        storeId: env.storeId,
        returnedItems: [{ originalSaleItemId: saleDetail.items[0].id, quantity: '1' }],
        replacementItems: [{ variantId: varB, quantity: '1' }],
        paymentMethod: 'CASH',
      },
    });
    assert.equal(ex.status, 201);

    const returnsLog = (await env.api(`/api/customer-returns?storeId=${env.storeId}`)).json.payload;
    assert.equal(returnsLog.returns.length, 1);
    assert.equal(returnsLog.returns[0].isExchange, true);
  } finally {
    await env.cleanup();
  }
});

test('Item 14: Searching GET /api/sales does not change summary grossProfit or cogs when supplier return variance exists', async () => {
  const env = await startIsolatedApp('retailos-fix14-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'شنط' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    const pur = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-SEARCH',
        totalAmount: '100000',
        paidAmount: '100000',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'شنطة اختبار',
          sku: 'BAG-14',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['L'] }],
          variants: [{ sku: 'BAG-14-L', attributes: { option_1: 'L' }, quantity: '2', unitCost: '50000', retailPrice: '90000', reorderPoint: '1' }],
        }],
      },
    });
    assert.equal(pur.status, 201);
    const data = (await env.api('/api/data')).json;
    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '0' } });
    const sale = await env.api('/api/checkout', {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId: data.products[0].variants[0].id, quantity: '1' }],
        paymentMethod: 'CASH',
        amountPaidMinor: '90000',
      },
    });
    assert.equal(sale.status, 201);

    // Buy 1 more unit @ 300.00 (WAC becomes 400.00), then return 1 unit from Purchase 1 (credit 500.00 vs WAC 400.00 => -100.00 variance in 5090)
    const pur2 = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-SEARCH-2',
        totalAmount: '30000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [{ variantId: data.products[0].variants[0].id, quantity: '1', unitCost: '30000' }],
        newProducts: [],
      },
    });
    assert.equal(pur2.status, 201);
    const purList = (await env.api(`/api/purchases?storeId=${env.storeId}`)).json.payload.purchases;
    const pur1Row = purList.find((p) => p.id === pur.json.id);
    const supRet = await env.api(`/api/purchases/${pur.json.id}/returns`, {
      method: 'POST',
      body: {
        idempotencyKey: randomUUID(),
        storeId: env.storeId,
        items: [{ purchaseItemId: pur1Row.items[0].id, quantity: '1' }],
      },
    });
    assert.equal(supRet.status, 201);

    const todayCairo = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const pl = (await env.api(`/api/reports/profit-loss?storeId=${env.storeId}&from=${todayCairo}&to=${todayCairo}`)).json;
    const allSales = (await env.api(`/api/sales?storeId=${env.storeId}&from=${todayCairo}&to=${todayCairo}`)).json.payload;
    const searchedWithRange = (await env.api(`/api/sales?storeId=${env.storeId}&from=${todayCairo}&to=${todayCairo}&search=${encodeURIComponent(sale.json.saleNumber)}`)).json.payload;
    const searchedNoRange = (await env.api(`/api/sales?storeId=${env.storeId}&search=${encodeURIComponent(sale.json.saleNumber)}`)).json.payload;

    // Without search: 5090 supplier return variance (-10000) is included in cogs (50000 - 10000 = 40000) => grossProfit = 50000 on both P&L and sales page
    assert.equal(pl.profitLoss.cogs.amount, '40000');
    assert.equal(pl.profitLoss.grossProfit.amount, '50000');
    assert.equal(allSales.summary.cogs.amount, pl.profitLoss.cogs.amount);
    assert.equal(allSales.summary.grossProfit.amount, pl.profitLoss.grossProfit.amount);
    assert.equal(allSales.summary.operatingProfit.amount, pl.profitLoss.operatingProfit.amount);

    // With a search term (with OR without date range): store-wide 5090 variance is excluded (invoice cost 50000, profit 40000)
    assert.equal(searchedWithRange.summary.cogs.amount, '50000');
    assert.equal(searchedWithRange.summary.grossProfit.amount, '40000');
    assert.equal(searchedNoRange.summary.cogs.amount, '50000');
    assert.equal(searchedNoRange.summary.grossProfit.amount, '40000');
  } finally {
    await env.cleanup();
  }
});

test('Items 2, 3, 5, 6, 9, 12, 13, 15: UI templates in app.js satisfy all pre-release display invariants', async () => {
  const appJs = await readFile(join(WEB_DIR, 'public', 'app.js'), 'utf8');

  // Item 2: P&L KPI and footer use expenseItemsTotal and period-total wording
  assert.ok(appJs.includes('إجمالي مصروفات الفترة (${report.pagination?.expenseItemsTotal'));
  assert.ok(appJs.includes('مصروفات المتجر (${report.pagination?.expenseItemsTotal'));

  // Item 3: Dormant table uses soldProductIds and explicit "من أصل" counter
  assert.ok(appJs.includes('Array.isArray(stats?.soldProductIds)'));
  assert.ok(appJs.includes('عرض ${Math.min(10, dormantProducts.length)} من أصل ${dormantProducts.length} موديل راكد'));

  // Item 5 & Follow-up 4: Shifts cap banner, scoped count note, and receipt column header
  assert.ok(appJs.includes('عرض آخر ${shifts.length} شيفت من أصل ${totalShiftsCount} شيفت'));
  assert.ok(appJs.includes('المعروض والمحتسب في المبالغ: آخر ${shifts.length} شيفت من أصل ${totalShiftsCount}'));
  assert.ok(appJs.includes('<th style="text-align:end;">إجمالي السطر</th>'));

  // Follow-up 3: growthForecastReport aggregates in SQL via GROUP BY m.ym, not JS row scans
  const serverMjs = await readFile(join(WEB_DIR, 'server.mjs'), 'utf8');
  assert.ok(serverMjs.includes('WITH months(ym, start_iso, end_iso) AS (VALUES'));
  assert.ok(serverMjs.includes('GROUP BY m.ym'));

  // Item 6: Backup integrity card has distinct neutral, error, warning, and true-only green states
  assert.ok(appJs.includes("integrity?.quickCheckOk === true"));
  assert.ok(appJs.includes("'لم يتم الفحص'"));
  assert.ok(appJs.includes("'فشل الفحص'"));
  assert.ok(!appJs.includes("api('/api/backups/daily').then((res) => { state.dailyBackups = res; render(); }).catch(() => {})"));

  // Item 9 (updated post-dc382da): Sales table labels row net as scoped to period end
  assert.ok(appJs.includes('صافي الفاتورة (حتى آخر الفترة)'));
  assert.ok(!appJs.includes('صافي الفاتورة (بعد كل المرتجعات)'));

  // Item 12 / Cosmetic Item 3: Returns log renders exchanges as 'استبدال' with labeled exchange value
  assert.ok(appJs.includes("item.isExchange ? '<span class=\"status-pill status-partial\">استبدال</span>'"));
  assert.ok(appJs.includes('(قيمة الاستبدال)'));

  // Item 13: Shift sales modal uses consistent pieces unit ('القطع' + soldQty)
  assert.ok(appJs.includes('<th style="text-align:center;">القطع</th>'));
  assert.ok(appJs.includes('(s.soldQty ?? s.itemsCount)'));

  // Item 15: Dashboard never shows '—' for zero todayRevenue and removes 'مقارنة بصفر بداية اليوم'
  assert.ok(!appJs.includes('مقارنة بصفر بداية اليوم'));
  assert.ok(!appJs.includes("data.summary.todayRevenue ? money(data.summary.todayRevenue) : '—'"));
});

test('Follow-up 1: Attendance arrivalTime and lateness use tenant timezone (09:05 Cairo vs 09:00 shift => 09:05 and 5 min late)', async () => {
  const env = await startIsolatedApp('retailos-followup1-');
  try {
    const emp = await env.api('/api/users', {
      method: 'POST',
      body: {
        username: 'cashier_tz',
        fullName: 'كاشير التوقيت',
        password: 'StrongPassword123!',
        role: 'CASHIER',
        storeId: env.storeId,
        shiftStartTime: '09:00',
        lateGraceMinutes: 0,
      },
    });
    assert.equal(emp.status, 201);

    // Compute today's 09:05 in Africa/Cairo in UTC (works in both winter UTC+2 and summer UTC+3)
    const todayCairo = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const [y, m, d] = todayCairo.split('-').map(Number);
    let utcMs = Date.UTC(y, m - 1, d, 9, 5, 0);
    for (let i = 0; i < 4; i++) {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
      const wall = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
      const delta = wall - Date.UTC(y, m - 1, d, 9, 5, 0);
      if (delta === 0) break;
      utcMs -= delta;
    }
    const clockInIso = new Date(utcMs).toISOString();

    await withRawDb(env.dbPath, (db) => {
      db.prepare(`
        INSERT INTO audit_logs (id, tenant_id, store_id, actor_user_id, actor_username, actor_role, action, entity_type, entity_id, summary, metadata_json, previous_hash, entry_hash, created_at)
        VALUES (?, ?, ?, ?, 'cashier_tz', 'CASHIER', 'ATTENDANCE_CHECK_IN', 'ATTENDANCE', ?, 'حضور', '{}', 'GENESIS', ?, ?)
      `).run(randomUUID(), env.tenantId, env.storeId, emp.json.id, emp.json.id, randomUUID(), clockInIso);
    });

    // Call /api/data with NO tzOffset (just like app.js now does)
    const dataRes = (await env.api('/api/data')).json;
    const att = (dataRes.todayAttendance ?? []).find((a) => a.userId === emp.json.id);
    assert.ok(att, 'Expected attendance entry for cashier_tz');
    assert.equal(att.arrivalTime, '09:05');
    assert.equal(att.isLate, true);
    assert.equal(att.lateMinutes, 5);
    assert.equal(att.status, 'LATE');
  } finally {
    await env.cleanup();
  }
});
