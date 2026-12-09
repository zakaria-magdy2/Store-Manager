import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDbTimestamp, SqliteDatabaseManager } from '@retailos/infrastructure';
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
  process.env.RETAILOS_COMPANY_NAME = 'متجر فحص التعديلات النهائية';
  process.env.RETAILOS_COMPANY_CODE = 'COSM10';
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
  const api = async (path, { method = 'GET', body, cookie } = {}) => {
    const headers = { Origin: baseUrl };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON */ }
    return { status: res.status, headers: res.headers, text, json };
  };

  await api('/api/bootstrap');
  const initData = (await api('/api/data')).json;
  const dbPath = join(dataDir, 'retailos.sqlite');
  let tenantId = null;
  let userId = null;
  await withRawDb(dbPath, (db) => {
    tenantId = db.prepare('SELECT id FROM tenants LIMIT 1').get()?.id;
    userId = db.prepare('SELECT id FROM users LIMIT 1').get()?.id;
  });

  return {
    app,
    dataDir,
    dbPath,
    storeId: initData.selectedStoreId,
    tenantId,
    userId,
    api,
    cleanup: async () => {
      await app.shutdown();
      await cleanupTempDir(dataDir);
    },
  };
}

function todayInCairo(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  return `${parts.find((p) => p.type === 'year').value}-${parts.find((p) => p.type === 'month').value}-${parts.find((p) => p.type === 'day').value}`;
}

test('Item 1: Top variants groups by variant_id only so mixed sale/exchange display names collapse into one row', async () => {
  const env = await startIsolatedApp('retailos-c10-1-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'ملابس' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-VAR-1',
        totalAmount: '50000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'قميص كتان',
          sku: 'LIN-1',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['M'] }],
          variants: [{ sku: 'LIN-1-M', attributes: { option_1: 'M' }, quantity: '10', unitCost: '5000', retailPrice: '20000', reorderPoint: '1' }],
        }],
      },
    });
    const data = (await env.api('/api/data')).json;
    const prod = data.products[0];
    const variant = prod.variants[0];

    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '0' } });
    const s1 = await env.api('/api/checkout', {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId: variant.id, quantity: '2' }],
        paymentMethod: 'CASH',
        amountPaidMinor: '40000',
      },
    });
    assert.equal(s1.status, 201);

    // Insert a second completed sale for the exact same variant_id with a different display separator ("·" vs "-")
    const today = todayInCairo();
    const sale2Id = randomUUID();
    await withRawDb(env.dbPath, (db) => {
      db.prepare(`
        INSERT INTO sales (id, tenant_id, store_id, sale_number, cashier_user_id, status, subtotal, discount_total, total, paid_total, change_given, currency, idempotency_key, created_at)
        VALUES (?, ?, ?, 'S-EXCH-1', ?, 'COMPLETED', 20000, 0, 20000, 20000, 0, 'EGP', ?, ?)
      `).run(sale2Id, env.tenantId, env.storeId, env.userId, randomUUID(), new Date().toISOString());
      db.prepare(`
        INSERT INTO sale_items (id, tenant_id, store_id, sale_id, item_type, product_id, variant_id, sku, product_name, variant_attributes_json, quantity, unit_price, line_discount, cart_discount_share, net_revenue, unit_cost_snapshot, cost_of_goods_sold, currency)
        VALUES (?, ?, ?, ?, 'PRODUCT', ?, ?, ?, 'قميص كتان · المقاس: M', '{"option_1":"M"}', 1, 20000, 0, 0, 20000, 5000, 5000, 'EGP')
      `).run(randomUUID(), env.tenantId, env.storeId, sale2Id, prod.id, variant.id, variant.sku);
    });

    const report = (await env.api(`/api/reports/top-products?storeId=${env.storeId}&from=${today}&to=${today}`)).json;
    assert.equal(report.topVariants.length, 1);
    assert.equal(report.topVariants[0].variantId, variant.id);
    assert.equal(report.topVariants[0].unitsSold, '3');
    assert.equal(report.topVariants[0].netRevenue.amount, '60000');
  } finally {
    await env.cleanup();
  }
});

