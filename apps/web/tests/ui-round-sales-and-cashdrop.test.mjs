import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  CARTON_SIZES,
  CARTON_TYPES,
  QUICK_COLORS,
  buildMultiCartonDistribution,
  mergeDuplicateSkuNewProducts,
} from '../public/carton-presets.mjs';
import { resolveSupportWhatsappConfig } from '../public/support-config.mjs';
import { createServerApp } from '../server.mjs';
import { cleanupTempDir, createTestTempDir } from './e2e-server-harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));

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

async function startSalesTestApp(prefix) {
  const dataDir = await createTestTempDir(prefix);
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

  const cat = await post('/api/categories', { name: 'ملابس' });
  const sup = await post('/api/suppliers', { name: 'مورد الجملة' });

  // Purchase 10 units @ 200.00 EGP cost (20000 minor), retail 500.00 EGP (50000 minor)
  await post('/api/purchases', {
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
  });

  const refreshed = await (await fetch(`${baseUrl}/api/data`)).json();
  const variantId = refreshed.products[0].variants[0].id;
  await post('/api/shifts/start', { storeId, openingCash: '0' });

  return { app, dataDir, baseUrl, storeId, variantId, post };
}

test('Sales page netSales agrees with dashboard مبيعات اليوم and P&L, keeps total - cost = profit, and omits pre-discount fields', async () => {
  const { app, dataDir, baseUrl, storeId, variantId, post } = await startSalesTestApp('retailos-sales-dashboard-tie-');
  try {
    // Sale #1: 2 units @ 500.00 EGP, 150.00 EGP discount -> paid 850.00 EGP (85000)
    const sale1 = await post('/api/checkout', {
      storeId,
      idempotencyKey: randomUUID(),
      items: [{ variantId, quantity: '2' }],
      cartDiscount: '15000',
      paymentMethod: 'CASH',
      amountPaidMinor: '85000',
    });
    // Sale #2: 1 unit @ 500.00 EGP, no discount -> paid 500.00 EGP (50000)
    await post('/api/checkout', {
      storeId,
      idempotencyKey: randomUUID(),
      items: [{ variantId, quantity: '1' }],
      paymentMethod: 'CASH',
      amountPaidMinor: '50000',
    });
    // Partial return: 1 unit from Sale #1 -> refunded 425.00 EGP (42500)
    await post(`/api/sales/${sale1.id}/returns`, {
      storeId,
      idempotencyKey: randomUUID(),
      paymentMethod: 'CASH',
      items: [{ originalSaleItemId: sale1.items[0].id, quantity: '1' }],
    });

    const tzOffset = new Date().getTimezoneOffset();
    const localNow = new Date(Date.now() - tzOffset * 60_000);
    const today = localNow.toISOString().slice(0, 10);

    const salesRes = await fetch(
      `${baseUrl}/api/sales?storeId=${encodeURIComponent(storeId)}&from=${today}&to=${today}&tzOffset=${tzOffset}&limit=50&offset=0`,
    );
    assert.equal(salesRes.status, 200);
    const { payload } = await salesRes.json();
    const { summary, sales } = payload;

    // Actual paid = 85000 + 50000 = 135000; refunds = 42500; netSales = 92500
    assert.equal(summary.grossSales.amount, '135000');
    assert.equal(summary.returnsTotal.amount, '42500');
    assert.equal(summary.netSales.amount, '92500');
    assert.equal(summary.preDiscount, undefined);
    assert.equal(summary.discounts, undefined);
    assert.equal(summary.preDiscountNetSales, undefined);

    // Every row has netTotal - cogs === grossProfit on the actual-paid basis
    for (const row of sales) {
      assert.equal(
        BigInt(row.netTotal.amount) - BigInt(row.cogs.amount),
        BigInt(row.grossProfit.amount),
      );
    }

    // Must equal Dashboard's مبيعات اليوم (summary.todayRevenue) for the same day
    const dashData = await (await fetch(`${baseUrl}/api/data?storeId=${encodeURIComponent(storeId)}`)).json();
    assert.equal(summary.netSales.amount, dashData.summary.todayRevenue.amount);

    // Must equal P&L netSales and keep Trial Balance balanced
    const plRes = await fetch(
      `${baseUrl}/api/reports/profit-loss?storeId=${encodeURIComponent(storeId)}&from=${today}&to=${today}&tzOffset=${tzOffset}`,
    );
    assert.equal(plRes.status, 200);
    const { profitLoss } = await plRes.json();
    assert.equal(summary.netSales.amount, profitLoss.netSales.amount);

    const tb = await (await fetch(`${baseUrl}/api/reports/trial-balance?storeId=${encodeURIComponent(storeId)}`)).json();
    assert.equal(tb.totals.isBalanced, true);
  } finally {
    await app.shutdown();
    await cleanupTempDir(dataDir);
  }
});

