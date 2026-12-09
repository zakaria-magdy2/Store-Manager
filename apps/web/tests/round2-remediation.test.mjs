import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createServer as createNetServer } from 'node:net';
import { readFile } from 'node:fs/promises';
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

async function startIsolatedApp(prefix = 'retailos-r2-') {
  const dataDir = await createTestTempDir(prefix);
  const dbPath = join(dataDir, 'retailos.sqlite');
  const freePort = await getFreePort();
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const machineId = 'ROS-HARD-5289-TEST';

  process.env.NODE_ENV = 'test';
  process.env.PORT = String(freePort);
  process.env.RETAILOS_DATA_DIR = dataDir;
  process.env.RETAILOS_DB_PATH = dbPath;
  process.env.RETAILOS_COMPANY_NAME = 'شركة اختبار إصلاحات الجولة الثانية';
  process.env.RETAILOS_COMPANY_CODE = 'R2FIX';
  process.env.RETAILOS_CURRENCY = 'EGP';
  process.env.RETAILOS_STORE_NAME = 'الفرع الرئيسي';

  const app = await createServerApp({
    host: '127.0.0.1',
    port: freePort,
    dataDir,
    watermarkSecret: randomBytes(32).toString('hex'),
    dailyBackupSecret: 'round2-remediation-secret-1234',
    onDailyBackupSecretUpdate: () => ({ ok: true }),
    licensePublicKey: publicKey,
    licenseIdentityProvider: () => ({ machineId, isHardwareBacked: true }),
  });

  try {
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
      const text = await res.text();
      let body = text;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        // Keep plain text responses available to test diagnostics.
      }
      return { status: res.status, headers: res.headers, body, text, cookie: setCookie };
    };

    const licToken = signLicenseToken(privateKey, {
      licenseId: randomUUID(),
      customerName: 'Round2 Audit Fix',
      machineId,
      issuedAt: new Date(Date.now() - 86400_000).toISOString(),
      expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString(),
      planName: 'Annual',
    });
    const licRes = await api('/api/license/activate', { method: 'POST', body: JSON.stringify({ token: licToken }) });
    assert.equal(licRes.status, 200, JSON.stringify(licRes.body));

    const setupRes = await api('/api/setup', {
      method: 'POST',
      body: JSON.stringify({
        ownerName: 'المالك',
        ownerUsername: 'owner_r2',
        password: 'OwnerR2Pass2026!',
      }),
    });
    assert.equal(setupRes.status, 201, JSON.stringify(setupRes.body));

    const loginRes = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'owner_r2', password: 'OwnerR2Pass2026!' }),
    });
    assert.equal(loginRes.status, 200, JSON.stringify(loginRes.body));
    defaultCookie = loginRes.cookie;

    const boot = await api('/api/data');
    assert.equal(boot.status, 200);

    return {
      app,
      dataDir,
      dbPath,
      baseUrl,
      ownerCookie: defaultCookie,
      defaultStoreId: boot.body.selectedStoreId,
      api,
      accNet(tbBody, code) {
        const a = tbBody.accounts.find((x) => x.accountCode === code);
        assert.ok(a, `Expected account ${code} in trial balance`);
        return BigInt(a.debitBalance.amount) - BigInt(a.creditBalance.amount);
      },
      resetOpenShifts() {
        const r = new Database(dbPath);
        try {
          r.prepare("UPDATE cashier_shifts SET status = 'CLOSED', ended_at = datetime('now') WHERE status = 'OPEN'").run();
        } finally {
          r.close();
        }
      },
      async cleanup() {
        await app.shutdown();
        await cleanupTempDir(dataDir);
      },
    };
  } catch (err) {
    await app.shutdown().catch(() => undefined);
    await cleanupTempDir(dataDir).catch(() => undefined);
    throw err;
  }
}