test('Item 2, 3, 4, 5, 7: UI labels, exchange value in returns log, error states, and tenant-timezone formatters', async () => {
  const [appJs, serverMjs] = await Promise.all([
    readFile(join(WEB_DIR, 'public', 'app.js'), 'utf8'),
    readFile(join(WEB_DIR, 'server.mjs'), 'utf8'),
  ]);

  // Item 2: P&L labels grossSales explicitly as pre-discount
  assert.ok(appJs.includes('إجمالي الفواتير (قبل الخصم)'));

  // Item 3: Returns log shows exchange value with explicit label instead of '—'
  assert.ok(appJs.includes('(قيمة الاستبدال)'));
  assert.ok(!appJs.includes("item.isExchange ? '—' : money("));

  // Item 4: Fixed raw labels & enums
  assert.ok(serverMjs.includes("case 'ELECTRONIC':\n      return 'تحويل بنكي / إلكتروني';") || serverMjs.includes("case 'ELECTRONIC':\r\n      return 'تحويل بنكي / إلكتروني';"));
  assert.ok(appJs.includes("BANK_TRANSFER: 'تحويل بنكي', ELECTRONIC: 'تحويل بنكي / إلكتروني'"));
  assert.ok(!appJs.includes("item.paymentMethod === 'BANK_TRANSFER' ? 'OTHER' : item.paymentMethod"));
  assert.ok(appJs.includes('<th class="col-secondary">الطرف / المسؤول</th>'));
  assert.ok(appJs.includes('صافي تكلفة البضاعة'));
  assert.ok(appJs.includes('القيمة الشهرية:'));
  assert.ok(!appJs.includes('إجمالي الإيجار والالتزامات'));

  // Item 5: Backup cards 2 & 3 error state + retry, and stocktake list error state + retry
  assert.ok(appJs.includes('data-retry-backups'));
  assert.ok(appJs.includes('تعذر تحميل حالة النسخة الخارجية'));
  assert.ok(appJs.includes('stocktakeListError'));
  assert.ok(appJs.includes('data-retry-stocktake-list'));

  // Item 7: Tenant timezone formatters used in app.js
  assert.ok(appJs.includes('function formatDateInTz('));
  assert.ok(appJs.includes('function formatTimeInTz('));
  assert.ok(appJs.includes('function formatDateTimeInTz('));
  assert.ok(appJs.includes('timeZone: businessTimeZone(),'));
});

test('Item 6: Growth forecast uses real daysInNextMonth, clamps negative projections to 0, and compares MoM against actual previous calendar month', async () => {
  const env = await startIsolatedApp('retailos-c10-6-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'ملابس' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-GF-6',
        totalAmount: '50000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'جاكيت',
          sku: 'JKT-6',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['L'] }],
          variants: [{ sku: 'JKT-6-L', attributes: { option_1: 'L' }, quantity: '5', unitCost: '10000', retailPrice: '31000', reorderPoint: '1' }],
        }],
      },
    });
    const data = (await env.api('/api/data')).json;
    const prod = data.products[0];
    const variant = prod.variants[0];

    // Insert a completed sale in Dec 2025 (310.00 -> Jan 2026 has 31 days), and a net-negative return in Feb 2026
    await withRawDb(env.dbPath, (db) => {
      const je = db.prepare('SELECT id FROM journal_entries WHERE tenant_id = ? AND store_id = ? LIMIT 1').get(env.tenantId, env.storeId);
      const decSaleId = randomUUID();
      const decItemId = randomUUID();
      db.prepare(`
        INSERT INTO sales (id, tenant_id, store_id, sale_number, cashier_user_id, status, subtotal, discount_total, total, paid_total, change_given, currency, idempotency_key, created_at)
        VALUES (?, ?, ?, 'S-DEC-25', ?, 'COMPLETED', 31000, 0, 31000, 31000, 0, 'EGP', ?, '2025-12-15T10:00:00.000Z')
      `).run(decSaleId, env.tenantId, env.storeId, env.userId, randomUUID());
      db.prepare(`
        INSERT INTO sale_items (id, tenant_id, store_id, sale_id, item_type, product_id, variant_id, sku, product_name, quantity, unit_price, line_discount, cart_discount_share, net_revenue, unit_cost_snapshot, cost_of_goods_sold, currency)
        VALUES (?, ?, ?, ?, 'PRODUCT', ?, ?, ?, 'جاكيت', 1, 31000, 0, 0, 31000, 10000, 10000, 'EGP')
      `).run(decItemId, env.tenantId, env.storeId, decSaleId, prod.id, variant.id, variant.sku);

      // Return recorded in Feb 2026 -> Feb 2026 has net revenue -31000 (negative)
      const retId = randomUUID();
      db.prepare(`
        INSERT INTO customer_returns (id, tenant_id, store_id, original_sale_id, return_number, idempotency_key, refund_amount, currency, payment_method, journal_entry_id, created_by_user_id, created_at)
        VALUES (?, ?, ?, ?, 'RET-FEB-26', ?, 31000, 'EGP', 'CASH', ?, ?, '2026-02-10T10:00:00.000Z')
      `).run(retId, env.tenantId, env.storeId, decSaleId, randomUUID(), je.id, env.userId);
      db.prepare(`
        INSERT INTO customer_return_items (id, return_id, tenant_id, original_sale_item_id, variant_id, quantity, refund_amount, cost_amount)
        VALUES (?, ?, ?, ?, ?, 1, 31000, 10000)
      `).run(randomUUID(), retId, env.tenantId, decItemId, variant.id);
    });

    // Query Dec 2025 -> next month is Jan 2026 (31 days, not 30)
    const decForecast = (await env.api(`/api/reports/growth-forecast?storeId=${env.storeId}&year=2025&month=12`)).json;
    const expectedJanDailyPace = (BigInt(decForecast.forecast.projectedRevenue) / 31n).toString();
    assert.equal(decForecast.forecast.dailyExpectedPace, expectedJanDailyPace);

    // Query Feb 2026 (net-negative revenue -31000) -> projections must NEVER be negative
    const febForecast = (await env.api(`/api/reports/growth-forecast?storeId=${env.storeId}&year=2026&month=2`)).json;
    assert.equal(febForecast.currentMonth.revenue, '-31000');
    assert.equal(BigInt(febForecast.currentMonth.projectedMonthEnd) >= 0n, true);
    assert.equal(BigInt(febForecast.forecast.projectedRevenue) >= 0n, true);
    assert.equal(BigInt(febForecast.forecast.dailyExpectedPace) >= 0n, true);
  } finally {
    await env.cleanup();
  }
});