test('Discounted sale fully returned shows 0 in both the sale row and the summary', async () => {
  const { app, dataDir, baseUrl, storeId, variantId, post } = await startSalesTestApp('retailos-sales-full-return-');
  try {
    // Discounted sale: 2 units @ 500.00 EGP, 150.00 EGP discount -> paid 850.00 EGP (85000)
    const sale = await post('/api/checkout', {
      storeId,
      idempotencyKey: randomUUID(),
      items: [{ variantId, quantity: '2' }],
      cartDiscount: '15000',
      paymentMethod: 'CASH',
      amountPaidMinor: '85000',
    });

    // Full return of all 2 units -> refunded 850.00 EGP (85000)
    await post(`/api/sales/${sale.id}/returns`, {
      storeId,
      idempotencyKey: randomUUID(),
      paymentMethod: 'CASH',
      items: [{ originalSaleItemId: sale.items[0].id, quantity: '2' }],
    });

    const salesRes = await fetch(`${baseUrl}/api/sales?storeId=${encodeURIComponent(storeId)}&limit=50&offset=0`);
    assert.equal(salesRes.status, 200);
    const { payload } = await salesRes.json();

    assert.equal(payload.sales.length, 1);
    const row = payload.sales[0];
    assert.equal(row.returnStatus, 'FULL');
    assert.equal(row.originalTotal.amount, '85000');
    assert.equal(row.returnedAmount.amount, '85000');
    assert.equal(row.netTotal.amount, '0');
    assert.equal(row.cogs.amount, '0');
    assert.equal(row.grossProfit.amount, '0');

    assert.equal(payload.summary.grossSales.amount, '85000');
    assert.equal(payload.summary.returnsTotal.amount, '85000');
    assert.equal(payload.summary.netSales.amount, '0');
    assert.equal(payload.summary.cogs.amount, '0');
    assert.equal(payload.summary.grossProfit.amount, '0');
  } finally {
    await app.shutdown();
    await cleanupTempDir(dataDir);
  }
});

test('GET /api/sales filters status = COMPLETED so voided/non-completed sales cannot drift from P&L', async () => {
  const { app, dataDir, baseUrl, storeId, variantId, post } = await startSalesTestApp('retailos-sales-completed-filter-');
  try {
    const completedSale = await post('/api/checkout', {
      storeId,
      idempotencyKey: randomUUID(),
      items: [{ variantId, quantity: '1' }],
      paymentMethod: 'CASH',
      amountPaidMinor: '50000',
    });
    // Insert a non-COMPLETED (VOIDED) sale directly in isolated test SQLite (sales table is append-only)
    const { DatabaseSync } = await import('node:sqlite');
    const sqlite = new DatabaseSync(join(dataDir, 'retailos.sqlite'));
    try {
      const refRow = sqlite.prepare('SELECT * FROM sales WHERE id = ?').get(completedSale.id);
      const refItem = sqlite.prepare('SELECT * FROM sale_items WHERE sale_id = ?').get(completedSale.id);
      const voidId = randomUUID();
      const voidSaleRow = {
        ...refRow,
        id: voidId,
        sale_number: 'INV-VOID-9999',
        status: 'VOIDED',
        idempotency_key: randomUUID(),
      };
      const saleCols = Object.keys(voidSaleRow);
      sqlite.prepare(`INSERT INTO sales (${saleCols.join(', ')}) VALUES (${saleCols.map(() => '?').join(', ')})`).run(
        ...saleCols.map((c) => voidSaleRow[c]),
      );
      const voidItemRow = {
        ...refItem,
        id: randomUUID(),
        sale_id: voidId,
      };
      const itemCols = Object.keys(voidItemRow);
      sqlite.prepare(`INSERT INTO sale_items (${itemCols.join(', ')}) VALUES (${itemCols.map(() => '?').join(', ')})`).run(
        ...itemCols.map((c) => voidItemRow[c]),
      );
    } finally {
      sqlite.close();
    }

    const salesRes = await fetch(`${baseUrl}/api/sales?storeId=${encodeURIComponent(storeId)}&limit=50&offset=0`);
    assert.equal(salesRes.status, 200);
    const { payload } = await salesRes.json();

    assert.equal(payload.total, 1);
    assert.equal(payload.sales.length, 1);
    assert.equal(payload.sales[0].id, completedSale.id);
    assert.equal(payload.summary.invoiceCount, 1);
    assert.equal(payload.summary.netSales.amount, '50000');

    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
    const plRes = await fetch(`${baseUrl}/api/reports/profit-loss?storeId=${encodeURIComponent(storeId)}&from=2020-01-01&to=${today}`);
    assert.equal(plRes.status, 200);
    const { profitLoss } = await plRes.json();
    assert.equal(payload.summary.netSales.amount, profitLoss.netSales.amount);
  } finally {
    await app.shutdown();
    await cleanupTempDir(dataDir);
  }
});

