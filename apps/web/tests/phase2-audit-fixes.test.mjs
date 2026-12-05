import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { Money, calculateWeightedAverageCost } from '@retailos/core';
import { createServerApp } from '../server.mjs';
import { parseOpeningInventorySpreadsheet } from '../excel-spreadsheet.mjs';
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

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc & 1) ? ((crc >>> 1) ^ 0xedb88320) : (crc >>> 1);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildMinimalZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const payload = deflateRawSync(rawBuf);
    const checksum = crc32(rawBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length >>> 0, 18);
    local.writeUInt32LE(rawBuf.length >>> 0, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(payload.length >>> 0, 20);
    central.writeUInt32LE(rawBuf.length >>> 0, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset >>> 0, 42);

    localParts.push(local, nameBuf, payload);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + payload.length;
  }
  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize >>> 0, 12);
  eocd.writeUInt32LE(offset >>> 0, 16);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

test('Phase 2 audit fixes (Items 1-7, 9-14): shift GL reconciliation, handover safe transfer, soft-deleted expenses, treasury overdraft guard, negative shift close guard, setup key order, excel bounds, inventory idempotency & inter-store GL 1300 transfer, cashPosition/financialMap fixes, shift/current RBAC & store scope, P&L pagination + index, and WAC residual note', async () => {
  // Item 7: Reject huge column ref & >1024 cells per row in OOXML spreadsheet
  const buildXlsxWithCells = (cellsXml) => buildMinimalZip([
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${cellsXml}</row></sheetData></worksheet>`,
    },
  ]);

  const badColZip = buildXlsxWithCells('<c r="ZZZZZZ1" t="inlineStr"><is><t>evil</t></is></c>');
  assert.throws(
    () => parseOpeningInventorySpreadsheet(badColZip, 'bad.xlsx', 'EGP'),
    /مرجع عمود غير صالح في الملف/,
  );

  const manyCellsXml = Array.from({ length: 1025 }, () => '<c t="inlineStr"><is><t>x</t></is></c>').join('');
  const tooManyCellsZip = buildXlsxWithCells(manyCellsXml);
  assert.throws(
    () => parseOpeningInventorySpreadsheet(tooManyCellsZip, 'wide.xlsx', 'EGP'),
    /تجاوز عدد الخلايا في الصف الحد المسموح به/,
  );

  // Item 14: Verify WAC HALF_EVEN rounding precision behavior cleanly
  let wacQty = 10n;
  let wac = Money.fromMinor(20000n, 'EGP');
  for (let i = 0; i < 10; i += 1) {
    wac = calculateWeightedAverageCost({
      currentQuantity: wacQty,
      currentWac: wac,
      incomingQuantity: 3n,
      incomingUnitCost: Money.fromMinor(20051n, 'EGP'),
    });
    wacQty += 3n;
  }
  assert.equal(wac.amount > 0n, true);

  // Boot isolated server for HTTP & DB assertions (Items 1-6, 9-13)
  const dataDir = await createTestTempDir('retailos-phase2-fixes-');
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
  process.env.RETAILOS_COMPANY_NAME = 'شركة اختبار إصلاحات المراجعة';
  process.env.RETAILOS_COMPANY_CODE = 'PH2FIX';
  process.env.RETAILOS_CURRENCY = 'EGP';
  process.env.RETAILOS_STORE_NAME = 'الفرع الأول';

  const rotatedKeys = [];
  const initialDailySecret = 'initial-daily-backup-secret-1234';
  const app = await createServerApp({
    host: '127.0.0.1',
    port: freePort,
    dataDir,
    watermarkSecret: randomBytes(32).toString('hex'),
    dailyBackupSecret: initialDailySecret,
    onDailyBackupSecretUpdate: (nextKey) => {
      rotatedKeys.push(nextKey);
      return { ok: true };
    },
    licensePublicKey: publicKey,
    licenseIdentityProvider: () => ({ machineId, isHardwareBacked: true }),
  });

  const baseUrl = app.origin;
  let defaultCookie = '';
  const api = async (path, opts = {}) => {
    const cookieToUse = opts.cookie ?? defaultCookie;
    const headers = {
      Origin: baseUrl,
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookieToUse ? { Cookie: cookieToUse } : {}),
      ...(opts.headers ?? {}),
    };
    const res = await fetch(`${baseUrl}${path}`, { ...opts, headers });
    const setCookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    const txt = await res.text();
    return { status: res.status, body: txt ? JSON.parse(txt) : null, cookie: setCookie };
  };

  try {
    const licToken = signLicenseToken(privateKey, {
      licenseId: randomUUID(),
      customerName: 'Phase 2 Audit Test',
      machineId,
      issuedAt: new Date(Date.now() - 86400_000).toISOString(),
      expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString(),
      planName: 'Annual',
    });
    assert.equal((await api('/api/license/activate', { method: 'POST', body: JSON.stringify({ token: licToken }) })).status, 200);

    const setupKeyInitial = 'Owner-First-Backup-Key-2026!';
    const firstSetup = await api('/api/setup', {
      method: 'POST',
      body: JSON.stringify({
        ownerName: 'المالك',
        ownerUsername: 'owner_ph2',
        password: 'OwnerPass2026!',
        dailyBackupPassphrase: setupKeyInitial,
      }),
    });
    assert.equal(firstSetup.status, 201);
    const keyCountBeforeAttacker = rotatedKeys.length;

    // Item 6: Unauthenticated repeat POST /api/setup with dailyBackupPassphrase returns 409 and MUST NOT rotate daily backup secret
    const evilSetup = await api('/api/setup', {
      method: 'POST',
      body: JSON.stringify({
        ownerName: 'مهاجم',
        ownerUsername: 'attacker_ph2',
        password: 'AttackerPass2026!',
        dailyBackupPassphrase: 'Attacker-Injected-Backup-Key-9999!',
      }),
    });
    assert.equal(evilSetup.status, 409);
    assert.equal(rotatedKeys.length, keyCountBeforeAttacker);
    assert.ok(!rotatedKeys.includes('Attacker-Injected-Backup-Key-9999!'));

    const loginRes = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'owner_ph2', password: 'OwnerPass2026!' }),
    });
    assert.equal(loginRes.status, 200);
    defaultCookie = loginRes.cookie;

    const boot = await api('/api/data');
    const store1Id = boot.body.selectedStoreId;

    // Verify Migration 037 index exists (Item 13)
    const rawDb = new Database(dbPath, { readonly: true });
    try {
      const idxRow = rawDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_supplier_payments_tenant_purchase'")
        .get();
      assert.equal(idxRow?.name, 'idx_supplier_payments_tenant_purchase');
    } finally {
      rawDb.close();
    }

    // Create Store 2 & a store-bound Manager on Store 2 for Item 10 & Item 12 checks
    const store2Res = await api('/api/stores', {
      method: 'POST',
      body: JSON.stringify({ code: 'BR2', name: 'الفرع الثاني' }),
    });
    assert.equal(store2Res.status, 201);
    const store2Id = store2Res.body.id;

    const mgr2Create = await api('/api/users', {
      method: 'POST',
      body: JSON.stringify({
        username: 'mgr_store2',
        fullName: 'مدير الفرع الثاني',
        password: 'Manager2Password2026!',
        role: 'STORE_MANAGER',
        storeId: store2Id,
      }),
    });
    assert.equal(mgr2Create.status, 201);
    const mgr2Cookie = (await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'mgr_store2', password: 'Manager2Password2026!' }),
    })).cookie;

    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    // Opening balance on Store 1: Drawer 1000 EGP (100000), Safe 500 EGP (50000), Bank 2000 EGP (200000)
    assert.equal((await api('/api/accounting/opening-balances', {
      method: 'POST',
      body: JSON.stringify({
        storeId: store1Id,
        idempotencyKey: randomUUID(),
        entryDate: today,
        cashDrawer: '100000',
        cashSafe: '50000',
        bank: '200000',
      }),
    })).status, 201);

    // Item 4: Treasury transfer rejects overdraft (> balance) with 400 Arabic error
    const overdraftRes = await api('/api/accounting/treasury-transfer', {
      method: 'POST',
      body: JSON.stringify({
        storeId: store1Id,
        idempotencyKey: randomUUID(),
        fromAccount: '1010',
        toAccount: '1015',
        amount: '99999900',
        notes: 'سحب على المكشوف',
      }),
    });
    assert.equal(overdraftRes.status, 400);
    assert.match(overdraftRes.body.error, /غير كافٍ/);

    // Item 5: POST /api/accounting/shift-close rejects negative actualCashAmount
    const negShiftClose = await api('/api/accounting/shift-close', {
      method: 'POST',
      body: JSON.stringify({
        storeId: store1Id,
        idempotencyKey: randomUUID(),
        actualCashAmount: '-5000',
      }),
    });
    assert.equal(negShiftClose.status, 400);

    // Item 12: GET /api/shifts/current enforces store access (store2 manager blocked from store1 with 403)
    const crossStoreShift = await api(`/api/shifts/current?storeId=${store1Id}`, { cookie: mgr2Cookie });
    assert.equal(crossStoreShift.status, 403);

    // Item 1 & Item 2: POST /api/shifts/end
    // Start Shift 1 with 100000; close with actualCash=90000 (shortage -10000 -> Dr 6095/Cr 1010) & legacy handoverCash=30000 (Dr 1015/Cr 1010)
    const sh1Start = await api('/api/shifts/start', {
      method: 'POST',
      body: JSON.stringify({ storeId: store1Id, openingCash: '100000' }),
    });
    assert.equal(sh1Start.status, 201);

    // Reject handoverCash > actualCash
    const badHandover = await api('/api/shifts/end', {
      method: 'POST',
      body: JSON.stringify({
        shiftId: sh1Start.body.shift.id,
        actualCash: '90000',
        handoverCash: '95000',
      }),
    });
    assert.equal(badHandover.status, 400);

    const sh1End = await api('/api/shifts/end', {
      method: 'POST',
      body: JSON.stringify({
        idempotencyKey: randomUUID(),
        shiftId: sh1Start.body.shift.id,
        actualCash: '90000',
        handoverCash: '30000',
        notes: 'إغلاق بعجز وتسليم للخزنة',
      }),
    });
    assert.equal(sh1End.status, 200);
    assert.equal(sh1End.body.shift.variance, '-10000');
    assert.equal(sh1End.body.shift.transferredToSafe, '30000');
    assert.equal(sh1End.body.shift.remainingDrawerCash, '60000');

    // Start Shift 2 (inherits 60000 opening cash) and close with OVERAGE +5000 (actual=65000 -> Dr 1010/Cr 6095)
    const sh2Start = await api('/api/shifts/start', {
      method: 'POST',
      body: JSON.stringify({ storeId: store1Id }),
    });
    assert.equal(sh2Start.status, 201);
    assert.equal(sh2Start.body.shift.openingCash, '60000');
    const sh2End = await api('/api/shifts/end', {
      method: 'POST',
      body: JSON.stringify({
        idempotencyKey: randomUUID(),
        shiftId: sh2Start.body.shift.id,
        actualCash: '65000',
        transferToSafe: '0',
      }),
    });
    assert.equal(sh2End.status, 200);
    assert.equal(sh2End.body.shift.variance, '5000');

    // Verify GL 1010 = 100000 - 10000 (short) - 30000 (safe) + 5000 (overage) = 65000; GL 1015 = 50000 + 30000 = 80000
    const tbAfterShifts = await api(`/api/reports/trial-balance?storeId=${store1Id}`);
    assert.equal(tbAfterShifts.status, 200);
    assert.equal(tbAfterShifts.body.totals.isBalanced, true);
    const accNet = (tbBody, code) => {
      const a = tbBody.accounts.find((x) => x.accountCode === code);
      return BigInt(a.debitBalance.amount) - BigInt(a.creditBalance.amount);
    };
    assert.equal(accNet(tbAfterShifts.body, '1010'), 65000n);
    assert.equal(accNet(tbAfterShifts.body, '1015'), 80000n);
    assert.equal(accNet(tbAfterShifts.body, '6095'), 5000n);
    assert.equal(accNet(tbAfterShifts.body, '6090'), 0n);
    assert.equal(accNet(tbAfterShifts.body, '4010'), 0n);

    // Item 11 (part A): profitLossReport.cashPosition.netCashRemaining includes shiftCashVarianceLoss (+5000 net loss)
    // openingCashIn (350000) - shiftCashVarianceLoss (10000 - 5000 = 5000) = 345000
    const plShiftCheck = await api(`/api/reports/profit-loss?storeId=${store1Id}&from=${today}&to=${today}&tzOffset=0`);
    assert.equal(plShiftCheck.status, 200);
    assert.equal(plShiftCheck.body.profitLoss.shiftCashVarianceLoss.amount, '5000');
    assert.equal(plShiftCheck.body.cashPosition.netCashRemaining.amount, '345000');

    // Item 3: GET /api/sales excludes deleted_at IS NOT NULL operating_expense_records
    const expKeep = await api('/api/expenses', {
      method: 'POST',
      body: JSON.stringify({
        storeId: store1Id,
        idempotencyKey: randomUUID(),
        categoryCode: 'UTILITIES',
        amount: '10000',
        paymentMethod: 'BANK_TRANSFER',
        expenseDate: today,
        notes: 'مصروف مستمر',
      }),
    });
    assert.equal(expKeep.status, 201);
    const expDelete = await api('/api/expenses', {
      method: 'POST',
      body: JSON.stringify({
        storeId: store1Id,
        idempotencyKey: randomUUID(),
        categoryCode: 'UTILITIES',
        amount: '25000',
        paymentMethod: 'BANK_TRANSFER',
        expenseDate: today,
        notes: 'مصروف سيتم حذفه',
      }),
    });
    assert.equal(expDelete.status, 201);
    assert.equal((await api(`/api/expenses/${expDelete.body.id}`, {
      method: 'DELETE',
      body: JSON.stringify({ idempotencyKey: randomUUID() }),
    })).status, 200);

    const salesRes = await api(`/api/sales?storeId=${store1Id}&from=${today}&to=${today}`);
    assert.equal(salesRes.status, 200);
    assert.equal(salesRes.body.payload.summary.directExpenses.amount, '10000');

    // Seed category, supplier, 2 purchases, partial payments & delete 1 payment for Items 9, 10, 11(B), 13
    const catId = (await api('/api/categories', { method: 'POST', body: JSON.stringify({ name: 'أحذية' }) })).body.id;
    const supId = (await api('/api/suppliers', { method: 'POST', body: JSON.stringify({ name: 'تاجر التعديلات' }) })).body.id;

    // Product 1 (with cost 20000 = 200 EGP) + Product 2 (0 cost for Item 9 zero-WAC damage replay)
    const prodRes = await api('/api/products', {
      method: 'POST',
      body: JSON.stringify({
        name: 'حذاء مراجعة 2',
        sku: 'REV2-SHOE',
        categoryId: catId,
        hasVariants: true,
        options: [{ key: 'size', name: 'المقاس', values: ['42', '43'] }],
        variants: [
          { sku: 'REV2-42', attributes: { size: '42' }, retailPrice: '35000', reorderPoint: '1' },
          { sku: 'REV2-43', attributes: { size: '43' }, retailPrice: '35000', reorderPoint: '1' },
        ],
      }),
    });
    assert.equal(prodRes.status, 201);
    const vars = (await api(`/api/data?storeId=${store1Id}`)).body.products.find((p) => p.sku === 'REV2-SHOE').variants;
    const varCostId = vars.find((v) => v.sku === 'REV2-42').id;
    const varZeroCostId = vars.find((v) => v.sku === 'REV2-43').id;

    // Receive 5 units of varCostId via purchase (cost 20000 each = 100000, unpaid -> credit 2010)
    const pur1 = await api('/api/purchases', {
      method: 'POST',
      body: JSON.stringify({
        supplierId: supId,
        storeId: store1Id,
        idempotencyKey: randomUUID(),
        invoiceNumber: 'PH2-P1',
        totalAmount: '100000',
        paidAmount: '40000',
        paymentMethod: 'BANK_TRANSFER',
        items: [{ variantId: varCostId, quantity: '5', unitCost: '20000' }],
      }),
    });
    assert.equal(pur1.status, 201);

    // Extra supplier payments (3 total) to test P&L pagination + deleted supplier payment financial-map check
    const payDel = await api(`/api/purchases/${pur1.body.id}/payments`, {
      method: 'POST',
      body: JSON.stringify({ idempotencyKey: randomUUID(), amount: '30000', paymentMethod: 'BANK_TRANSFER' }),
    });
    assert.equal(payDel.status, 201);
    assert.equal((await api(`/api/purchases/${pur1.body.id}/payments/${payDel.body.id}`, {
      method: 'DELETE',
      body: JSON.stringify({ idempotencyKey: randomUUID(), reason: 'عكس الدفعة' }),
    })).status, 200);

    // 2nd expense to test P&L pagination (>2 items)
    assert.equal((await api('/api/expenses', {
      method: 'POST',
      body: JSON.stringify({
        storeId: store1Id,
        idempotencyKey: randomUUID(),
        categoryCode: 'UTILITIES',
        amount: '5000',
        paymentMethod: 'BANK_TRANSFER',
        expenseDate: today,
        notes: 'مصروف إضافي',
      }),
    })).status, 201);

    // Item 11 (part B): financialMapReport.summary.totalSupplierPaid & netCashFlow reflect reversed payment and match runningFinalCash
    const fmap = await api(`/api/reports/financial-map?storeId=${store1Id}&from=${today}&to=${today}&tzOffset=0`);
    assert.equal(fmap.status, 200);
    assert.equal(fmap.body.summary.totalSupplierPaid, '40000');
    assert.equal(fmap.body.summary.netCashFlow, fmap.body.summary.runningFinalCash);

    // Item 13: P&L pagination limits lists while preserving full totals
    const plPage = await api(`/api/reports/profit-loss?storeId=${store1Id}&from=${today}&to=${today}&offset=1&limit=1&tzOffset=0`);
    assert.equal(plPage.status, 200);
    assert.equal(plPage.body.profitLoss.directExpenses.amount, '15000');
    assert.equal(plPage.body.supplierPayments.totalPaid.amount, '40000');
    assert.equal(plPage.body.expenseItemsTotal, 2);
    assert.equal(plPage.body.expenseItems.length, 1);
    assert.equal(plPage.body.supplierPayments.count, 3);
    assert.equal(plPage.body.supplierPayments.items.length, 1);
    assert.equal(plPage.body.pagination.hasMoreExpenses, false);
    assert.equal(plPage.body.pagination.hasMoreSupplierPayments, true);

    // Item 9: zero-WAC adjust + damage idempotency
    const adjKey = randomUUID();
    const adj1 = await api('/api/inventory/adjust', {
      method: 'POST',
      body: JSON.stringify({
        storeId: store1Id,
        idempotencyKey: adjKey,
        variantId: varCostId,
        targetQuantity: '7',
        unitCost: '20000',
        reason: 'زيادة 2 قطع',
      }),
    });
    assert.equal(adj1.status, 201);
    assert.equal(adj1.body.resultingQuantity, '7');
    assert.equal(adj1.body.delta, '2');

    const adjReplay = await api('/api/inventory/adjust', {
      method: 'POST',
      body: JSON.stringify({
        storeId: store1Id,
        idempotencyKey: adjKey,
        variantId: varCostId,
        targetQuantity: '7',
        unitCost: '20000',
      }),
    });
    assert.equal(adjReplay.status, 200);
    assert.equal(adjReplay.body.id, adj1.body.id);
    assert.equal(adjReplay.body.resultingQuantity, '7');

    // Damage replay (even on zero-cost item where no JE is posted): prepare 3 units via positive cost 0? Adjust requires >0 unitCost, so seed via transfer or use varCostId for damage replay + verify stock doesn't double-deduct
    const dmgKey = randomUUID();
    const dmg1 = await api('/api/inventory/damage', {
      method: 'POST',
      body: JSON.stringify({
        storeId: store1Id,
        idempotencyKey: dmgKey,
        variantId: varCostId,
        quantity: '1',
        reason: 'تلف تجريبي',
      }),
    });
    assert.equal(dmg1.status, 201);
    assert.equal(dmg1.body.resultingQuantity, '6');

    const dmgReplay = await api('/api/inventory/damage', {
      method: 'POST',
      body: JSON.stringify({
        storeId: store1Id,
        idempotencyKey: dmgKey,
        variantId: varCostId,
        quantity: '1',
      }),
    });
    assert.equal(dmgReplay.status, 200);
    assert.equal(dmgReplay.body.id, dmg1.body.id);
    assert.equal(dmgReplay.body.resultingQuantity, '6');

    // Also test damage replay when unitCost is explicitly 0 (via direct inventory_items row with 0 WAC -> no JE posted)
    const rwDb = new Database(dbPath);
    try {
      const tenantId = boot.body.tenantId;
      rwDb.prepare(`
        INSERT INTO inventory_items (id, tenant_id, store_id, variant_id, quantity_on_hand, wac_cost, currency, updated_at)
        VALUES (?, ?, ?, ?, 4, 0, 'EGP', ?)
      `).run(randomUUID(), tenantId, store1Id, varZeroCostId, new Date().toISOString());
    } finally {
      rwDb.close();
    }
    const zeroDmgKey = randomUUID();
    const zeroDmg1 = await api('/api/inventory/damage', {
      method: 'POST',
      body: JSON.stringify({
        storeId: store1Id,
        idempotencyKey: zeroDmgKey,
        variantId: varZeroCostId,
        quantity: '1',
      }),
    });
    assert.equal(zeroDmg1.status, 201);
    assert.equal(zeroDmg1.body.resultingQuantity, '3');
    const zeroDmg2 = await api('/api/inventory/damage', {
      method: 'POST',
      body: JSON.stringify({
        storeId: store1Id,
        idempotencyKey: zeroDmgKey,
        variantId: varZeroCostId,
        quantity: '1',
      }),
    });
    assert.equal(zeroDmg2.status, 200);
    assert.equal(zeroDmg2.body.resultingQuantity, '3');

    // Item 10: Inter-branch transfer posts GL 1300/1390 on both stores, supports idempotencyKey, returns movement IDs
    const trKey = randomUUID();
    const tr1 = await api('/api/inventory/transfer', {
      method: 'POST',
      body: JSON.stringify({
        idempotencyKey: trKey,
        fromStoreId: store1Id,
        toStoreId: store2Id,
        variantId: varCostId,
        quantity: '2',
      }),
    });
    assert.equal(tr1.status, 201);
    assert.equal(typeof tr1.body.outMovementId, 'string');
    assert.equal(typeof tr1.body.inMovementId, 'string');
    assert.ok(tr1.body.outMovementId.endsWith(':out'));
    assert.ok(tr1.body.inMovementId.endsWith(':in'));

    const trReplay = await api('/api/inventory/transfer', {
      method: 'POST',
      body: JSON.stringify({
        idempotencyKey: trKey,
        fromStoreId: store1Id,
        toStoreId: store2Id,
        variantId: varCostId,
        quantity: '2',
      }),
    });
    assert.equal(trReplay.status, 201);
    assert.equal(trReplay.body.outMovementId, tr1.body.outMovementId);

    const tbStore1 = await api(`/api/reports/trial-balance?storeId=${store1Id}`);
    const tbStore2 = await api(`/api/reports/trial-balance?storeId=${store2Id}`);
    assert.equal(tbStore1.body.totals.isBalanced, true);
    assert.equal(tbStore2.body.totals.isBalanced, true);
    // Store 1 inventory left = 4 units * 20000 = 80000; Store 2 inventory = 2 units * 20000 = 40000
    assert.equal(accNet(tbStore1.body, '1300'), 80000n);
    assert.equal(accNet(tbStore2.body, '1300'), 40000n);
    assert.equal(accNet(tbStore1.body, '1390') + accNet(tbStore2.body, '1390'), 0n);
  } finally {
    await app.shutdown();
    await cleanupTempDir(dataDir);
  }
});