test('Item 8: Attendance check-in uses tenant timezone (ignoring client tzOffset) so a wrong device clock cannot register twice', async () => {
  const env = await startIsolatedApp('retailos-c10-8-');
  try {
    // Create a cashier user and log in as that cashier
    const cashierRes = await env.api('/api/users', {
      method: 'POST',
      body: {
        username: 'cashier_att_8',
        fullName: 'كاشير حضور',
        password: 'CashierPassword123!',
        role: 'CASHIER',
        storeId: env.storeId,
      },
    });
    assert.equal(cashierRes.status, 201, JSON.stringify(cashierRes.json));

    const loginRes = await env.api('/api/login', {
      method: 'POST',
      body: { username: 'cashier_att_8', password: 'CashierPassword123!' },
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    // First check-in with bogus tzOffset = -720
    const first = await env.api('/api/attendance/check-in', {
      method: 'POST',
      cookie,
      body: { tzOffset: -720 },
    });
    assert.equal(first.status, 201);
    assert.equal(first.json.alreadyCheckedIn, false);

    // Second check-in immediately with opposite bogus tzOffset = +720 must still detect alreadyCheckedIn
    const second = await env.api('/api/attendance/check-in', {
      method: 'POST',
      cookie,
      body: { tzOffset: 720 },
    });
    assert.equal(second.status, 200);
    assert.equal(second.json.alreadyCheckedIn, true);
  } finally {
    await env.cleanup();
  }
});

test('Item 9: P&L cashPosition.netCashRemaining includes opening float from a shift opened before midnight', async () => {
  const env = await startIsolatedApp('retailos-c10-9-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'ملابس' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-MID-9',
        totalAmount: '10000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'كاب',
          sku: 'CAP-9',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['ONE'] }],
          variants: [{ sku: 'CAP-9-ONE', attributes: { option_1: 'ONE' }, quantity: '5', unitCost: '2000', retailPrice: '20000', reorderPoint: '1' }],
        }],
      },
    });
    const data = (await env.api('/api/data')).json;
    const variant = data.products[0].variants[0];

    // Open a shift with 1000.00 (100000 minor) float
    const sh = await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '100000' } });
    assert.equal(sh.status, 201);

    // Record a 200.00 cash sale today
    const sale = await env.api('/api/checkout', {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId: variant.id, quantity: '1' }],
        paymentMethod: 'CASH',
        amountPaidMinor: '20000',
      },
    });
    assert.equal(sale.status, 201);

    // Query tomorrow's P&L (after the shift was opened today): netCashRemaining must still include the 1200.00 cash on hand
    const tomorrow = todayInCairo(new Date(Date.now() + 24 * 60 * 60 * 1000));
    const plTomorrow = (await env.api(`/api/reports/profit-loss?storeId=${env.storeId}&from=${tomorrow}&to=${tomorrow}`)).json;
    assert.equal(plTomorrow.cashPosition.netCashRemaining.amount, '120000');
  } finally {
    await env.cleanup();
  }
});

test('Item 10: Later returns recorded after the queried period are flagged in GET /api/sales and CSV sales export', async () => {
  const env = await startIsolatedApp('retailos-c10-10-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'ملابس' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-LR-10',
        totalAmount: '25000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'شورت',
          sku: 'SRT-10',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['M'] }],
          variants: [{ sku: 'SRT-10-M', attributes: { option_1: 'M' }, quantity: '5', unitCost: '5000', retailPrice: '30000', reorderPoint: '1' }],
        }],
      },
    });
    const data = (await env.api('/api/data')).json;
    const variant = data.products[0].variants[0];

    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '0' } });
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
    const saleDetail = (await env.api(`/api/sales/${sale.json.id}`)).json.payload;

    // Insert a return dated in a later period (2027-01-15) against today's sale
    await withRawDb(env.dbPath, (db) => {
      const je = db.prepare('SELECT id FROM journal_entries WHERE tenant_id = ? AND store_id = ? LIMIT 1').get(env.tenantId, env.storeId);
      const retId = randomUUID();
      db.prepare(`
        INSERT INTO customer_returns (id, tenant_id, store_id, original_sale_id, return_number, idempotency_key, refund_amount, currency, payment_method, journal_entry_id, created_by_user_id, created_at)
        VALUES (?, ?, ?, ?, 'RET-LATER-10', ?, 30000, 'EGP', 'CASH', ?, ?, '2027-01-15T10:00:00.000Z')
      `).run(retId, env.tenantId, env.storeId, sale.json.id, randomUUID(), je.id, env.userId);
      db.prepare(`
        INSERT INTO customer_return_items (id, return_id, tenant_id, original_sale_item_id, variant_id, quantity, refund_amount, cost_amount)
        VALUES (?, ?, ?, ?, ?, 1, 30000, 5000)
      `).run(randomUUID(), retId, env.tenantId, saleDetail.items[0].id, variant.id);
    });

    const today = todayInCairo();
    const salesRes = (await env.api(`/api/sales?storeId=${env.storeId}&from=${today}&to=${today}`)).json;
    assert.equal(salesRes.payload.sales.length, 1);
    assert.equal(salesRes.payload.sales[0].laterReturnedAmount.amount, '30000');

    const csvRes = await env.api(`/api/reports/export.csv?type=sales&storeId=${env.storeId}&from=${today}&to=${today}`);
    assert.equal(csvRes.status, 200);
    const lines = csvRes.text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    assert.ok(lines[0].includes('مرتجعات لاحقة بعد الفترة'), lines[0]);
    // total 300.00, tendered 300.00, change 0.00, period refund 0.00, net collected 300.00, later refund 300.00
    assert.ok(lines[1].includes('300.00,300.00,0.00,0.00,300.00,300.00,COMPLETED'), lines[1]);
  } finally {
    await env.cleanup();
  }
});