test('Round 2 Remediation Suite (P0-1, P0-2, P0-3)', async (t) => {
  const ctx = await startIsolatedApp('r2-suite-');
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

  try {
    await t.test('[P0-1] shift-close followed by shifts/end with different actualCash + transferToSafe must conflict/guard 1010 and return ledger actualCash', async () => {
      const storeRes = await ctx.api('/api/stores', {
        method: 'POST',
        body: JSON.stringify({ name: 'فرع ب1', code: 'P01' }),
      });
      assert.equal(storeRes.status, 201);
      const storeId = storeRes.body.id;

      assert.equal((await ctx.api('/api/accounting/opening-balances', {
        method: 'POST',
        body: JSON.stringify({
          storeId,
          idempotencyKey: randomUUID(),
          entryDate: today,
          cashDrawer: '100000',
          cashSafe: '0',
          bank: '0',
        }),
      })).status, 201);

      const sStart = await ctx.api('/api/shifts/start', {
        method: 'POST',
        body: JSON.stringify({ storeId, openingCash: '100000' }),
      });
      assert.equal(sStart.status, 201);
      const shiftId = sStart.body.shift.id;

      try {
        // Close drawer via /api/accounting/shift-close with 80,000 actual (20,000 shortage -> GL 1010 = 80,000, GL 6095 = 20,000 DR)
        const sc1 = await ctx.api('/api/accounting/shift-close', {
          method: 'POST',
          body: JSON.stringify({ storeId, shiftId, idempotencyKey: randomUUID(), actualCashAmount: '80000' }),
        });
        assert.equal(sc1.status, 201);

        // Repeating /api/accounting/shift-close with a different amount must return ledger actualCash ('80000'), NOT caller's '95000'
        const sc2 = await ctx.api('/api/accounting/shift-close', {
          method: 'POST',
          body: JSON.stringify({ storeId, shiftId, idempotencyKey: randomUUID(), actualCashAmount: '95000' }),
        });
        assert.equal(sc2.status, 200);
        assert.equal(sc2.body.alreadyRecorded, true);
        assert.equal(sc2.body.actualCash.amount, '80000');

        // Calling /api/shifts/end with a different actualCash ('95000') & transferToSafe ('95000') must reject (409) instead of transferring 95,000 from an 80,000 drawer!
        const badEnd = await ctx.api('/api/shifts/end', {
          method: 'POST',
          body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId, actualCash: '95000', transferToSafe: '95000' }),
        });
        assert.equal(badEnd.status, 409, JSON.stringify(badEnd.body));

        // Confirm GL 1010 stayed non-negative (80,000) and balanced
        const tbMid = await ctx.api(`/api/reports/trial-balance?storeId=${storeId}`);
        assert.equal(tbMid.status, 200);
        assert.equal(tbMid.body.totals.isBalanced, true);
        assert.equal(ctx.accNet(tbMid.body, '1010'), 80000n);
        assert.equal(ctx.accNet(tbMid.body, '6095'), 20000n);

        // Calling /api/shifts/end with matching actualCash ('80000') and safe transfer ('50000') succeeds cleanly
        const goodEnd = await ctx.api('/api/shifts/end', {
          method: 'POST',
          body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId, actualCash: '80000', transferToSafe: '50000' }),
        });
        assert.equal(goodEnd.status, 200, JSON.stringify(goodEnd.body));
        assert.equal(goodEnd.body.shift.actualCash, '80000');
        assert.equal(goodEnd.body.shift.variance, '-20000');
        assert.equal(goodEnd.body.shift.remainingDrawerCash, '30000');

        const tbFinal = await ctx.api(`/api/reports/trial-balance?storeId=${storeId}`);
        assert.equal(tbFinal.body.totals.isBalanced, true);
        assert.equal(ctx.accNet(tbFinal.body, '1010'), 30000n);
        assert.equal(ctx.accNet(tbFinal.body, '1015'), 50000n);
        assert.equal(ctx.accNet(tbFinal.body, '6095'), 20000n);
      } finally {
        await ctx.api('/api/shifts/end', {
          method: 'POST',
          body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId, actualCash: '80000', transferToSafe: '0' }),
        }).catch(() => undefined);
      }
    });

    await t.test('[P0-2] Shift opening balance defaults to live 1010, handles between-shift expenses, prior-shift expense deletion, and opening variance in 6095', async () => {
      ctx.resetOpenShifts();
      // Subcase (a): First shift without openingCash must inherit live GL 1010 (70,000), NOT 0
      const sA = (await ctx.api('/api/stores', { method: 'POST', body: JSON.stringify({ name: 'فرع أ2', code: 'P02A' }) })).body.id;
      assert.equal((await ctx.api('/api/accounting/opening-balances', {
        method: 'POST',
        body: JSON.stringify({ storeId: sA, idempotencyKey: randomUUID(), entryDate: today, cashDrawer: '70000', cashSafe: '0', bank: '0' }),
      })).status, 201);

      const dataA = await ctx.api(`/api/data?storeId=${sA}`);
      assert.equal(dataA.body.suggestedOpeningCash, '70000');

      const firstShiftA = await ctx.api('/api/shifts/start', {
        method: 'POST',
        body: JSON.stringify({ storeId: sA }),
      });
      assert.equal(firstShiftA.status, 201);
      assert.equal(firstShiftA.body.shift.openingCash, '70000');
      assert.equal((await ctx.api('/api/shifts/end', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: firstShiftA.body.shift.id, actualCash: '72000', transferToSafe: '0' }),
      })).status, 200);

      // Subcase (b): Expense from CASH_DRAWER between closed shift (remaining 72,000) and next shift -> GL 1010 = 70,000 -> next shift opens at 70,000
      const betweenExp = await ctx.api('/api/expenses', {
        method: 'POST',
        body: JSON.stringify({
          storeId: sA,
          idempotencyKey: randomUUID(),
          categoryCode: 'SUPPLIES',
          expenseDate: today,
          amount: '2000',
          paymentMethod: 'CASH_DRAWER',
          notes: 'مصروف بين الشيفتات',
        }),
      });
      assert.equal(betweenExp.status, 201, JSON.stringify(betweenExp.body));

      const dataABetween = await ctx.api(`/api/data?storeId=${sA}`);
      assert.equal(dataABetween.body.suggestedOpeningCash, '70000');

      const secondShiftA = await ctx.api('/api/shifts/start', {
        method: 'POST',
        body: JSON.stringify({ storeId: sA }),
      });
      assert.equal(secondShiftA.status, 201);
      assert.equal(secondShiftA.body.shift.openingCash, '70000');
      assert.equal((await ctx.api('/api/shifts/end', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: secondShiftA.body.shift.id, actualCash: '70000', transferToSafe: '0' }),
      })).status, 200);

      // Subcase (c): Deleting a Shift 1 expense during Shift 2 must NOT yield negative cashExpenses or negative expectedCash or block closing
      const sC = (await ctx.api('/api/stores', { method: 'POST', body: JSON.stringify({ name: 'فرع ج2', code: 'P02C' }) })).body.id;
      assert.equal((await ctx.api('/api/accounting/opening-balances', {
        method: 'POST',
        body: JSON.stringify({ storeId: sC, idempotencyKey: randomUUID(), entryDate: today, cashDrawer: '70000', cashSafe: '0', bank: '0' }),
      })).status, 201);

      const shC1 = await ctx.api('/api/shifts/start', { method: 'POST', body: JSON.stringify({ storeId: sC }) });
      assert.equal(shC1.status, 201);
      const expInC1 = await ctx.api('/api/expenses', {
        method: 'POST',
        body: JSON.stringify({
          storeId: sC,
          idempotencyKey: randomUUID(),
          categoryCode: 'SUPPLIES',
          expenseDate: today,
          amount: '5000',
          paymentMethod: 'CASH_DRAWER',
          notes: 'مصروف شيفت 1',
        }),
      });
      assert.equal(expInC1.status, 201);
      assert.equal((await ctx.api('/api/shifts/end', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: shC1.body.shift.id, actualCash: '65000', transferToSafe: '0' }),
      })).status, 200);

      const shC2 = await ctx.api('/api/shifts/start', { method: 'POST', body: JSON.stringify({ storeId: sC }) });
      assert.equal(shC2.status, 201);
      assert.equal(shC2.body.shift.openingCash, '65000');

      const delExpRes = await ctx.api(`/api/expenses/${expInC1.body.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ idempotencyKey: randomUUID() }),
      });
      assert.equal(delExpRes.status, 200, JSON.stringify(delExpRes.body));

      const curC2 = await ctx.api(`/api/shifts/current?storeId=${sC}`);
      assert.equal(curC2.status, 200);
      assert.ok(BigInt(curC2.body.currentShift.cashExpenses) >= 0n, `cashExpenses went negative: ${curC2.body.currentShift.cashExpenses}`);
      assert.equal(curC2.body.currentShift.cashExpenses, '0');
      assert.ok(BigInt(curC2.body.currentShift.expectedCash) >= 0n);
      assert.equal(curC2.body.currentShift.expectedCash, '70000');

      const closeC2 = await ctx.api('/api/shifts/end', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: shC2.body.shift.id, actualCash: '70000', transferToSafe: '0' }),
      });
      assert.equal(closeC2.status, 200);
      assert.equal(closeC2.body.shift.variance, '0');

      const shC3 = await ctx.api('/api/shifts/start', { method: 'POST', body: JSON.stringify({ storeId: sC }) });
      assert.equal(shC3.status, 201);
      assert.equal((await ctx.api('/api/expenses', {
        method: 'POST',
        body: JSON.stringify({ storeId: sC, idempotencyKey: randomUUID(), categoryCode: 'SUPPLIES', expenseDate: today, amount: '80000', paymentMethod: 'CASH_DRAWER' }),
      })).status, 201);
      const curC3 = await ctx.api(`/api/shifts/current?storeId=${sC}`);
      assert.equal(curC3.body.currentShift.expectedCash, '-10000', 'an overdrawn drawer must expose its negative expected balance');
      const endC3 = await ctx.api('/api/shifts/end', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: shC3.body.shift.id, actualCash: '0', transferToSafe: '0' }),
      });
      assert.equal(endC3.status, 200);
      assert.equal(endC3.body.shift.expectedCash, curC3.body.currentShift.expectedCash);
      assert.equal(endC3.body.shift.variance, '10000');

      // Subcase (d): Explicit openingCash differing from GL 1010 must post equity adjustment to 3010 (not 6095) and reconcile GL 1010
      const sD = (await ctx.api('/api/stores', { method: 'POST', body: JSON.stringify({ name: 'فرع د2', code: 'P02D' }) })).body.id;
      assert.equal((await ctx.api('/api/accounting/opening-balances', {
        method: 'POST',
        body: JSON.stringify({ storeId: sD, idempotencyKey: randomUUID(), entryDate: today, cashDrawer: '70000', cashSafe: '0', bank: '0' }),
      })).status, 201);

      const openShortShift = await ctx.api('/api/shifts/start', {
        method: 'POST',
        body: JSON.stringify({ storeId: sD, openingCash: '68500' }),
      });
      assert.equal(openShortShift.status, 201);
      const tbD1 = await ctx.api(`/api/reports/trial-balance?storeId=${sD}`);
      assert.equal(tbD1.body.totals.isBalanced, true);
      assert.equal(ctx.accNet(tbD1.body, '1010'), 68500n);
      assert.equal(ctx.accNet(tbD1.body, '6095'), 0n);
      assert.equal(ctx.accNet(tbD1.body, '3010'), -68500n);

      assert.equal((await ctx.api('/api/shifts/end', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: openShortShift.body.shift.id, actualCash: '68500', transferToSafe: '0' }),
      })).status, 200);

      const openOverShift = await ctx.api('/api/shifts/start', {
        method: 'POST',
        body: JSON.stringify({ storeId: sD, openingCash: '71000' }),
      });
      assert.equal(openOverShift.status, 201);
      const tbD2 = await ctx.api(`/api/reports/trial-balance?storeId=${sD}`);
      assert.equal(tbD2.body.totals.isBalanced, true);
      assert.equal(ctx.accNet(tbD2.body, '1010'), 71000n);
      assert.equal(ctx.accNet(tbD2.body, '6095'), 0n);
      assert.equal(ctx.accNet(tbD2.body, '3010'), -71000n);
      assert.equal((await ctx.api('/api/shifts/end', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: openOverShift.body.shift.id, actualCash: '71000', transferToSafe: '0' }),
      })).status, 200);
    });

    await t.test('[P0-3] stocktake commit must not clamp negative live_quantity (-3 counted as 2 -> +5 variance and final qty 2)', async () => {
      ctx.resetOpenShifts();
      const storeId = (await ctx.api('/api/stores', { method: 'POST', body: JSON.stringify({ name: 'فرع جرد', code: 'P03' }) })).body.id;
      const cat = await ctx.api('/api/categories', { method: 'POST', body: JSON.stringify({ name: 'أحذية جرد' }) });
      assert.equal(cat.status, 201);

      const prod = await ctx.api('/api/products', {
        method: 'POST',
        body: JSON.stringify({
          name: 'حذاء جرد سالب',
          sku: 'NEG-ST-1',
          categoryId: cat.body.id,
          hasVariants: false,
          options: [],
          variants: [{ sku: 'NEG-ST-1-V1', attributes: {}, retailPrice: '50000', reorderPoint: '0' }],
        }),
      });
      assert.equal(prod.status, 201, JSON.stringify(prod.body));
      const dAfterProd = await ctx.api(`/api/data?storeId=${storeId}`);
      const createdProd = dAfterProd.body.products.find((p) => p.id === prod.body.id);
      const variantId = createdProd.variants[0].id;

      const sup = await ctx.api('/api/suppliers', { method: 'POST', body: JSON.stringify({ name: 'مورد الجرد' }) });
      assert.equal(sup.status, 201);
      assert.equal((await ctx.api('/api/purchases', {
        method: 'POST',
        body: JSON.stringify({
          storeId,
          supplierId: sup.body.id,
          idempotencyKey: randomUUID(),
          invoiceNumber: 'INV-NEG-1',
          totalAmount: '20000',
          paidAmount: '0',
          paymentMethod: 'CASH',
          items: [{ variantId, quantity: '1', unitCost: '20000' }],
        }),
      })).status, 201);

      const rawSetupDb = new Database(ctx.dbPath);
      rawSetupDb.prepare('UPDATE tenants SET allow_negative_stock = 1').run();
      rawSetupDb.close();

      const sh = await ctx.api('/api/shifts/start', { method: 'POST', body: JSON.stringify({ storeId, openingCash: '0' }) });
      assert.equal(sh.status, 201);
      assert.equal((await ctx.api('/api/checkout', {
        method: 'POST',
        body: JSON.stringify({
          storeId,
          idempotencyKey: randomUUID(),
          items: [{ variantId, quantity: '4' }],
          payment: { method: 'CASH', amount: '200000' },
        }),
      })).status, 201);
      assert.equal((await ctx.api('/api/shifts/end', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: sh.body.shift.id, actualCash: '200000', transferToSafe: '0' }),
      })).status, 200);

      const beforeData = await ctx.api(`/api/data?storeId=${storeId}`);
      assert.equal(beforeData.body.products.find((p) => p.id === prod.body.id).variants[0].quantity, '-3');

      const stCreate = await ctx.api('/api/stocktakes', {
        method: 'POST',
        body: JSON.stringify({ storeId, idempotencyKey: randomUUID(), scope: 'FULL', includeZeroStock: true, blindMode: false, title: 'جرد رصيد سالب' }),
      });
      assert.equal(stCreate.status, 201, JSON.stringify(stCreate.body));
      const sessionId = stCreate.body.session.id;
      const lineId = stCreate.body.lines.find((l) => l.variantId === variantId).id;

      assert.equal((await ctx.api(`/api/stocktakes/${sessionId}/lines`, {
        method: 'PATCH',
        body: JSON.stringify({ lines: [{ lineId, countedQuantity: 2 }] }),
      })).status, 200);

      const stCommit = await ctx.api(`/api/stocktakes/${sessionId}/commit`, {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: randomUUID(), uncountedStrategy: 'SKIP_UNCOUNTED' }),
      });
      assert.equal(stCommit.status, 200, JSON.stringify(stCommit.body));

      const committedLine = stCommit.body.lines.find((l) => l.variantId === variantId);
      assert.equal(committedLine.expectedQuantity, -3);
      assert.equal(committedLine.varianceQty, 5);

      const afterData = await ctx.api(`/api/data?storeId=${storeId}`);
      assert.equal(afterData.body.products.find((p) => p.id === prod.body.id).variants[0].quantity, '2');
    });

    await t.test('[P1-1] first shift opening cash is posted to drawer and equity so later transfer cannot overdraw 1010', async () => {
      ctx.resetOpenShifts();
      const storeId = ctx.defaultStoreId;
      const category = await ctx.api('/api/categories', { method: 'POST', body: JSON.stringify({ name: 'اختبار رصيد افتتاحي جديد' }) });
      assert.equal(category.status, 201);
      const product = await ctx.api('/api/products', {
        method: 'POST',
        body: JSON.stringify({
          name: 'منتج اختبار الشيفت الأول', sku: `FIRST-SHIFT-${randomUUID().slice(0, 8)}`,
          categoryId: category.body.id, hasVariants: false, options: [],
          variants: [{ sku: `FIRST-SHIFT-V-${randomUUID().slice(0, 8)}`, attributes: {}, retailPrice: '1000', reorderPoint: '0' }],
        }),
      });
      assert.equal(product.status, 201, JSON.stringify(product.body));
      const variantId = (await ctx.api('/api/data')).body.products.find((p) => p.id === product.body.id).variants[0].id;
      const supplier = await ctx.api('/api/suppliers', { method: 'POST', body: JSON.stringify({ name: 'مورد اختبار الشيفت الأول' }) });
      assert.equal(supplier.status, 201);
      assert.equal((await ctx.api('/api/purchases', {
        method: 'POST',
        body: JSON.stringify({
          storeId, supplierId: supplier.body.id, idempotencyKey: randomUUID(), invoiceNumber: `FIRST-${randomUUID().slice(0, 8)}`,
          totalAmount: '500', paidAmount: '0', items: [{ variantId, quantity: '1', unitCost: '500' }],
        }),
      })).status, 201);

      const started = await ctx.api('/api/shifts/start', { method: 'POST', body: JSON.stringify({ storeId, openingCash: '5000' }) });
      assert.equal(started.status, 201, JSON.stringify(started.body));
      const sale = await ctx.api('/api/checkout', {
        method: 'POST',
        body: JSON.stringify({ storeId, idempotencyKey: randomUUID(), items: [{ variantId, quantity: '1' }], payment: { method: 'CASH', amount: '1000' } }),
      });
      assert.equal(sale.status, 201, JSON.stringify(sale.body));
      const ended = await ctx.api('/api/shifts/end', {
        method: 'POST', body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: started.body.shift.id, actualCash: '6000', transferToSafe: '1000' }),
      });
      assert.equal(ended.status, 200, JSON.stringify(ended.body));

      const tb = await ctx.api(`/api/reports/trial-balance?storeId=${storeId}`);
      assert.equal(tb.body.totals.isBalanced, true);
      assert.equal(ctx.accNet(tb.body, '1010'), 5000n, 'drawer should retain the 5,000-piaster opening balance after the sale and safe transfer');
      assert.equal(ctx.accNet(tb.body, '1015'), 1000n);
      assert.equal(ctx.accNet(tb.body, '3010'), -5000n, 'opening drawer cash must have an equity counterpart');
      const pl = await ctx.api(`/api/reports/profit-loss?storeId=${storeId}&from=${today}&to=${today}`);
      assert.equal(BigInt(pl.body.cashPosition.openingCashIn.amount), 5000n, 'opening first-shift cash must appear in cash-flow reporting exactly once');
    });

    await t.test('[Regression] second-shift opening shortage is included once in net cash and financial map', async () => {
      ctx.resetOpenShifts();
      const storeId = (await ctx.api('/api/stores', {
        method: 'POST', body: JSON.stringify({ name: 'فرع منع تكرار عجز الشيفت', code: `SHIFT-OPEN-${randomUUID().slice(0, 6)}` }),
      })).body.id;
      const category = await ctx.api('/api/categories', { method: 'POST', body: JSON.stringify({ name: 'فئة اختبار عجز الشيفت' }) });
      const product = await ctx.api('/api/products', {
        method: 'POST',
        body: JSON.stringify({
          name: 'منتج اختبار عجز الشيفت', sku: `SHIFT-OPEN-P-${randomUUID().slice(0, 6)}`,
          categoryId: category.body.id, hasVariants: false, options: [],
          variants: [{ sku: `SHIFT-OPEN-V-${randomUUID().slice(0, 6)}`, attributes: {}, retailPrice: '1000', reorderPoint: '0' }],
        }),
      });
      const variantId = (await ctx.api('/api/data')).body.products.find((p) => p.id === product.body.id).variants[0].id;
      const supplier = await ctx.api('/api/suppliers', { method: 'POST', body: JSON.stringify({ name: 'مورد اختبار عجز الشيفت' }) });
      const purchase = await ctx.api('/api/purchases', {
        method: 'POST',
        body: JSON.stringify({
          storeId, supplierId: supplier.body.id, idempotencyKey: randomUUID(), invoiceNumber: `SHIFT-OPEN-${randomUUID().slice(0, 6)}`,
          totalAmount: '500', paidAmount: '0', items: [{ variantId, quantity: '1', unitCost: '500' }],
        }),
      });
      assert.equal(purchase.status, 201, JSON.stringify(purchase.body));

      const first = await ctx.api('/api/shifts/start', { method: 'POST', body: JSON.stringify({ storeId, openingCash: '5000' }) });
      assert.equal(first.status, 201, JSON.stringify(first.body));
      const sale = await ctx.api('/api/checkout', {
        method: 'POST',
        body: JSON.stringify({ storeId, idempotencyKey: randomUUID(), items: [{ variantId, quantity: '1' }], payments: [{ method: 'card', amountMinor: '1000' }] }),
      });
      assert.equal(sale.status, 201, JSON.stringify(sale.body));
      const firstEnd = await ctx.api('/api/shifts/end', {
        method: 'POST', body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: first.body.shift.id, actualCash: '5000', transferToSafe: '0' }),
      });
      assert.equal(firstEnd.status, 200, JSON.stringify(firstEnd.body));

      const second = await ctx.api('/api/shifts/start', { method: 'POST', body: JSON.stringify({ storeId, openingCash: '4000' }) });
      assert.equal(second.status, 201, JSON.stringify(second.body));
      const pl = await ctx.api(`/api/reports/profit-loss?storeId=${storeId}&from=${today}&to=${today}`);
      assert.equal(pl.status, 200, JSON.stringify(pl.body));
      const countedCash = BigInt(pl.body.cashPosition.netCashRemaining.amount);
      const tb = await ctx.api(`/api/reports/trial-balance?storeId=${storeId}`);
      const bookedCash = ctx.accNet(tb.body, '1010') + ctx.accNet(tb.body, '1015') + ctx.accNet(tb.body, '1020');
      assert.equal(countedCash, 5000n);
      assert.equal(bookedCash, 5000n);

      const raw = new Database(ctx.dbPath);
      let secondOpenEntryId;
      try {
        secondOpenEntryId = raw.prepare('SELECT id FROM journal_entries WHERE tenant_id = (SELECT id FROM tenants LIMIT 1) AND idempotency_key = ?').get(`shift-open:${second.body.shift.id}`)?.id;
      } finally { raw.close(); }
      assert.ok(secondOpenEntryId, 'the second-shift opening variance must be posted in the journal');
      const map = await ctx.api(`/api/reports/financial-map?storeId=${storeId}&from=${today}&to=${today}`);
      assert.equal(map.status, 200, JSON.stringify(map.body));
      assert.equal(map.body.timeline.filter((event) => event.type === 'OPENING_BALANCE').length, 1, 'only the real first-shift equity injection should be labeled as an opening balance');
      assert.equal(map.body.timeline.some((event) => event.id === secondOpenEntryId && event.type === 'SHIFT_CASH_ADJUSTMENT'), true);
      assert.equal(map.body.timeline.some((event) => event.id === secondOpenEntryId && event.type === 'OPENING_BALANCE'), false);
    });

    await t.test('[P1-2] stocktake commit posts the WAC rounding residual so inventory valuation equals GL 1300', async () => {
      ctx.resetOpenShifts();
      const storeId = ctx.defaultStoreId;
      const category = await ctx.api('/api/categories', { method: 'POST', body: JSON.stringify({ name: 'اختبار تقريب متوسط التكلفة' }) });
      assert.equal(category.status, 201);
      const product = await ctx.api('/api/products', {
        method: 'POST',
        body: JSON.stringify({
          name: 'منتج تقريب متوسط التكلفة', sku: `WAC-${randomUUID().slice(0, 8)}`,
          categoryId: category.body.id, hasVariants: false, options: [],
          variants: [{ sku: `WAC-V-${randomUUID().slice(0, 8)}`, attributes: {}, retailPrice: '1000', reorderPoint: '0' }],
        }),
      });
      assert.equal(product.status, 201);
      const variantId = (await ctx.api('/api/data')).body.products.find((p) => p.id === product.body.id).variants[0].id;
      const supplier = await ctx.api('/api/suppliers', { method: 'POST', body: JSON.stringify({ name: 'مورد تقريب متوسط التكلفة' }) });
      assert.equal(supplier.status, 201);
      for (const unitCost of ['100', '101']) {
        const purchase = await ctx.api('/api/purchases', {
          method: 'POST',
          body: JSON.stringify({
            storeId, supplierId: supplier.body.id, idempotencyKey: randomUUID(), invoiceNumber: `WAC-${unitCost}-${randomUUID().slice(0, 6)}`,
            totalAmount: unitCost, paidAmount: '0', items: [{ variantId, quantity: '1', unitCost }],
          }),
        });
        assert.equal(purchase.status, 201, JSON.stringify(purchase.body));
      }

      const created = await ctx.api('/api/stocktakes', {
        method: 'POST',
        body: JSON.stringify({ storeId, idempotencyKey: randomUUID(), scope: 'FULL', includeZeroStock: true, blindMode: false, title: 'جرد تسوية تقريب WAC' }),
      });
      assert.equal(created.status, 201);
      const line = created.body.lines.find((row) => row.variantId === variantId);
      assert.ok(line);
      assert.equal((await ctx.api(`/api/stocktakes/${created.body.session.id}/lines`, {
        method: 'PATCH', body: JSON.stringify({ lines: [{ lineId: line.id, countedQuantity: 2 }] }),
      })).status, 200);
      const committed = await ctx.api(`/api/stocktakes/${created.body.session.id}/commit`, {
        method: 'POST', body: JSON.stringify({ idempotencyKey: randomUUID(), uncountedStrategy: 'SKIP_UNCOUNTED' }),
      });
      assert.equal(committed.status, 200, JSON.stringify(committed.body));

      const raw = new Database(ctx.dbPath);
      let valuation;
      try {
        valuation = BigInt(raw.prepare(`
          SELECT COALESCE(SUM(quantity_on_hand * wac_cost), 0) AS value
          FROM inventory_items WHERE tenant_id = (SELECT id FROM tenants LIMIT 1) AND store_id = ?
        `).get(storeId).value);
      } finally { raw.close(); }
      const tb = await ctx.api(`/api/reports/trial-balance?storeId=${storeId}`);
      assert.equal(tb.status, 200);
      assert.equal(ctx.accNet(tb.body, '1300'), valuation, 'stocktake rounding adjustment must make WAC valuation equal inventory control account');
      const data = await ctx.api(`/api/data?storeId=${storeId}`);
      assert.equal(BigInt(data.body.inventoryBookValue.amount), ctx.accNet(tb.body, '1300'), 'inventory value shown to managers must come from GL 1300');
    });

    await t.test('[P2-4] negative expected shift cash remains negative and is surfaced as a shortage', async () => {
      ctx.resetOpenShifts();
      const storeId = (await ctx.api('/api/stores', {
        method: 'POST', body: JSON.stringify({ name: 'فرع عجز نقدي متوقع', code: `NEGEXP-${randomUUID().slice(0, 6)}` }),
      })).body.id;
      const started = await ctx.api('/api/shifts/start', { method: 'POST', body: JSON.stringify({ storeId, openingCash: '100' }) });
      assert.equal(started.status, 201, JSON.stringify(started.body));
      const expense = await ctx.api('/api/expenses', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: randomUUID(), storeId, categoryCode: 'UTILITIES', amount: '200', paymentMethod: 'CASH_DRAWER', expenseDate: today }),
      });
      assert.equal(expense.status, 201, JSON.stringify(expense.body));
      const current = await ctx.api('/api/shifts/current');
      assert.equal(current.status, 200, JSON.stringify(current.body));
      assert.equal(current.body.currentShift.expectedCash, '-100', 'the live API must preserve a negative expected drawer balance');
      const ended = await ctx.api('/api/shifts/end', {
        method: 'POST', body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: started.body.shift.id, actualCash: '0', transferToSafe: '0' }),
      });
      assert.equal(ended.status, 200, JSON.stringify(ended.body));
      assert.equal(ended.body.shift.expectedCash, '-100');
      assert.equal(ended.body.shift.variance, '100', 'the displayed closing variance must equal actual cash minus the saved expected balance');
      const shifts = await ctx.api(`/api/shifts?storeId=${storeId}`);
      assert.equal(shifts.status, 200);
      const saved = shifts.body.shifts.find((s) => s.id === started.body.shift.id);
      assert.equal(saved.expectedCash, '-100');
      assert.equal(saved.variance, ended.body.shift.variance, 'the shift history must preserve the same closing variance');
    });

    await t.test('[P1-4] top-products includes productId matching id for sold and purchased products', async () => {
      ctx.resetOpenShifts();
      const storeId = (await ctx.api('/api/stores', { method: 'POST', body: JSON.stringify({ name: 'فرع راكد', code: 'P14' }) })).body.id;
      const cat = (await ctx.api('/api/categories', { method: 'POST', body: JSON.stringify({ name: 'راكد' }) })).body.id;
      const prod = (await ctx.api('/api/products', {
        method: 'POST',
        body: JSON.stringify({
          name: 'موديل مباع 4',
          sku: 'SOLD-P14',
          categoryId: cat,
          hasVariants: false,
          options: [],
          variants: [{ sku: 'SOLD-P14-V1', attributes: {}, retailPrice: '40000', reorderPoint: '1' }],
        }),
      })).body;
      const variantId = (await ctx.api(`/api/data?storeId=${storeId}`)).body.products.find((p) => p.id === prod.id).variants[0].id;
      const sup = (await ctx.api('/api/suppliers', { method: 'POST', body: JSON.stringify({ name: 'تاجر 4' }) })).body.id;
      assert.equal((await ctx.api('/api/purchases', {
        method: 'POST',
        body: JSON.stringify({
          storeId, supplierId: sup, idempotencyKey: randomUUID(), invoiceNumber: 'INV-P14',
          totalAmount: '50000', paidAmount: '0', paymentMethod: 'CASH',
          items: [{ variantId, quantity: '5', unitCost: '10000' }],
        }),
      })).status, 201);
      const sh = (await ctx.api('/api/shifts/start', { method: 'POST', body: JSON.stringify({ storeId, openingCash: '0' }) })).body.shift;
      assert.equal((await ctx.api('/api/checkout', {
        method: 'POST',
        body: JSON.stringify({ storeId, idempotencyKey: randomUUID(), items: [{ variantId, quantity: '1' }], payment: { method: 'CASH', amount: '40000' } }),
      })).status, 201);
      assert.equal((await ctx.api('/api/shifts/end', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: sh.id, actualCash: '40000', transferToSafe: '0' }),
      })).status, 200);

      const topRes = await ctx.api(`/api/reports/top-products?storeId=${storeId}&from=${today}&to=${today}`);
      assert.equal(topRes.status, 200);
      assert.equal(topRes.body.products.length, 1);
      assert.equal(topRes.body.products[0].id, prod.id);
      assert.equal(topRes.body.products[0].productId, prod.id);
      assert.equal(topRes.body.mostPurchasedProducts[0].productId, prod.id);
    });

    await t.test('[P1-7] treasury-transfer checks idempotencyKey before balance check on replay and rejects conflicts with 409', async () => {
      ctx.resetOpenShifts();
      const storeId = (await ctx.api('/api/stores', { method: 'POST', body: JSON.stringify({ name: 'فرع تحويل', code: 'P17' }) })).body.id;
      assert.equal((await ctx.api('/api/accounting/opening-balances', {
        method: 'POST',
        body: JSON.stringify({ storeId, idempotencyKey: randomUUID(), entryDate: today, cashDrawer: '50000', cashSafe: '0', bank: '0' }),
      })).status, 201);

      const transferKey = randomUUID();
      const firstTx = await ctx.api('/api/accounting/treasury-transfer', {
        method: 'POST',
        body: JSON.stringify({ storeId, idempotencyKey: transferKey, fromAccount: '1010', toAccount: '1015', amount: '50000', notes: 'تحويل كامل' }),
      });
      assert.equal(firstTx.status, 201);

      // Replaying exact 100% transfer when GL 1010 is now 0 must return idempotent success, NOT 400!
      const replayTx = await ctx.api('/api/accounting/treasury-transfer', {
        method: 'POST',
        body: JSON.stringify({ storeId, idempotencyKey: transferKey, fromAccount: '1010', toAccount: '1015', amount: '50000', notes: 'تحويل كامل' }),
      });
      assert.equal(replayTx.status, 201, JSON.stringify(replayTx.body));
      assert.equal(replayTx.body.transferred, true);
      assert.equal(replayTx.body.amount.amount, '50000');

      // Reusing same idempotencyKey with different amount must conflict (409)
      const conflictTx = await ctx.api('/api/accounting/treasury-transfer', {
        method: 'POST',
        body: JSON.stringify({ storeId, idempotencyKey: transferKey, fromAccount: '1010', toAccount: '1015', amount: '10000' }),
      });
      assert.equal(conflictTx.status, 409, JSON.stringify(conflictTx.body));

      const tb = await ctx.api(`/api/reports/trial-balance?storeId=${storeId}`);
      assert.equal(tb.body.totals.isBalanced, true);
      assert.equal(ctx.accNet(tb.body, '1010'), 0n);
      assert.equal(ctx.accNet(tb.body, '1015'), 50000n);
    });

    await t.test('[P1-8 & P1-10] Unified grossProfit and operatingProfit across profit-loss, financial-map, and /api/sales with return + expense + damage + shift shortage, plus CSV export', async () => {
      ctx.resetOpenShifts();
      const storeId = (await ctx.api('/api/stores', { method: 'POST', body: JSON.stringify({ name: 'فرع ربح', code: 'P110' }) })).body.id;
      const cat = (await ctx.api('/api/categories', { method: 'POST', body: JSON.stringify({ name: 'أرباح' }) })).body.id;
      const prod = (await ctx.api('/api/products', {
        method: 'POST',
        body: JSON.stringify({
          name: 'بنطلون ربح 10',
          sku: 'PROF-10',
          categoryId: cat,
          hasVariants: false,
          options: [],
          variants: [{ sku: 'PROF-10-V1', attributes: {}, retailPrice: '50000', reorderPoint: '1' }],
        }),
      })).body;
      const variantId = (await ctx.api(`/api/data?storeId=${storeId}`)).body.products.find((p) => p.id === prod.id).variants[0].id;
      const sup = (await ctx.api('/api/suppliers', { method: 'POST', body: JSON.stringify({ name: 'تاجر 10' }) })).body.id;
      assert.equal((await ctx.api('/api/purchases', {
        method: 'POST',
        body: JSON.stringify({
          storeId, supplierId: sup, idempotencyKey: randomUUID(), invoiceNumber: 'INV-P110',
          totalAmount: '60000', paidAmount: '0', paymentMethod: 'CASH',
          items: [{ variantId, quantity: '3', unitCost: '20000' }],
        }),
      })).status, 201);

      const sh = (await ctx.api('/api/shifts/start', { method: 'POST', body: JSON.stringify({ storeId, openingCash: '0' }) })).body.shift;
      // Sell 2 units @ 50,000 (100,000 rev, 40,000 COGS)
      const sale = await ctx.api('/api/checkout', {
        method: 'POST',
        body: JSON.stringify({ storeId, idempotencyKey: randomUUID(), items: [{ variantId, quantity: '2' }], payment: { method: 'CASH', amount: '100000' } }),
      });
      assert.equal(sale.status, 201);

      // Partial customer return of 1 unit (50,000 refund, 20,000 returned cost) -> Net sales = 50,000, COGS = 20,000, Gross profit = 30,000
      assert.equal((await ctx.api(`/api/sales/${sale.body.id}/returns`, {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: randomUUID(),
          storeId,
          paymentMethod: 'CASH',
          items: [{ originalSaleItemId: sale.body.items[0].id, quantity: '1' }],
        }),
      })).status, 201);

      // Daily expense 5,000
      assert.equal((await ctx.api('/api/expenses', {
        method: 'POST',
        body: JSON.stringify({ storeId, idempotencyKey: randomUUID(), categoryCode: 'SUPPLIES', expenseDate: today, amount: '5000', paymentMethod: 'CASH_DRAWER' }),
      })).status, 201);

      // Inventory damage loss 2,000 (adjust 1 unit out -> loss 20,000? wait: unit cost is 20,000, so damage of 1 unit is 20,000!)
      // Use direct adjustment OR damage of 1 unit = 20,000 -> operating = 30,000 - 5,000 - 20,000 - 1,000 = 4,000
      assert.equal((await ctx.api('/api/inventory/damage', {
        method: 'POST',
        body: JSON.stringify({ storeId, idempotencyKey: randomUUID(), variantId, quantity: '1', reason: 'عينة تالفة' }),
      })).status, 201);

      // Shift cash shortage 1,000 (expected drawer = 100,000 - 50,000 - 5,000 = 45,000; actual = 44,000 -> shortage = 1,000)
      assert.equal((await ctx.api('/api/shifts/end', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: sh.id, actualCash: '44000', transferToSafe: '0' }),
      })).status, 200);

      const [plRes, fmRes, salesRes, csvRes, dataRes] = await Promise.all([
        ctx.api(`/api/reports/profit-loss?storeId=${storeId}&from=${today}&to=${today}`),
        ctx.api(`/api/reports/financial-map?storeId=${storeId}&from=${today}&to=${today}`),
        ctx.api(`/api/sales?storeId=${storeId}&from=${today}&to=${today}`),
        ctx.api(`/api/reports/export.csv?type=sales&storeId=${storeId}&from=${today}&to=${today}`),
        ctx.api(`/api/data?storeId=${storeId}`),
      ]);

      assert.equal(plRes.status, 200);
      assert.equal(fmRes.status, 200);
      assert.equal(salesRes.status, 200);
      assert.equal(csvRes.status, 200);
      assert.equal(dataRes.status, 200);

      assert.equal(plRes.body.profitLoss.grossProfit.amount, '30000');
      assert.equal(fmRes.body.summary.totalGrossProfit, '30000', `financial-map inflated grossProfit: ${fmRes.body.summary.totalGrossProfit}`);
      assert.equal(salesRes.body.payload.summary.grossProfit.amount, '30000');

      assert.equal(plRes.body.profitLoss.operatingProfit.amount, '4000');
      assert.equal(fmRes.body.summary.operatingProfit, '4000');
      assert.equal(salesRes.body.payload.summary.operatingProfit.amount, '4000', `sales summary operatingProfit mismatch: ${salesRes.body.payload.summary.operatingProfit.amount}`);
      assert.match(csvRes.text, /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
    });

    await t.test('[P1-11, P1-12, P2-13, P2-14, P2-16, CodeQL-ب&ج] Clear Arabic errors, cashier handover rejection, AUDITOR/cross-store 403, damage 409, shift EGP audit logs, & CodeQL cleanups', async () => {
      ctx.resetOpenShifts();
      const s1 = (await ctx.api('/api/stores', { method: 'POST', body: JSON.stringify({ name: 'فرع 13 أ', code: 'RB1' }) })).body.id;
      const s2 = (await ctx.api('/api/stores', { method: 'POST', body: JSON.stringify({ name: 'فرع 13 ب', code: 'RB2' }) })).body.id;

      // Create CASHIER (s1), STORE_MANAGER (s1), AUDITOR (tenant-wide or s1)
      assert.equal((await ctx.api('/api/users', {
        method: 'POST',
        body: JSON.stringify({ username: 'cashier_r2', fullName: 'كاشير ر2', password: 'CashierR2Pass2026!', role: 'CASHIER', storeId: s1 }),
      })).status, 201);
      assert.equal((await ctx.api('/api/users', {
        method: 'POST',
        body: JSON.stringify({ username: 'mgr_r2', fullName: 'مدير ر2', password: 'ManagerR2Pass2026!', role: 'STORE_MANAGER', storeId: s1 }),
      })).status, 201);
      assert.equal((await ctx.api('/api/users', {
        method: 'POST',
        body: JSON.stringify({ username: 'auditor_r2', fullName: 'مراجع ر2', password: 'AuditorR2Pass2026!', role: 'AUDITOR', storeId: s1 }),
      })).status, 201);

      // [CodeQL-ب] Duplicate username error -> Arabic without ReDoS
      const dupUser = await ctx.api('/api/users', {
        method: 'POST',
        body: JSON.stringify({ username: 'cashier_r2', fullName: 'مكرر', password: 'CashierR2Pass2026!', role: 'CASHIER', storeId: s1 }),
      });
      assert.equal(dupUser.status, 409);
      assert.match(dupUser.body.error, /اسم المستخدم (مسجل|مستخدم) بالفعل/);

      const cashierLogin = await ctx.api('/api/login', { cookie: '', method: 'POST', body: JSON.stringify({ username: 'cashier_r2', password: 'CashierR2Pass2026!' }) });
      const mgrLogin = await ctx.api('/api/login', { cookie: '', method: 'POST', body: JSON.stringify({ username: 'mgr_r2', password: 'ManagerR2Pass2026!' }) });
      const auditorLogin = await ctx.api('/api/login', { cookie: '', method: 'POST', body: JSON.stringify({ username: 'auditor_r2', password: 'AuditorR2Pass2026!' }) });

      // [P2-13] AUDITOR on GET /api/shifts/current -> 403
      const audShiftRes = await ctx.api(`/api/shifts/current?storeId=${s1}`, { cookie: auditorLogin.cookie });
      assert.equal(audShiftRes.status, 403, JSON.stringify(audShiftRes.body));

      // [P2-13] STORE_MANAGER of s1 requesting GET /api/sales?storeId=s2 -> 403
      const mgrCrossSales = await ctx.api(`/api/sales?storeId=${s2}`, { cookie: mgrLogin.cookie });
      assert.equal(mgrCrossSales.status, 403, JSON.stringify(mgrCrossSales.body));

      // [P1-12 & P2-16] Cashier starts shift with 88250, sends handoverCash: '10000' -> 403! Then closes cleanly -> 88000 -> audit shows EGP decimal
      const cShift = await ctx.api('/api/shifts/start', { cookie: cashierLogin.cookie, method: 'POST', body: JSON.stringify({ storeId: s1, openingCash: '88250' }) });
      assert.equal(cShift.status, 201);
      const blockedHandover = await ctx.api('/api/shifts/end', {
        cookie: cashierLogin.cookie,
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: cShift.body.shift.id, actualCash: '88000', handoverCash: '10000' }),
      });
      assert.equal(blockedHandover.status, 403, JSON.stringify(blockedHandover.body));
      assert.match(blockedHandover.body.error, /[\u0600-\u06FF]/);

      assert.equal((await ctx.api('/api/shifts/end', {
        cookie: cashierLogin.cookie,
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: randomUUID(), shiftId: cShift.body.shift.id, actualCash: '88000', handoverCash: '0' }),
      })).status, 200);

      const logsRes = await ctx.api('/api/audit-logs?limit=20');
      assert.equal(logsRes.status, 200);
      const shiftStartLog = logsRes.body.entries.find((e) => e.entityId === cShift.body.shift.id && e.summary.includes('882.50'));
      const shiftEndLog = logsRes.body.entries.find((e) => e.entityId === cShift.body.shift.id && e.action === 'SHIFT_CLOSED');
      assert.ok(shiftStartLog, 'Expected SHIFT_STARTED/ATTENDANCE summary formatted in EGP (882.50), not raw piasters 88250');
      assert.ok(shiftEndLog && shiftEndLog.summary.includes('880.00') && shiftEndLog.summary.includes('-2.50'), `Expected SHIFT_CLOSED in EGP, got: ${shiftEndLog?.summary}`);

      // [P1-11] Errors returned to client must be Arabic
      const restoreNoConfirm = await ctx.api('/api/backups/restore', { method: 'POST', body: JSON.stringify({}) });
      assert.equal(restoreNoConfirm.status, 400);
      assert.match(restoreNoConfirm.body.error, /[\u0600-\u06FF]/);
      const plCross = await ctx.api(`/api/reports/profit-loss?storeId=${s2}&from=${today}&to=${today}`, { cookie: mgrLogin.cookie });
      assert.equal(plCross.status, 403);
      assert.match(plCross.body.error, /[\u0600-\u06FF]/);

      // [P2-14] Damage replay with different qty on same idempotencyKey -> 409 (even at WAC = 0)
      const rawEnableNeg = new Database(ctx.dbPath);
      rawEnableNeg.prepare('UPDATE tenants SET allow_negative_stock = 1').run();
      rawEnableNeg.close();
      const catDmg = (await ctx.api('/api/categories', { method: 'POST', body: JSON.stringify({ name: 'توالف' }) })).body.id;
      const dmgProd = (await ctx.api('/api/products', {
        method: 'POST',
        body: JSON.stringify({
          name: 'صنف تالف', sku: 'DMG-R2', categoryId: catDmg, hasVariants: false, options: [],
          variants: [{ sku: 'DMG-R2-V1', attributes: {}, retailPrice: '10000', reorderPoint: '0' }],
        }),
      })).body;
      const dmgVarId = (await ctx.api(`/api/data?storeId=${s1}`)).body.products.find((p) => p.id === dmgProd.id).variants[0].id;
      const dmgKey = randomUUID();
      assert.equal((await ctx.api('/api/inventory/damage', {
        method: 'POST',
        body: JSON.stringify({ storeId: s1, idempotencyKey: dmgKey, variantId: dmgVarId, quantity: '2' }),
      })).status, 201);
      const dmgReplaySame = await ctx.api('/api/inventory/damage', {
        method: 'POST',
        body: JSON.stringify({ storeId: s1, idempotencyKey: dmgKey, variantId: dmgVarId, quantity: '2' }),
      });
      assert.equal(dmgReplaySame.status, 200);
      const dmgConflict = await ctx.api('/api/inventory/damage', {
        method: 'POST',
        body: JSON.stringify({ storeId: s1, idempotencyKey: dmgKey, variantId: dmgVarId, quantity: '5' }),
      });
      assert.equal(dmgConflict.status, 409, JSON.stringify(dmgConflict.body));

      // [CodeQL-ب] Static check that database errors are identified by both table and column names.
      const serverSrc = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
      assert.doesNotMatch(serverSrc, /\/supplier_purchases\.\*invoice_number\//);
      assert.doesNotMatch(serverSrc, /\/users\.\*username\//);
    });
  } finally {
    await ctx.cleanup();
  }
});