test('UI Tasks 6 & 7: account codes removed, unified account names, and cash-drop button restricted to OWNER/STORE_MANAGER', async () => {
  const rawAppSource = await readFile(join(here, '..', 'public', 'app.js'), 'utf8');
  const appSource = rawAppSource
    .replace(/^\s*import\s*\{[\s\S]*?\}\s*from\s*['"]\.\/carton-presets\.mjs['"];?\s*/u, '')
    .replace(/^\s*import\s*\{[\s\S]*?\}\s*from\s*['"]\.\/support-config\.mjs['"];?\s*/u, '');

  const modalRoot = {
    innerHTML: '',
    querySelector: () => ({ addEventListener() {} }),
    querySelectorAll: () => [],
  };
  const stubEl = {
    innerHTML: '',
    value: '',
    textContent: '',
    style: {},
    dataset: {},
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    setAttribute() {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  };
  const context = {
    window: {
      __RETAILOS_DISABLE_AUTOSTART__: true,
      location: { href: 'http://127.0.0.1:4310/', reload() {} },
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    },
    document: {
      querySelector: (sel) => (sel === '#modal-root' ? modalRoot : null),
      querySelectorAll: () => [],
      getElementById: () => null,
      createElement: () => ({ ...stubEl }),
      addEventListener() {},
      removeEventListener() {},
      body: { ...stubEl, append() {} },
      documentElement: {
        dataset: {},
        setAttribute() {},
        style: {},
        classList: { add() {}, remove() {}, toggle() {} },
      },
    },
    getComputedStyle: () => ({ getPropertyValue: () => '#FFFFFF' }),
    CSS: { escape: (s) => String(s) },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: {},
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        accounts: [
          {
            accountCode: '1010',
            accountName: 'درج النقدية',
            debitTotal: { amount: '50000', currency: 'EGP', decimals: 2 },
            creditTotal: { amount: '0', currency: 'EGP', decimals: 2 },
            debitBalance: { amount: '50000', currency: 'EGP', decimals: 2 },
            creditBalance: { amount: '0', currency: 'EGP', decimals: 2 },
          },
          {
            accountCode: '1015',
            accountName: 'الخزينة الرئيسية',
            debitTotal: { amount: '20000', currency: 'EGP', decimals: 2 },
            creditTotal: { amount: '0', currency: 'EGP', decimals: 2 },
            debitBalance: { amount: '20000', currency: 'EGP', decimals: 2 },
            creditBalance: { amount: '0', currency: 'EGP', decimals: 2 },
          },
          {
            accountCode: '1020',
            accountName: 'البنك والتحصيل الإلكتروني',
            debitTotal: { amount: '10000', currency: 'EGP', decimals: 2 },
            creditTotal: { amount: '0', currency: 'EGP', decimals: 2 },
            debitBalance: { amount: '10000', currency: 'EGP', decimals: 2 },
            creditBalance: { amount: '0', currency: 'EGP', decimals: 2 },
          },
        ],
        totals: {
          isBalanced: true,
          debitTotal: { amount: '80000', currency: 'EGP', decimals: 2 },
          creditTotal: { amount: '80000', currency: 'EGP', decimals: 2 },
          debitBalanceTotal: { amount: '80000', currency: 'EGP', decimals: 2 },
          creditBalanceTotal: { amount: '80000', currency: 'EGP', decimals: 2 },
        },
        payload: {
          total: 1,
          entries: [{
            entryNumber: 'JE-0001',
            date: '2026-12-06',
            sourceType: 'SALE',
            description: 'بيع نقدي',
            debitTotal: '50000',
            creditTotal: '50000',
            balanced: true,
          }],
        },
      }),
    }),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000000' },
    console,
    URL,
    URLSearchParams,
    Intl,
    Date,
    CARTON_SIZES,
    CARTON_TYPES,
    QUICK_COLORS,
    buildMultiCartonDistribution,
    mergeDuplicateSkuNewProducts,
    resolveSupportWhatsappConfig,
  };
  vm.createContext(context);
  vm.runInContext(appSource, context, { filename: 'app.js' });

  const makeState = (role, cashierMode = false) => `
    state.data = {
      company: { name: 'رَفّ', currency: 'EGP' },
      selectedStoreId: 'store-1',
      stores: [{ id: 'store-1', name: 'الفرع الرئيسي' }],
      user: { id: 'u-1', role: '${role}', fullName: 'مستخدم' },
      capabilities: {
        cashierMode: ${cashierMode},
        canDiscount: true,
        canViewAccounting: ${role !== 'CASHIER'},
      },
      activeShift: { id: 'sh-1', shiftNumber: 'SH-01', startedAt: '2026-12-06T08:00:00.000Z' },
      products: [],
      categories: [],
      treasuryBalances: {
        drawer: { amount: '50000', currency: 'EGP', decimals: 2 },
        safe: { amount: '20000', currency: 'EGP', decimals: 2 },
        bank: { amount: '10000', currency: 'EGP', decimals: 2 },
      },
      openingBalanceEntry: null,
    };
  `;

  // 1. OWNER sees cash-drop in POS open-shift banner and unified treasury labels without 1010/1015/1020
  const ownerPosHtml = vm.runInContext(`${makeState('OWNER', false)} posView();`, context);
  assert.match(ownerPosHtml, /سحب للخزينة/);
  assert.match(ownerPosHtml, /data-cash-drop/);

  const treasuryHtml = vm.runInContext('renderTreasuryOverviewPanel()', context);
  assert.match(treasuryHtml, /الدرج النقدي/);
  assert.match(treasuryHtml, /الخزينة/);
  assert.match(treasuryHtml, /المحفظة/);
  assert.doesNotMatch(treasuryHtml, /1010|1015|1020/);

  // 2. Opening Cash Modal keeps cashDrawer/cashSafe/bank field names and hides 1010/1015/1020/3010
  vm.runInContext('showOpeningCashModal()', context);
  assert.match(modalRoot.innerHTML, /name="cashDrawer"/);
  assert.match(modalRoot.innerHTML, /name="cashSafe"/);
  assert.match(modalRoot.innerHTML, /name="bank"/);
  assert.doesNotMatch(modalRoot.innerHTML, /1010|1015|1020|3010/);

  // 3. Cash Drop Modal pre-fills fromAccount=1010 to toAccount=1015 with server enum values preserved & codes hidden in visible text
  vm.runInContext("showTreasuryTransferModal({ fromAccount: '1010', toAccount: '1015' })", context);
  assert.match(modalRoot.innerHTML, /<option value="1010" selected>الدرج النقدي<\/option>/);
  assert.match(modalRoot.innerHTML, /<option value="1015" selected>الخزينة<\/option>/);
  assert.match(modalRoot.innerHTML, /<option value="1020"\s*>المحفظة<\/option>/);
  assert.doesNotMatch(modalRoot.innerHTML, /\(1010\)|\(1015\)|\(1020\)/);

  // 4. STORE_MANAGER also sees cash-drop
  const mgrPosHtml = vm.runInContext(`${makeState('STORE_MANAGER', false)} posView();`, context);
  assert.match(mgrPosHtml, /data-cash-drop/);

  // 5. CASHIER and AUDITOR NEVER see cash-drop
  const cashierPosHtml = vm.runInContext(`${makeState('CASHIER', true)} posView();`, context);
  assert.doesNotMatch(cashierPosHtml, /data-cash-drop/);
  assert.doesNotMatch(cashierPosHtml, /سحب للخزينة/);

  const auditorPosHtml = vm.runInContext(`${makeState('AUDITOR', false)} posView();`, context);
  assert.doesNotMatch(auditorPosHtml, /data-cash-drop/);
  assert.doesNotMatch(auditorPosHtml, /سحب للخزينة/);

  // 6. Trial Balance removes الكود column & maps unified account names; Journal Ledger removes رقم القيد
  await vm.runInContext(`${makeState('OWNER', false)} showTrialBalanceModal()`, context);
  assert.doesNotMatch(modalRoot.innerHTML, /<th>الكود<\/th>/);
  assert.doesNotMatch(modalRoot.innerHTML, />1010<|>1015<|>1020</);
  assert.match(modalRoot.innerHTML, /الدرج النقدي/);
  assert.match(modalRoot.innerHTML, /الخزينة/);
  assert.match(modalRoot.innerHTML, /المحفظة/);

  await vm.runInContext('showJournalLedgerModal()', context);
  assert.doesNotMatch(modalRoot.innerHTML, /رقم القيد/);
  assert.doesNotMatch(modalRoot.innerHTML, /JE-0001/);
});