test('Follow-up 4 items: obligation type label, zero device toLocale* calls, openingDebts in purchase report, and flow vs cumulative labels', async () => {
  const appJs = await readFile(join(WEB_DIR, 'public', 'app.js'), 'utf8');

  // 1) No hardcoded 'التزام شهري / إيجار' on monthly obligations
  assert.ok(!appJs.includes('التزام شهري / إيجار'));
  assert.ok(appJs.includes('item.obligationType'));

  // 2) Zero remaining browser-local toLocaleDateString / toLocaleTimeString / toLocaleString calls
  assert.equal(/\.toLocale(?:Date|Time)?String\(/u.test(appJs), false);

  // 4) Explicit flow vs cumulative labels
  assert.ok(appJs.includes('صافي المسار المالي (تدفق الفترة)'));
  assert.ok(appJs.includes('الرصيد النقدي المتبقي (رصيد تراكمي)'));

  // 3) Purchase suppliers report surfaces opening debt explicitly so it agrees with traders screen
  const env = await startIsolatedApp('retailos-c10-fu-');
  try {
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'تاجر مديونية' } });
    const debt = await env.api('/api/suppliers/opening-debt', {
      method: 'POST',
      body: { supplierId: sup.json.id, storeId: env.storeId, amount: '20000', idempotencyKey: randomUUID(), notes: 'رصيد سابق' },
    });
    assert.equal(debt.status, 201);

    const today = todayInCairo();
    const report = (await env.api(`/api/reports/purchases?storeId=${env.storeId}&from=${today}&to=${today}`)).json;
    assert.equal(report.suppliers.length, 0);
    assert.equal(report.openingDebts.total.amount, '20000');
    assert.equal(report.openingDebts.suppliers.length, 1);
    assert.equal(report.openingDebts.suppliers[0].remainingAmount.amount, '20000');
    assert.ok(appJs.includes('مديونية افتتاحية قائمة'));
  } finally {
    await env.cleanup();
  }
});

test('Audit follow-up Item 1 (P1): Sales rows and /api/data latest invoices compute net/profit as at period end (later return stays in laterReturnedAmount)', async () => {
  const env = await startIsolatedApp('retailos-af-1-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'ملابس' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-AF-1',
        totalAmount: '40000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'تيشيرت',
          sku: 'TS-AF-1',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['M'] }],
          variants: [{ sku: 'TS-AF-1-M', attributes: { option_1: 'M' }, quantity: '4', unitCost: '10000', retailPrice: '18000', reorderPoint: '1' }],
        }],
      },
    });
    const data0 = (await env.api('/api/data')).json;
    const variant = data0.products[0].variants[0];

    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '0' } });
    const s1 = await env.api('/api/checkout', {
      method: 'POST',
      body: { storeId: env.storeId, idempotencyKey: randomUUID(), items: [{ variantId: variant.id, quantity: '1' }], paymentMethod: 'CASH', amountPaidMinor: '18000' },
    });
    const s2 = await env.api('/api/checkout', {
      method: 'POST',
      body: { storeId: env.storeId, idempotencyKey: randomUUID(), items: [{ variantId: variant.id, quantity: '1' }], paymentMethod: 'CASH', amountPaidMinor: '18000' },
    });
    assert.equal(s1.status, 201);
    assert.equal(s2.status, 201);
    const s1Detail = (await env.api(`/api/sales/${s1.json.id}`)).json.payload;

    // Insert a return dated after today against s1
    await withRawDb(env.dbPath, (db) => {
      const je = db.prepare('SELECT id FROM journal_entries WHERE tenant_id = ? AND store_id = ? LIMIT 1').get(env.tenantId, env.storeId);
      const retId = randomUUID();
      db.prepare(`
        INSERT INTO customer_returns (id, tenant_id, store_id, original_sale_id, return_number, idempotency_key, refund_amount, currency, payment_method, journal_entry_id, created_by_user_id, created_at)
        VALUES (?, ?, ?, ?, 'RET-AF-1', ?, 18000, 'EGP', 'CASH', ?, ?, '2027-01-15T10:00:00.000Z')
      `).run(retId, env.tenantId, env.storeId, s1.json.id, randomUUID(), je.id, env.userId);
      db.prepare(`
        INSERT INTO customer_return_items (id, return_id, tenant_id, original_sale_item_id, variant_id, quantity, refund_amount, cost_amount)
        VALUES (?, ?, ?, ?, ?, 1, 18000, 10000)
      `).run(randomUUID(), retId, env.tenantId, s1Detail.items[0].id, variant.id);
    });

    const today = todayInCairo();
    const salesRes = (await env.api(`/api/sales?storeId=${env.storeId}&from=${today}&to=${today}`)).json.payload;
    assert.equal(salesRes.summary.netSales.amount, '36000');
    assert.equal(salesRes.summary.grossProfit.amount, '16000');
    const sumRowNet = salesRes.sales.reduce((acc, r) => acc + BigInt(r.netTotal.amount), 0n);
    const sumRowProfit = salesRes.sales.reduce((acc, r) => acc + BigInt(r.grossProfit.amount), 0n);
    assert.equal(sumRowNet, 36000n);
    assert.equal(sumRowProfit, 16000n);

    const row1 = salesRes.sales.find((r) => r.id === s1.json.id);
    assert.equal(row1.netTotal.amount, '18000');
    assert.equal(row1.grossProfit.amount, '8000');
    assert.equal(row1.returnedAmount.amount, '0');
    assert.equal(row1.laterReturnedAmount.amount, '18000');
    assert.equal(row1.items[0].returnableQuantity, '0');

    const dataAfter = (await env.api(`/api/data?storeId=${env.storeId}`)).json;
    const dashRow1 = dataAfter.sales.find((r) => r.id === s1.json.id);
    assert.equal(dashRow1.netTotal.amount, '18000');
    assert.equal(dashRow1.grossProfit.amount, '8000');
    assert.equal(dashRow1.laterReturnedAmount.amount, '18000');
    assert.equal(dashRow1.items[0].returnableQuantity, '0');
  } finally {
    await env.cleanup();
  }
});

test('Audit follow-up Item 2 (P2): employeeDateLabel formats timestamps in tenant timezone (Africa/Cairo) and date-only strings in UTC', async () => {
  const appJs = await readFile(join(WEB_DIR, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.includes("timeZone: includeTime ? businessTimeZone() : 'UTC'"));
  // Verify 2026-11-30T22:30:00.000Z (= 2026-12-01 00:30 Cairo) formats as Dec 1 (12:30 ص) in Africa/Cairo and NOT Nov 30 (10:30 م)
  const cairoFormatted = new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Cairo',
  }).format(new Date('2026-11-30T22:30:00.000Z'));
  const utcFormatted = new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(new Date('2026-11-30T22:30:00.000Z'));
  assert.ok(cairoFormatted.includes('12:30') && !cairoFormatted.includes('10:30') && !cairoFormatted.includes('11'), cairoFormatted);
  assert.ok(utcFormatted.includes('10:30') && utcFormatted.includes('11'), utcFormatted);
});

test('Audit follow-up Item 3 (P2): Opening supplier debt is excluded from financial map totalPurchasesBilled and /api/data totalPurchased / purchaseCount', async () => {
  const env = await startIsolatedApp('retailos-af-3-');
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'ملابس' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'تاجر التوريد' } });
    const pur = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-AF-3',
        totalAmount: '150000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'قميص',
          sku: 'SH-AF-3',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['L'] }],
          variants: [{ sku: 'SH-AF-3-L', attributes: { option_1: 'L' }, quantity: '15', unitCost: '10000', retailPrice: '20000', reorderPoint: '1' }],
        }],
      },
    });
    assert.equal(pur.status, 201);
    const debt = await env.api('/api/suppliers/opening-debt', {
      method: 'POST',
      body: { supplierId: sup.json.id, storeId: env.storeId, amount: '20000', idempotencyKey: randomUUID(), notes: 'رصيد سابق' },
    });
    assert.equal(debt.status, 201);

    const today = todayInCairo();
    const fm = (await env.api(`/api/reports/financial-map?storeId=${env.storeId}&from=${today}&to=${today}`)).json;
    assert.equal(fm.summary.totalPurchasesBilled, '150000');
    assert.equal(fm.summary.openingDebts, '20000');

    const data = (await env.api(`/api/data?storeId=${env.storeId}`)).json;
    const s = data.suppliers.find((x) => x.id === sup.json.id);
    assert.equal(s.totalPurchased, '150000');
    assert.equal(s.purchaseCount, 1);
    assert.equal(s.openingDebts, '20000');
    assert.equal(s.balanceDue, '170000');
  } finally {
    await env.cleanup();
  }
});

test('Post-dc382da Item 1 & Item 2: Sales net column header updated and naive SQLite UTC timestamps parse as UTC (Cairo +2)', async () => {
  // 1. Unit checks for parseDbTimestamp
  assert.equal(parseDbTimestamp('2026-12-06 22:30:00').toISOString(), '2026-12-06T22:30:00.000Z');
  assert.equal(parseDbTimestamp('2026-12-06T22:30:00.000Z').toISOString(), '2026-12-06T22:30:00.000Z');
  assert.equal(parseDbTimestamp('2026-12-07T00:30:00+02:00').toISOString(), '2026-12-06T22:30:00.000Z');

  // 2. Sales column label updated in app.js (and CSV does not carry old wording)
  const appJs = await readFile(join(WEB_DIR, 'public', 'app.js'), 'utf8');
  const serverMjs = await readFile(join(WEB_DIR, 'server.mjs'), 'utf8');
  assert.ok(appJs.includes('صافي الفاتورة (حتى آخر الفترة)'));
  assert.ok(!appJs.includes('صافي الفاتورة (بعد كل المرتجعات)'));
  assert.ok(!serverMjs.includes('صافي الفاتورة (بعد كل المرتجعات)'));

  // 3. End-to-end DB + API verification for naive SQLite UTC timestamps on users and sales
  const env = await startIsolatedApp('retailos-naive-utc-');
  try {
    const emp = await env.api('/api/users', {
      method: 'POST',
      body: {
        fullName: 'موظف منتصف الليل',
        username: 'midnight_emp',
        password: 'Password!1234',
        role: 'CASHIER',
        storeId: env.storeId,
      },
    });
    assert.equal(emp.status, 201);

    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'ملابس' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'مورد' } });
    await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-UTC-1',
        totalAmount: '10000',
        paidAmount: '0',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'تيشيرت',
          sku: 'TS-UTC-1',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['M'] }],
          variants: [{ sku: 'TS-UTC-1-M', attributes: { option_1: 'M' }, quantity: '5', unitCost: '2000', retailPrice: '15000', reorderPoint: '1' }],
        }],
      },
    });
    const data = (await env.api('/api/data')).json;
    const variant = data.products[0].variants[0];
    await env.api('/api/shifts/start', { method: 'POST', body: { storeId: env.storeId, openingCash: '0' } });
    const sale = await env.api('/api/checkout', {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId: variant.id, quantity: '1' }],
        paymentMethod: 'CASH',
        amountPaidMinor: '15000',
      },
    });
    assert.equal(sale.status, 201);

    // Backdate both rows to naive SQLite CURRENT_TIMESTAMP UTC format '2026-12-06 22:30:00' (= 2026-12-07 00:30 Cairo)
    await withRawDb(env.dbPath, (raw) => {
      raw.prepare("UPDATE users SET created_at = '2026-12-06 22:30:00', employment_start_date = NULL WHERE id = ?").run(emp.json.id);
      raw.exec('DROP TRIGGER IF EXISTS trg_sales_no_update');
      raw.prepare("UPDATE sales SET created_at = '2026-12-06 22:30:00' WHERE id = ?").run(sale.json.id);
      raw.exec(`
        CREATE TRIGGER trg_sales_no_update
        BEFORE UPDATE ON sales
        BEGIN
          SELECT RAISE(ABORT, 'sales is append-only: corrections must be compensating entries');
        END;
      `);
    });

    // User created_at parses as 2026-12-06T22:30:00.000Z and employmentStartDate falls back to Cairo date 2026-12-07
    const dataAfter = (await env.api(`/api/data?storeId=${env.storeId}`)).json;
    const fetchedUser = dataAfter.users.find((u) => u.id === emp.json.id);
    assert.equal(fetchedUser.createdAt, '2026-12-06T22:30:00.000Z');
    assert.equal(fetchedUser.employmentStartDate, '2026-12-07');

    // Formatting fetchedUser.createdAt in Africa/Cairo produces 07/12/2026, 12:30 AM (ص)
    const cairoDisplay = new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(fetchedUser.createdAt));
    assert.equal(cairoDisplay.replaceAll('\u200f', ''), '07/12/2026، 12:30 ص');

    // Sale with naive '2026-12-06 22:30:00' lands on 2026-12-07 in Cairo, NOT 2026-12-06
    const dec07 = (await env.api(`/api/sales?storeId=${env.storeId}&from=2026-12-07&to=2026-12-07`)).json.payload;
    assert.equal(dec07.sales.length, 1);
    assert.equal(dec07.sales[0].id, sale.json.id);
    assert.equal(dec07.sales[0].createdAt, '2026-12-06T22:30:00.000Z');

    const dec06 = (await env.api(`/api/sales?storeId=${env.storeId}&from=2026-12-06&to=2026-12-06`)).json.payload;
    assert.equal(dec06.sales.length, 0);
  } finally {
    await env.cleanup();
  }
});

test('Migration 039 / ISO UTC source fix: 00:30 Cairo & 00:00:00.000 Cairo purchase, payment, and refund land on Cairo day without changing trial balance, cash, or supplier balances', async () => {
  const clockRef = { ms: Date.parse('2026-12-06T22:00:00.000Z') }; // 2026-12-07 00:00:00.000 Africa/Cairo
  const env = await startIsolatedApp('retailos-m039-', { clockRef });
  try {
    const cat = await env.api('/api/categories', { method: 'POST', body: { name: 'ملابس' } });
    const sup = await env.api('/api/suppliers', { method: 'POST', body: { name: 'تاجر منتصف الليل' } });
    assert.equal(sup.status, 201);

    // 1. Purchase at exact midnight 00:00:00.000 Cairo (2026-12-06T22:00:00.000Z): 200.00 EGP paid in full
    const pur0000 = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-0000',
        totalAmount: '20000',
        paidAmount: '20000',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'كاب منتصف الليل',
          sku: 'CP-0000',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['ONE'] }],
          variants: [{ sku: 'CP-0000-ONE', attributes: { option_1: 'ONE' }, quantity: '2', unitCost: '10000', retailPrice: '15000', reorderPoint: '1' }],
        }],
      },
    });
    assert.equal(pur0000.status, 201);

    // Advance clock forward to 00:30 Cairo (2026-12-06T22:30:00.000Z)
    clockRef.ms = Date.parse('2026-12-06T22:30:00.000Z');

    // 2. Purchase at 00:30 Cairo: 500.00 EGP, 100.00 paid initially
    const pur0030 = await env.api('/api/purchases', {
      method: 'POST',
      body: {
        supplierId: sup.json.id,
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'P-0030',
        totalAmount: '50000',
        paidAmount: '10000',
        paymentMethod: 'CASH',
        items: [],
        newProducts: [{
          name: 'جاكيت',
          sku: 'JK-0030',
          categoryId: cat.json.id,
          options: [{ key: 'option_1', name: 'المقاس', values: ['L'] }],
          variants: [{ sku: 'JK-0030-L', attributes: { option_1: 'L' }, quantity: '5', unitCost: '10000', retailPrice: '20000', reorderPoint: '1' }],
        }],
      },
    });
    assert.equal(pur0030.status, 201);

    // 3. Supplier payment at 00:30 Cairo: 400.00 EGP (pays P-0030 in full)
    const pay0030 = await env.api(`/api/purchases/${pur0030.json.id}/payments`, {
      method: 'POST',
      body: {
        storeId: env.storeId,
        amount: '40000',
        paymentMethod: 'CASH',
        idempotencyKey: randomUUID(),
      },
    });
    assert.equal(pay0030.status, 201);

    // 4. Supplier return (1 unit = 100.00 EGP credit) + supplier refund at 00:30 Cairo (100.00 EGP cash back)
    const purList = (await env.api(`/api/purchases?storeId=${env.storeId}`)).json.payload.purchases;
    const pRow = purList.find((p) => p.id === pur0030.json.id);
    const supRet = await env.api(`/api/purchases/${pur0030.json.id}/returns`, {
      method: 'POST',
      body: {
        storeId: env.storeId,
        idempotencyKey: randomUUID(),
        items: [{ purchaseItemId: pRow.items[0].id, quantity: '1' }],
      },
    });
    assert.equal(supRet.status, 201);

    const supRef = await env.api(`/api/suppliers/${sup.json.id}/refunds`, {
      method: 'POST',
      body: {
        storeId: env.storeId,
        amount: '10000',
        paymentMethod: 'CASH',
        idempotencyKey: randomUUID(),
        notes: 'استرداد 00:30 القاهرة',
      },
    });
    assert.equal(supRef.status, 201);

    // Verify every newly written created_at is ISO-8601 UTC with trailing Z (no naive space format)
    await withRawDb(env.dbPath, (raw) => {
      const isoZ = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
      for (const tbl of ['suppliers', 'supplier_purchases', 'supplier_purchase_items', 'supplier_payments', 'supplier_refunds']) {
        const rows = raw.prepare(`SELECT created_at FROM ${tbl}`).all();
        assert.ok(rows.length > 0, `${tbl} must have rows`);
        for (const r of rows) {
          assert.match(r.created_at, isoZ, `${tbl}.created_at should be ISO UTC with Z, got ${r.created_at}`);
        }
      }
    });

    // Capture baseline accounting & supplier totals before setting midnight/00:30 Cairo timestamps
    const tbBefore = (await env.api(`/api/reports/trial-balance?storeId=${env.storeId}`)).json;
    const dataBefore = (await env.api(`/api/data?storeId=${env.storeId}`)).json;
    const traderBefore = dataBefore.suppliers.find((s) => s.id === sup.json.id);

    // Stamp exact midnight 00:00:00.000 Cairo (2026-12-06T22:00:00.000Z) on P-0000
    // and 00:30:00.000 Cairo (2026-12-06T22:30:00.000Z) on P-0030, its payment, return, and refund
    await withRawDb(env.dbPath, (raw) => {
      raw.exec('DROP TRIGGER IF EXISTS trg_supplier_purchases_locked_financials');
      raw.exec('DROP TRIGGER IF EXISTS trg_supplier_payments_locked_identity');
      raw.exec('DROP TRIGGER IF EXISTS trg_supplier_returns_immutable_update');
      raw.exec('DROP TRIGGER IF EXISTS trg_supplier_refunds_no_update');
      raw.exec('DROP TRIGGER IF EXISTS trg_journal_entries_immutable_update');
      raw.prepare("UPDATE supplier_purchases SET purchased_at = '2026-12-06T22:00:00.000Z', created_at = '2026-12-06T22:00:00.000Z' WHERE id = ?").run(pur0000.json.id);
      raw.prepare("UPDATE supplier_payments SET paid_at = '2026-12-06T22:00:00.000Z', created_at = '2026-12-06T22:00:00.000Z' WHERE purchase_id = ?").run(pur0000.json.id);
      raw.prepare("UPDATE supplier_purchases SET purchased_at = '2026-12-06T22:30:00.000Z', created_at = '2026-12-06T22:30:00.000Z' WHERE id = ?").run(pur0030.json.id);
      raw.prepare("UPDATE supplier_payments SET paid_at = '2026-12-06T22:30:00.000Z', created_at = '2026-12-06T22:30:00.000Z' WHERE purchase_id = ?").run(pur0030.json.id);
      raw.prepare("UPDATE supplier_returns SET created_at = '2026-12-06T22:30:00.000Z' WHERE purchase_id = ?").run(pur0030.json.id);
      raw.prepare("UPDATE supplier_refunds SET refunded_at = '2026-12-06T22:30:00.000Z', created_at = '2026-12-06T22:30:00.000Z' WHERE supplier_id = ?").run(sup.json.id);
      raw.prepare("UPDATE journal_entries SET entry_date = '2026-12-07', created_at = '2026-12-06T22:30:00.000Z' WHERE tenant_id = ? AND store_id = ?").run(env.tenantId, env.storeId);
    });

    // Purchase report: all rows appear on 2026-12-07 and NONE on 2026-12-06
    const rep07 = (await env.api(`/api/reports/purchases?storeId=${env.storeId}&from=2026-12-07&to=2026-12-07`)).json;
    const rep06 = (await env.api(`/api/reports/purchases?storeId=${env.storeId}&from=2026-12-06&to=2026-12-06`)).json;
    assert.equal(rep07.suppliers.length, 1);
    assert.equal(rep07.suppliers[0].invoiceCount, '2');
    assert.equal(rep07.suppliers[0].totalAmount.amount, '70000');
    assert.equal(rep07.suppliers[0].paidAmount.amount, '70000');
    assert.equal(rep07.suppliers[0].refundedToStore.amount, '10000');
    assert.equal(rep07.suppliers[0].balanceDue.amount, '0');
    assert.equal(rep06.suppliers.length, 0);

    // Financial map: all rows appear on 2026-12-07 and NONE on 2026-12-06
    const fm07 = (await env.api(`/api/reports/financial-map?storeId=${env.storeId}&from=2026-12-07&to=2026-12-07`)).json;
    const fm06 = (await env.api(`/api/reports/financial-map?storeId=${env.storeId}&from=2026-12-06&to=2026-12-06`)).json;
    assert.equal(fm07.summary.totalPurchasesBilled, '70000');
    assert.equal(fm07.summary.totalSupplierPaid, '70000');
    assert.equal(fm07.summary.totalSupplierRefunded, '10000');
    assert.equal(fm06.summary.totalPurchasesBilled, '0');
    assert.equal(fm06.summary.totalSupplierPaid, '0');
    assert.equal(fm06.summary.totalSupplierRefunded, '0');

    // Traders screen (/api/purchases date filter + /api/data): rows on 2026-12-07, none on 2026-12-06, totals unchanged
    const traders07 = (await env.api(`/api/purchases?storeId=${env.storeId}&from=2026-12-07&to=2026-12-07`)).json.payload;
    const traders06 = (await env.api(`/api/purchases?storeId=${env.storeId}&from=2026-12-06&to=2026-12-06`)).json.payload;
    assert.equal(traders07.purchases.length, 2);
    assert.equal(traders07.summary.totalPurchased.amount, '70000');
    assert.equal(traders07.summary.refundedToStore.amount, '10000');
    assert.equal(traders06.purchases.length, 0);
    assert.equal(traders06.summary.totalPurchased.amount, '0');
    assert.equal(traders06.summary.refundedToStore.amount, '0');

    const dataAfter = (await env.api(`/api/data?storeId=${env.storeId}`)).json;
    const trader = dataAfter.suppliers.find((s) => s.id === sup.json.id);
    assert.equal(trader.totalPurchased, traderBefore.totalPurchased);
    assert.equal(trader.totalPaid, traderBefore.totalPaid);
    assert.equal(trader.refundedToStore, traderBefore.refundedToStore);
    assert.equal(trader.balanceDue, traderBefore.balanceDue);
    assert.equal(trader.totalPurchased, '70000');
    assert.equal(trader.totalPaid, '70000');
    assert.equal(trader.refundedToStore, '10000');
    assert.equal(trader.balanceDue, '0');

    // Trial balance, cash (1010), and supplier payable (2010) are unchanged and balanced
    const tb = (await env.api(`/api/reports/trial-balance?storeId=${env.storeId}`)).json;
    assert.equal(tb.totals?.isBalanced ?? tb.isBalanced, true);
    const acc1010Before = tbBefore.accounts.find((a) => a.accountCode === '1010');
    const acc2010Before = tbBefore.accounts.find((a) => a.accountCode === '2010');
    const acc1010 = tb.accounts.find((a) => a.accountCode === '1010');
    const acc2010 = tb.accounts.find((a) => a.accountCode === '2010');
    assert.equal(acc1010.creditBalance.amount, acc1010Before.creditBalance.amount);
    assert.equal(acc1010.debitBalance.amount, acc1010Before.debitBalance.amount);
    assert.equal(acc2010.creditBalance.amount, acc2010Before.creditBalance.amount);
    assert.equal(acc2010.debitBalance.amount, acc2010Before.debitBalance.amount);
    assert.equal(acc1010.creditBalance.amount, '60000'); // -700.00 paid + 100.00 refund
    assert.equal(acc2010.creditBalance.amount, '0'); // 0.00 settled payable
    assert.equal(acc2010.debitBalance.amount, '0');
  } finally {
    await env.cleanup();
  }
});
