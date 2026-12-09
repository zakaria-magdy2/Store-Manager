// 3-year retail simulation (~82k movements: 61,320 sales, 20,805 purchases, returns, expenses, shifts).
// Usage: node scripts/simulate-3yr-scale.mjs [output.json]   (requires packages/core built; uses an isolated temp DB, never apps/web/data).
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { statSync, rmSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(join(repoRoot, 'packages', 'infrastructure', 'package.json'));
const Database = require('better-sqlite3');

const { Money, calculateWeightedAverageCost } = await import(pathToFileURL(join(repoRoot, 'packages', 'core', 'dist', 'index.js')).href);
let serverMod = null;

function signToken(privateKey, payload) {
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = `ROS1.${b64}`;
  const sig = sign(null, Buffer.from(signingInput, 'utf8'), privateKey).toString('base64url');
  return `${signingInput}.${sig}`;
}

async function freePort() {
  const s = createServer();
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

const dataDir = mkdtempSync(join(tmpdir(), 'r2-3yr-sim-'));
const dbPath = join(dataDir, 'retailos.sqlite');
const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const machineId = 'ROS-ABCD-2345-WXYZ';
const watermarkSecret = randomBytes(32).toString('hex');
const dailyBackupSecret = randomBytes(32).toString('base64url');
// Keep the license clock safely ahead of synthetic 2026 timestamps so the
// simulator does not interpret its own generated history as clock rollback.
let simulationNow = new Date();

let cookie = '';
let baseUrl = '';

async function http(path, opts = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...opts,
    headers: {
      Origin: baseUrl,
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(opts.headers ?? {}),
    },
  });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const txt = await res.text();
  let json = null;
  try { json = txt ? JSON.parse(txt) : null; } catch { json = txt; }
  return { status: res.status, headers: res.headers, body: json, bytes: Buffer.byteLength(txt) };
}

const out = {};
let handle = null;
let apiSampleSalesCount = 0;
let apiSampleSalesDurationMs = 0;

try {
  const port1 = await freePort();
  baseUrl = `http://127.0.0.1:${port1}`;
  process.env.NODE_ENV = 'test';
  process.env.PORT = String(port1);
  process.env.RETAILOS_DATA_DIR = dataDir;
  process.env.RETAILOS_DB_PATH = dbPath;
  process.env.RETAILOS_COMPANY_NAME = 'Ø´Ø±ÙƒØ© Ù…Ø­Ø§ÙƒØ§Ø© 3 Ø³Ù†ÙˆØ§Øª Ø§Ù„Ø¬ÙˆÙ„Ø© 2';
  process.env.RETAILOS_COMPANY_CODE = 'R2SIM3Y';
  process.env.RETAILOS_CURRENCY = 'EGP';
  process.env.RETAILOS_STORE_NAME = 'Ø§Ù„ÙØ±Ø¹ Ø§Ù„Ø±Ø¦ÙŠØ³ÙŠ';

  // server.mjs opens its configured database at module evaluation time. Import
  // only after the isolated paths above are set, and assert the resolved path.
  serverMod = await import(pathToFileURL(join(repoRoot, 'apps', 'web', 'server.mjs')).href);
  handle = await serverMod.createServerApp({
    licensePublicKey: publicKey,
    licenseIdentityProvider: () => ({ machineId, isHardwareBacked: true }),
    watermarkSecret,
    dailyBackupSecret,
    nowProvider: () => simulationNow.getTime(),
    onRequestFailure: (failure) => console.error(`Simulation API failure: ${JSON.stringify(failure)}`),
    onDailyBackupSecretUpdate: () => ({ ok: true }),
  });
  if (handle.databasePath !== dbPath) {
    throw new Error(`Refusing to run simulation against unexpected database path: ${handle.databasePath}`);
  }
  if (!handle.server.listening) await once(handle.server, 'listening');

  const now = simulationNow.getTime();
  const tok = signToken(privateKey, {
    licenseId: randomUUID(), customerName: 'R2 3Yr Sim', machineId,
    issuedAt: new Date(now - 86400_000).toISOString(),
    expiresAt: new Date(now + 365 * 86400_000).toISOString(),
    planName: 'Enterprise',
  });
  const activation = await http('/api/license/activate', { method: 'POST', body: JSON.stringify({ token: tok }) });
  if (activation.status !== 200) throw new Error(`activate failed: ${JSON.stringify(activation.body)}`);
  await http('/api/setup', { method: 'POST', body: JSON.stringify({ ownerUsername: 'sim_owner', ownerName: 'Ù…Ø§Ù„Ùƒ Ø§Ù„Ù…Ø­Ø§ÙƒØ§Ø©', password: 'SimOwnerPassword2026!' }) });
  await http('/api/login', { method: 'POST', body: JSON.stringify({ username: 'sim_owner', password: 'SimOwnerPassword2026!' }) });

  // Activation must occur against the real current clock. Advance the isolated
  // test clock only after setup/login, before generating synthetic future rows.
  simulationNow = new Date('2026-12-31T23:59:59.000Z');

  const bootData = await http('/api/data');
  const storeId = bootData.body.selectedStoreId;
  const tenantId = bootData.body.tenantId;
  const ownerId = bootData.body.user.id;

  await http('/api/accounting/opening-balances', {
    method: 'POST',
    body: JSON.stringify({ storeId, idempotencyKey: randomUUID(), entryDate: '2024-01-01', cashDrawer: '5000000', cashSafe: '10000000', bank: '6000000000' }),
  });

  const supplierIds = [];
  for (let i = 0; i < 10; i += 1) {
    supplierIds.push((await http('/api/suppliers', { method: 'POST', body: JSON.stringify({ name: `ØªØ§Ø¬Ø± ${i + 1}`, phone: `010000000${i}` }) })).body.id);
  }
  const catId = (await http('/api/categories', { method: 'POST', body: JSON.stringify({ name: 'Ø£Ø­Ø°ÙŠØ©' }) })).body.id;

  const newProducts = [];
  let initPurchaseTotal = 0n;
  for (let p = 0; p < 10; p += 1) {
    const variants = [];
    for (const sz of ['41', '42', '43', '44', '45']) {
      variants.push({ sku: `SIM-${p + 1}-BLK-${sz}`, attributes: { option_1: 'Ø£Ø³ÙˆØ¯', option_2: sz }, quantity: '5000', unitCost: '20000', retailPrice: '35000', reorderPoint: '5' });
      initPurchaseTotal += 5000n * 20000n;
    }
    newProducts.push({
      name: `Ù…ÙˆØ¯ÙŠÙ„ Ù…Ø­Ø§ÙƒØ§Ø© ${p + 1}`, sku: `SIM-${p + 1}`, categoryId: catId,
      options: [{ key: 'option_1', name: 'Ø§Ù„Ù„ÙˆÙ†', values: ['Ø£Ø³ÙˆØ¯'] }, { key: 'option_2', name: 'Ø§Ù„Ù…Ù‚Ø§Ø³', values: ['41', '42', '43', '44', '45'] }],
      variants,
    });
  }
  const initPur = await http('/api/purchases', {
    method: 'POST',
    body: JSON.stringify({
      idempotencyKey: randomUUID(), supplierId: supplierIds[0], storeId, invoiceNumber: 'INV-INIT-R2',
      paymentMethod: 'BANK_TRANSFER', paidAmount: initPurchaseTotal.toString(), totalAmount: initPurchaseTotal.toString(),
      items: [], newProducts,
    }),
  });
  if (initPur.status !== 201) throw new Error('initPur failed');

  const apiSampleData = await http(`/api/data?storeId=${storeId}`);
  if (apiSampleData.status !== 200) throw new Error('Could not load variants for the HTTP-write sample');
  const apiSampleVariant = apiSampleData.body.products
    .flatMap((product) => product.variants.map((variant) => ({ product, variant })))
    .find(({ variant }) => variant.sku === 'SIM-1-BLK-41')?.variant;
  if (!apiSampleVariant) throw new Error('HTTP-write sample variant SIM-1-BLK-41 is missing');
  const apiSampleShift = await http('/api/shifts/start', {
    method: 'POST', body: JSON.stringify({ storeId, openingCash: '5000000' }),
  });
  if (apiSampleShift.status !== 201) throw new Error(`HTTP-write sample shift failed: ${JSON.stringify(apiSampleShift.body)}`);
  const apiSampleStartMs = Date.now();
  for (let saleIndex = 0; saleIndex < 1000; saleIndex += 1) {
    const sale = await http('/api/checkout', {
      method: 'POST',
      body: JSON.stringify({
        storeId,
        idempotencyKey: randomUUID(),
        items: [{ variantId: apiSampleVariant.id, quantity: '1' }],
        payment: { method: 'CASH', amount: '35000' },
      }),
    });
    if (sale.status !== 201) throw new Error(`HTTP-write sample sale ${saleIndex + 1} failed: ${JSON.stringify(sale.body)}`);
    apiSampleSalesCount += 1;
  }
  apiSampleSalesDurationMs = Date.now() - apiSampleStartMs;
  const apiSampleShiftClose = await http('/api/shifts/end', {
    method: 'POST',
    body: JSON.stringify({
      idempotencyKey: randomUUID(), shiftId: apiSampleShift.body.shift.id,
      actualCash: '40000000', transferToSafe: '0',
    }),
  });
  if (apiSampleShiftClose.status !== 200) throw new Error(`HTTP-write sample shift close failed: ${JSON.stringify(apiSampleShiftClose.body)}`);

  await handle.shutdown();
  handle = null;

  const rawDb = new Database(dbPath);
  rawDb.pragma('journal_mode = WAL');
  rawDb.pragma('synchronous = NORMAL');

  let dailyCatRow = rawDb.prepare("SELECT id FROM expense_categories WHERE tenant_id = ? AND expense_type = 'DIRECT_DAILY' LIMIT 1").get(tenantId);
  if (!dailyCatRow) {
    const newCatId = `${tenantId}:expense-category:UTILITIES`;
    rawDb.prepare("INSERT OR IGNORE INTO expense_categories (id, tenant_id, code, name, expense_type, account_code, is_active) VALUES (?, ?, 'UTILITIES', 'Ù…Ø±Ø§ÙÙ‚ ÙˆÙÙˆØ§ØªÙŠØ±', 'DIRECT_DAILY', '6090', 1)").run(newCatId, tenantId);
    dailyCatRow = rawDb.prepare("SELECT id FROM expense_categories WHERE tenant_id = ? AND expense_type = 'DIRECT_DAILY' LIMIT 1").get(tenantId);
  }
  const dailyCatId = dailyCatRow.id;
  const variantsRows = rawDb.prepare('SELECT id, product_id, sku, attributes_json, retail_price FROM product_variants WHERE tenant_id = ?').all(tenantId);
  const prodNames = new Map(rawDb.prepare('SELECT id, name FROM products WHERE tenant_id = ?').all(tenantId).map((r) => [r.id, r.name]));
  const accIdByCode = new Map(rawDb.prepare('SELECT id, account_code FROM accounts WHERE tenant_id = ?').all(tenantId).map((a) => [a.account_code, a.id]));

  const sumAcc = (code) => {
    const r = rawDb.prepare(`
      SELECT COALESCE(SUM(CASE WHEN jl.entry_type='DEBIT' THEN jl.amount ELSE -jl.amount END), 0) AS net
      FROM journal_lines jl INNER JOIN accounts a ON a.id = jl.account_id INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
      WHERE je.tenant_id = ? AND je.store_id = ? AND a.account_code = ?
    `).get(tenantId, storeId, code);
    return BigInt(r.net);
  };

  let exp1010 = sumAcc('1010');
  let exp1015 = sumAcc('1015');
  let exp1020 = sumAcc('1020');
  let exp1300 = sumAcc('1300');
  let exp2010 = -sumAcc('2010');
  let exp4010 = -sumAcc('4010');
  let exp5010 = sumAcc('5010');
  let exp6090 = sumAcc('6090');
  let exp6095 = sumAcc('6095');

  let expGrossSales = 0n;
  let expDiscounts = 0n;
  let expReturnsAmt = 0n;
  let expReturnedCost = 0n;
  let expExpensesTotal = 0n;
  let expShiftVarLoss = 0n;

  const invMap = new Map();
  for (const r of rawDb.prepare('SELECT id, variant_id, quantity_on_hand, wac_cost FROM inventory_items WHERE tenant_id = ? AND store_id = ?').all(tenantId, storeId)) {
    invMap.set(r.variant_id, { id: r.id, qty: BigInt(r.quantity_on_hand), wac: BigInt(r.wac_cost) });
  }

  const insertPeriod = rawDb.prepare("INSERT OR IGNORE INTO accounting_periods (id, tenant_id, name, start_date, end_date, status) VALUES (?, ?, ?, ?, ?, 'OPEN')");
  const periodIdByYm = new Map();
  for (let y = 2024; y <= 2026; y += 1) {
    for (let m = 1; m <= 12; m += 1) {
      const ym = `${y}-${String(m).padStart(2, '0')}`;
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const pid = `${tenantId}:period:${ym}`;
      insertPeriod.run(pid, tenantId, ym, `${ym}-01`, `${ym}-${String(lastDay).padStart(2, '0')}`);
      periodIdByYm.set(ym, pid);
    }
  }

  const stmtJe = rawDb.prepare("INSERT INTO journal_entries (id, tenant_id, store_id, period_id, entry_number, entry_date, source_type, source_id, idempotency_key, status, created_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?)");
  const stmtJl = rawDb.prepare("INSERT INTO journal_lines (id, journal_entry_id, account_id, entry_type, amount, currency, memo, created_at) VALUES (?, ?, ?, ?, ?, 'EGP', ?, ?)");
  const stmtPur = rawDb.prepare("INSERT INTO supplier_purchases (id, tenant_id, store_id, supplier_id, invoice_number, idempotency_key, entry_kind, purchased_at, total_amount, initial_paid_amount, currency, created_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, 'PURCHASE', ?, ?, ?, 'EGP', ?, ?)");
  const stmtPurItem = rawDb.prepare("INSERT INTO supplier_purchase_items (id, tenant_id, store_id, purchase_id, variant_id, product_id, product_name, sku, quantity, unit_cost, retail_price, currency, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'EGP', ?)");
  const stmtPay = rawDb.prepare("INSERT INTO supplier_payments (id, tenant_id, supplier_id, purchase_id, amount, currency, payment_method, paid_at, idempotency_key, created_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, 'EGP', ?, ?, ?, ?, ?)");
  const stmtSale = rawDb.prepare("INSERT INTO sales (id, tenant_id, store_id, sale_number, idempotency_key, currency, subtotal, discount_total, total, paid_total, change_given, cashier_user_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'EGP', ?, ?, ?, ?, ?, ?, 'COMPLETED', ?)");
  // FIXED item_type = 'SALE' matching production SaleItem schema!
  const stmtSaleItem = rawDb.prepare("INSERT INTO sale_items (id, sale_id, tenant_id, store_id, variant_id, product_id, product_name, sku, variant_attributes_json, line_number, item_type, quantity, unit_price, line_discount, cart_discount_share, net_revenue, unit_cost_snapshot, cost_of_goods_sold, currency, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'SALE', ?, ?, ?, 0, ?, ?, ?, 'EGP', ?)");
  const stmtSalePay = rawDb.prepare("INSERT INTO sale_payments (id, sale_id, tenant_id, tender_index, method, amount, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const stmtRet = rawDb.prepare("INSERT INTO customer_returns (id, tenant_id, store_id, original_sale_id, return_number, idempotency_key, refund_amount, currency, payment_method, journal_entry_id, is_exchange, created_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'EGP', ?, ?, 0, ?, ?)");
  const stmtRetItem = rawDb.prepare("INSERT INTO customer_return_items (id, return_id, tenant_id, original_sale_item_id, variant_id, quantity, refund_amount, cost_amount) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const stmtExp = rawDb.prepare("INSERT INTO operating_expense_records (id, tenant_id, store_id, category_id, expense_type, expense_date, amount, currency, payment_method, source_account_code, notes, journal_entry_id, created_at, created_by_user_id, idempotency_key) VALUES (?, ?, ?, ?, 'DIRECT_DAILY', ?, ?, 'EGP', ?, ?, 'Ù…ØµØ±ÙˆÙ ÙŠÙˆÙ…ÙŠ', ?, ?, ?, ?)");
  const stmtShift = rawDb.prepare("INSERT INTO cashier_shifts (id, shift_number, tenant_id, store_id, user_id, started_at, ended_at, opening_cash, expected_cash, actual_cash, variance, handover_cash, status, reconciliation_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CLOSED', 'VERIFIED', ?, ?)");
  const stmtInvUpd = rawDb.prepare("UPDATE inventory_items SET quantity_on_hand = ?, wac_cost = ?, updated_at = ? WHERE id = ?");

  let jeSeq = 100, purSeq = 100, saleSeq = 100, retSeq = 100;
  const latestShiftNumber = rawDb.prepare('SELECT shift_number FROM cashier_shifts WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1').get(tenantId)?.shift_number ?? '';
  const latestShiftSequence = Number(String(latestShiftNumber).replace(/^SH-/, ''));
  let shiftSeq = Number.isSafeInteger(latestShiftSequence) ? Math.max(100, latestShiftSequence) : 100;
  const startDateMs = Date.UTC(2024, 0, 1);
  const postJl = (jeId, code, side, amt, ts) => stmtJl.run(randomUUID(), jeId, accIdByCode.get(code), side, amt.toString(), code, ts);

  let totalPurchases = 0, totalSales = apiSampleSalesCount, totalReturns = 0, totalExpenses = 0, totalShifts = 1, totalInstallments = 0;

  const tGen0 = Date.now();
  for (let mOffset = 0; mOffset < 36; mOffset += 1) {
    const daysInM = mOffset < 35 ? 30 : 45;
    const runMonthTx = rawDb.transaction(() => {
      for (let d = 0; d < daysInM; d += 1) {
        const dayIndex = (mOffset * 30) + d;
        const dayDate = new Date(startDateMs + dayIndex * 86400_000);
        const y = dayDate.getUTCFullYear();
        const mo = String(dayDate.getUTCMonth() + 1).padStart(2, '0');
        const da = String(dayDate.getUTCDate()).padStart(2, '0');
        const dateStr = `${y}-${mo}-${da}`;
        const ym = `${y}-${mo}`;
        const periodId = periodIdByYm.get(ym) ?? periodIdByYm.get('2026-12');
        const shiftStartIso = `${dateStr}T08:00:00.000Z`;
        const shiftEndIso = `${dateStr}T22:00:00.000Z`;
        const shiftOpenCash = exp1010;
        let shiftDrawerDelta = 0n;

        // 19 purchases/day => 20,805 purchases
        for (let pIdx = 0; pIdx < 19; pIdx += 1) {
          const v = variantsRows[(dayIndex + pIdx) % variantsRows.length];
          const qty = 2n;
          const unitCost = BigInt(19000 + ((pIdx % 5) * 1000));
          const totalAmt = qty * unitCost;
          const initialPaid = pIdx % 3 === 0 ? totalAmt : (pIdx % 3 === 1 ? unitCost : 0n);
          const payCode = pIdx % 2 === 0 ? '1020' : '1010';
          const ts = `${dateStr}T09:${String(pIdx).padStart(2, '0')}:00.000Z`;
          const purId = randomUUID();
          const supId = supplierIds[(dayIndex + pIdx) % supplierIds.length];

          stmtPur.run(purId, tenantId, storeId, supId, `PINV-${++purSeq}`, randomUUID(), ts, totalAmt.toString(), initialPaid.toString(), ownerId, ts);
          stmtPurItem.run(randomUUID(), tenantId, storeId, purId, v.id, v.product_id, prodNames.get(v.product_id), v.sku, qty.toString(), unitCost.toString(), v.retail_price.toString(), ts);

          // Real production HALF_EVEN WAC calculation via @retailos/core!
          const st = invMap.get(v.id);
          const nextWacMoney = calculateWeightedAverageCost({
            currentQuantity: st.qty,
            currentWac: Money.fromMinor(st.wac, 'EGP'),
            incomingQuantity: qty,
            incomingUnitCost: Money.fromMinor(unitCost, 'EGP'),
          });
          st.qty += qty;
          st.wac = nextWacMoney.amount;

          const jeId = randomUUID();
          stmtJe.run(jeId, tenantId, storeId, periodId, `JE-${++jeSeq}`, dateStr, 'PURCHASE', purId, `pur:${purId}`, ownerId, ts);
          postJl(jeId, '1300', 'DEBIT', totalAmt, ts);
          if (initialPaid > 0n) {
            postJl(jeId, payCode, 'CREDIT', initialPaid, ts);
            if (payCode === '1010') { exp1010 -= initialPaid; shiftDrawerDelta -= initialPaid; } else { exp1020 -= initialPaid; }
          }
          const rem = totalAmt - initialPaid;
          if (rem > 0n) {
            postJl(jeId, '2010', 'CREDIT', rem, ts);
            exp2010 += rem;
            if (pIdx % 6 === 1) {
              const installAmt = rem / 2n;
              if (installAmt > 0n) {
                const payId = randomUUID();
                stmtPay.run(payId, tenantId, supId, purId, installAmt.toString(), 'BANK_TRANSFER', ts, randomUUID(), ownerId, ts);
                const pJeId = randomUUID();
                stmtJe.run(pJeId, tenantId, storeId, periodId, `JE-${++jeSeq}`, dateStr, 'PURCHASE_PAYMENT', payId, `ppay:${payId}`, ownerId, ts);
                postJl(pJeId, '2010', 'DEBIT', installAmt, ts);
                postJl(pJeId, '1020', 'CREDIT', installAmt, ts);
                exp2010 -= installAmt;
                exp1020 -= installAmt;
                totalInstallments += 1;
              }
            }
          }
          exp1300 += totalAmt;
          totalPurchases += 1;
        }

        // 56 sales/day => 61,320 sales
        for (let sIdx = 0; sIdx < 56; sIdx += 1) {
          const v = variantsRows[(dayIndex * 7 + sIdx) % variantsRows.length];
          const st = invMap.get(v.id);
          const qty = 1n;
          const unitPrice = BigInt(v.retail_price);
          const disc = sIdx % 5 === 0 ? 2000n : 0n;
          const netRev = (unitPrice * qty) - disc;
          const cogs = st.wac * qty;
          st.qty -= qty;

          const ts = `${dateStr}T14:${String(Math.floor(sIdx / 60)).padStart(2, '0')}:${String(sIdx % 60).padStart(2, '0')}.000Z`;
          const saleId = randomUUID();
          const saleItemId = randomUUID();

          let cashNet = 0n, elecNet = 0n, changeGiven = 0n;
          let tender1Amt = netRev, tender1Method = 'CASH', tender2Amt = 0n, tender2Method = null;
          if (sIdx % 4 === 1) { tender1Method = 'CARD'; elecNet = netRev; }
          else if (sIdx % 4 === 2) { tender1Method = 'MOBILE'; elecNet = netRev; }
          else if (sIdx % 4 === 3) { tender1Method = 'CASH'; tender1Amt = 15000n; tender2Method = 'CARD'; tender2Amt = netRev - 15000n; cashNet = tender1Amt; elecNet = tender2Amt; }
          else { tender1Amt = netRev + 500n; changeGiven = 500n; cashNet = netRev; }

          stmtSale.run(saleId, tenantId, storeId, `SL-${++saleSeq}`, randomUUID(), (unitPrice * qty).toString(), disc.toString(), netRev.toString(), (tender1Amt + tender2Amt).toString(), changeGiven.toString(), ownerId, ts);
          stmtSaleItem.run(saleItemId, saleId, tenantId, storeId, v.id, v.product_id, prodNames.get(v.product_id), v.sku, v.attributes_json, qty.toString(), unitPrice.toString(), disc.toString(), netRev.toString(), st.wac.toString(), cogs.toString(), ts);
          stmtSalePay.run(randomUUID(), saleId, tenantId, 0, tender1Method, tender1Amt.toString(), ts);
          if (tender2Method) stmtSalePay.run(randomUUID(), saleId, tenantId, 1, tender2Method, tender2Amt.toString(), ts);

          const jeId = randomUUID();
          stmtJe.run(jeId, tenantId, storeId, periodId, `JE-${++jeSeq}`, dateStr, 'SALE', saleId, `sale:${saleId}`, ownerId, ts);
          if (cashNet > 0n) { postJl(jeId, '1010', 'DEBIT', cashNet, ts); exp1010 += cashNet; shiftDrawerDelta += cashNet; }
          if (elecNet > 0n) { postJl(jeId, '1020', 'DEBIT', elecNet, ts); exp1020 += elecNet; }
          postJl(jeId, '4010', 'CREDIT', netRev, ts);
          postJl(jeId, '5010', 'DEBIT', cogs, ts);
          postJl(jeId, '1300', 'CREDIT', cogs, ts);

          expGrossSales += unitPrice * qty;
          expDiscounts += disc;
          exp4010 += netRev;
          exp5010 += cogs;
          exp1300 -= cogs;
          totalSales += 1;

          if (sIdx === 19 || sIdx === 39) {
            const retId = randomUUID();
            const retJeId = randomUUID();
            const retMethod = sIdx === 19 ? 'CASH' : 'CARD';
            stmtJe.run(retJeId, tenantId, storeId, periodId, `JE-${++jeSeq}`, dateStr, 'RETURN', retId, `ret:${retId}`, ownerId, ts);
            postJl(retJeId, '4010', 'DEBIT', netRev, ts);
            postJl(retJeId, retMethod === 'CASH' ? '1010' : '1020', 'CREDIT', netRev, ts);
            postJl(retJeId, '1300', 'DEBIT', cogs, ts);
            postJl(retJeId, '5010', 'CREDIT', cogs, ts);
            stmtRet.run(retId, tenantId, storeId, saleId, `RET-${++retSeq}`, randomUUID(), netRev.toString(), retMethod, retJeId, ownerId, ts);
            stmtRetItem.run(randomUUID(), retId, tenantId, saleItemId, v.id, '1', netRev.toString(), cogs.toString());

            // Production return restores using HALF_EVEN WAC
            const nextRetWac = calculateWeightedAverageCost({
              currentQuantity: st.qty,
              currentWac: Money.fromMinor(st.wac, 'EGP'),
              incomingQuantity: 1n,
              incomingUnitCost: Money.fromMinor(cogs, 'EGP'),
            });
            st.qty += 1n;
            st.wac = nextRetWac.amount;

            if (retMethod === 'CASH') { exp1010 -= netRev; shiftDrawerDelta -= netRev; } else { exp1020 -= netRev; }
            exp4010 -= netRev;
            exp5010 -= cogs;
            exp1300 += cogs;
            expReturnsAmt += netRev;
            expReturnedCost += cogs;
            totalReturns += 1;
          }
        }

        // 2 daily operating expenses/day => 2,190 expenses
        for (let eIdx = 0; eIdx < 2; eIdx += 1) {
          const expId = randomUUID();
          const expJeId = randomUUID();
          const amt = 5000n;
          const method = eIdx === 0 ? 'CASH_DRAWER' : 'CASH_SAFE';
          const code = eIdx === 0 ? '1010' : '1015';
          const ts = `${dateStr}T18:0${eIdx}:00.000Z`;
          stmtJe.run(expJeId, tenantId, storeId, periodId, `JE-${++jeSeq}`, dateStr, 'EXPENSE', expId, `exp:${expId}`, ownerId, ts);
          postJl(expJeId, '6090', 'DEBIT', amt, ts);
          postJl(expJeId, code, 'CREDIT', amt, ts);
          stmtExp.run(expId, tenantId, storeId, dailyCatId, dateStr, amt.toString(), method, code, expJeId, ts, ownerId, randomUUID());
          if (code === '1010') { exp1010 -= amt; shiftDrawerDelta -= amt; } else { exp1015 -= amt; }
          exp6090 += amt;
          expExpensesTotal += amt;
          totalExpenses += 1;
        }

        // Shift closing on 6095 + safe transfer
        const expectedShiftCash = shiftOpenCash + shiftDrawerDelta;
        let actualShiftCash = expectedShiftCash;
        let variance = 0n;
        const shId = randomUUID();
        if (dayIndex % 10 === 3) {
          variance = -100n;
          actualShiftCash = expectedShiftCash - 100n;
          const scJe = randomUUID();
          stmtJe.run(scJe, tenantId, storeId, periodId, `JE-${++jeSeq}`, dateStr, 'SESSION_CLOSING', shId, `shift-close:${shId}`, ownerId, shiftEndIso);
          postJl(scJe, '6095', 'DEBIT', 100n, shiftEndIso);
          postJl(scJe, '1010', 'CREDIT', 100n, shiftEndIso);
          exp6095 += 100n;
          exp1010 -= 100n;
          expShiftVarLoss += 100n;
        } else if (dayIndex % 10 === 7) {
          variance = 50n;
          actualShiftCash = expectedShiftCash + 50n;
          const scJe = randomUUID();
          stmtJe.run(scJe, tenantId, storeId, periodId, `JE-${++jeSeq}`, dateStr, 'SESSION_CLOSING', shId, `shift-close:${shId}`, ownerId, shiftEndIso);
          postJl(scJe, '1010', 'DEBIT', 50n, shiftEndIso);
          postJl(scJe, '6095', 'CREDIT', 50n, shiftEndIso);
          exp1010 += 50n;
          exp6095 -= 50n;
          expShiftVarLoss -= 50n;
        }
        const safeTransfer = actualShiftCash > 200000n ? actualShiftCash - 100000n : 0n;
        if (safeTransfer > 0n) {
          const trJe = randomUUID();
          stmtJe.run(trJe, tenantId, storeId, periodId, `JE-${++jeSeq}`, dateStr, 'TRANSFER', shId, `shift-safe-transfer:${shId}`, ownerId, shiftEndIso);
          postJl(trJe, '1015', 'DEBIT', safeTransfer, shiftEndIso);
          postJl(trJe, '1010', 'CREDIT', safeTransfer, shiftEndIso);
          exp1015 += safeTransfer;
          exp1010 -= safeTransfer;
          stmtShift.run(shId, `SH-${++shiftSeq}`, tenantId, storeId, ownerId, shiftStartIso, shiftEndIso, shiftOpenCash.toString(), expectedShiftCash.toString(), actualShiftCash.toString(), variance.toString(), safeTransfer.toString(), shiftStartIso, shiftEndIso);
        } else {
          stmtShift.run(shId, `SH-${++shiftSeq}`, tenantId, storeId, ownerId, shiftStartIso, shiftEndIso, shiftOpenCash.toString(), expectedShiftCash.toString(), actualShiftCash.toString(), variance.toString(), '0', shiftStartIso, shiftEndIso);
        }
        totalShifts += 1;
      }
      for (const [, st] of invMap.entries()) {
        stmtInvUpd.run(st.qty.toString(), st.wac.toString(), '2026-12-31T00:00:00.000Z', st.id);
      }
    });
    runMonthTx();
  }
  const tGenMs = Date.now() - tGen0;

  let integrity = rawDb.pragma('integrity_check');
  let fk = rawDb.pragma('foreign_key_check');
  let unbalanced = rawDb.prepare(`
    SELECT je.id FROM journal_entries je JOIN journal_lines jl ON jl.journal_entry_id = je.id
    GROUP BY je.id HAVING SUM(CASE WHEN jl.entry_type='DEBIT' THEN jl.amount ELSE 0 END) != SUM(CASE WHEN jl.entry_type='CREDIT' THEN jl.amount ELSE 0 END) OR SUM(CASE WHEN jl.entry_type='DEBIT' THEN jl.amount ELSE 0 END) <= 0
  `).all();
  let invValuation = BigInt(rawDb.prepare('SELECT COALESCE(SUM(quantity_on_hand * wac_cost), 0) AS val FROM inventory_items WHERE tenant_id = ? AND store_id = ?').get(tenantId, storeId).val);
  let invLedgerValue = sumAcc('1300');
  let wacDeviationMinor = invValuation - invLedgerValue;
  let wacDeviationPct = invLedgerValue === 0n ? null : Number(wacDeviationMinor * 1_000_000n / invLedgerValue) / 10_000;

  const plans = [
    ['profitLoss supplier payments (M037 check)', `EXPLAIN QUERY PLAN SELECT je.id, sp.purchase_id FROM journal_entries je INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id INNER JOIN accounts a ON a.id = jl.account_id LEFT JOIN supplier_payments sp ON je.source_type = 'PURCHASE_PAYMENT' AND sp.id = je.source_id AND sp.tenant_id = je.tenant_id LEFT JOIN supplier_purchases p_via_pay ON p_via_pay.id = sp.purchase_id AND p_via_pay.tenant_id = je.tenant_id WHERE je.tenant_id = ? AND je.store_id = ? AND je.source_type IN ('PURCHASE', 'PURCHASE_PAYMENT') AND a.account_code IN ('1010', '1015', '1020') AND je.entry_date >= '2024-01-01' AND je.entry_date <= '2026-12-31' GROUP BY je.id, a.account_code`, [tenantId, storeId]],
    ['profitLoss sales scan (3yr)', `EXPLAIN QUERY PLAN SELECT sales.id, sale_items.net_revenue FROM sales INNER JOIN sale_items ON sale_items.sale_id = sales.id WHERE sales.tenant_id = ? AND sales.store_id = ? AND sales.status = 'COMPLETED' AND sales.created_at >= '2024-01-01T00:00:00.000Z' AND sales.created_at < '2027-01-01T00:00:00.000Z'`, [tenantId, storeId]],
    ['top-products sale_items join', `EXPLAIN QUERY PLAN SELECT si.variant_id, SUM(si.quantity) FROM sale_items si INNER JOIN sales s ON s.id = si.sale_id WHERE s.tenant_id = ? AND s.store_id = ? AND s.status = 'COMPLETED' AND s.created_at >= '2024-01-01T00:00:00.000Z' AND s.created_at < '2027-01-01T00:00:00.000Z' GROUP BY si.variant_id`, [tenantId, storeId]],
    ['trialBalance join', `EXPLAIN QUERY PLAN SELECT a.account_code, SUM(jl.amount) FROM accounts a INNER JOIN journal_lines jl ON jl.account_id = a.id INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.tenant_id = ? AND je.store_id = ? GROUP BY a.account_code`, [tenantId, storeId]],
    ['sales list paginated', `EXPLAIN QUERY PLAN SELECT id FROM sales WHERE tenant_id = ? AND store_id = ? ORDER BY created_at DESC, id DESC LIMIT 50 OFFSET 0`, [tenantId, storeId]],
  ];
  const queryPlans = {};
  for (const [label, q, params] of plans) {
    queryPlans[label] = rawDb.prepare(q).all(...params).map((r) => r.detail);
  }

  // Re-run the pre-SQL report's array reducer (35962b3) over these same rows.
  const legacySalesRows = rawDb.prepare(`
    SELECT si.quantity, si.unit_price AS unitPrice, si.line_discount AS lineDiscount,
      si.cart_discount_share AS cartDiscountShare, si.cost_of_goods_sold AS cogs
    FROM sales s INNER JOIN sale_items si ON si.sale_id = s.id
    WHERE s.tenant_id = ? AND s.store_id = ? AND s.status = 'COMPLETED'
      AND s.created_at >= '2024-01-01T00:00:00.000Z' AND s.created_at < '2027-01-01T00:00:00.000Z'
  `).all(tenantId, storeId);
  const legacyReturns = rawDb.prepare(`
    SELECT id, refund_amount AS refundAmount, payment_method AS paymentMethod
    FROM customer_returns WHERE tenant_id = ? AND store_id = ?
      AND created_at >= '2024-01-01T00:00:00.000Z' AND created_at < '2027-01-01T00:00:00.000Z'
  `).all(tenantId, storeId);
  const legacyReturnLines = rawDb.prepare(`
    SELECT return_id AS returnId, cost_amount AS costAmount FROM customer_return_items
    WHERE tenant_id = ? AND return_id IN (SELECT id FROM customer_returns WHERE tenant_id = ? AND store_id = ?)
  `).all(tenantId, tenantId, storeId);
  const legacyShiftRows = rawDb.prepare(`
    SELECT a.account_code AS code, jl.entry_type AS side, jl.amount AS amount
    FROM journal_entries je INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id
    INNER JOIN accounts a ON a.id = jl.account_id
    WHERE je.tenant_id = ? AND je.store_id = ? AND je.source_type = 'SESSION_CLOSING'
      AND je.created_at >= '2024-01-01T00:00:00.000Z' AND je.created_at < '2027-01-01T00:00:00.000Z'
      AND a.account_code IN ('6095', '6090', '4010')
  `).all(tenantId, storeId);
  const legacyExpenses = rawDb.prepare(`
    SELECT amount FROM operating_expense_records WHERE tenant_id = ? AND store_id = ?
      AND expense_type = 'DIRECT_DAILY' AND deleted_at IS NULL
      AND expense_date >= '2024-01-01' AND expense_date <= '2026-12-31'
  `).all(tenantId, storeId);
  const legacyPayments = rawDb.prepare(`
    SELECT sp.sale_id AS saleId, sp.method, sp.amount, s.change_given AS changeGiven
    FROM sale_payments sp INNER JOIN sales s ON s.id = sp.sale_id
    WHERE sp.tenant_id = ? AND s.store_id = ? AND s.status = 'COMPLETED'
      AND sp.created_at >= '2024-01-01T00:00:00.000Z' AND sp.created_at < '2027-01-01T00:00:00.000Z'
  `).all(tenantId, storeId);
  let legacyGross = 0n, legacyDiscounts = 0n, legacyCogs = 0n;
  for (const row of legacySalesRows) {
    legacyGross += BigInt(row.unitPrice) * BigInt(row.quantity);
    legacyDiscounts += BigInt(row.lineDiscount) + BigInt(row.cartDiscountShare);
    legacyCogs += BigInt(row.cogs);
  }
  const legacyRefunds = legacyReturns.reduce((sum, row) => sum + BigInt(row.refundAmount), 0n);
  const legacyReturnedCost = legacyReturnLines.reduce((sum, row) => sum + BigInt(row.costAmount), 0n);
  legacyCogs -= legacyReturnedCost;
  const legacyShiftVariance = legacyShiftRows.reduce((sum, row) => {
    if (row.code === '6095' || row.code === '6090') return sum + (row.side === 'DEBIT' ? BigInt(row.amount) : -BigInt(row.amount));
    if (row.code === '4010') return sum - (row.side === 'CREDIT' ? BigInt(row.amount) : -BigInt(row.amount));
    return sum;
  }, 0n);
  const legacyDirectExpenses = legacyExpenses.reduce((sum, row) => sum + BigInt(row.amount), 0n);
  const legacyGrossProfit = legacyGross - legacyDiscounts - legacyRefunds - legacyCogs;
  const legacyOperatingProfit = legacyGrossProfit - legacyDirectExpenses - legacyShiftVariance;
  const legacySeenCash = new Set();
  let legacyCashChange = 0n;
  for (const row of legacyPayments) {
    if (row.method === 'CASH' && !legacySeenCash.has(row.saleId)) {
      legacySeenCash.add(row.saleId);
      legacyCashChange += BigInt(row.changeGiven ?? 0);
    }
  }
  const legacyCashSales = legacyPayments.filter((row) => row.method === 'CASH').reduce((sum, row) => sum + BigInt(row.amount), 0n)
    - legacyCashChange
    - legacyReturns.filter((row) => row.paymentMethod === 'CASH').reduce((sum, row) => sum + BigInt(row.refundAmount), 0n);
  const legacyElectronicSales = legacyPayments.filter((row) => row.method !== 'CASH').reduce((sum, row) => sum + BigInt(row.amount), 0n)
    - legacyReturns.filter((row) => row.paymentMethod !== 'CASH').reduce((sum, row) => sum + BigInt(row.refundAmount), 0n);
  const legacyPnlReference = {
    grossSales: legacyGross.toString(), discounts: legacyDiscounts.toString(), returns: legacyRefunds.toString(),
    netSales: (legacyGross - legacyDiscounts - legacyRefunds).toString(), cogs: legacyCogs.toString(),
    grossProfit: legacyGrossProfit.toString(), directExpenses: legacyDirectExpenses.toString(),
    shiftCashVarianceLoss: legacyShiftVariance.toString(), operatingProfit: legacyOperatingProfit.toString(),
    cashSales: legacyCashSales.toString(), electronicSales: legacyElectronicSales.toString(),
  };

  rawDb.pragma('wal_checkpoint(TRUNCATE)');
  let dbSizeMb = Number((statSync(dbPath).size / (1024 * 1024)).toFixed(2));
  rawDb.close();

  const port2 = await freePort();
  baseUrl = `http://127.0.0.1:${port2}`;
  process.env.PORT = String(port2);
  const tBoot0 = Date.now();
  handle = await serverMod.createServerApp({
    licensePublicKey: publicKey,
    licenseIdentityProvider: () => ({ machineId, isHardwareBacked: true }),
    watermarkSecret,
    dailyBackupSecret,
    nowProvider: () => simulationNow.getTime(),
    onRequestFailure: (failure) => console.error(`Simulation API failure: ${JSON.stringify(failure)}`),
    onDailyBackupSecretUpdate: () => ({ ok: true }),
  });
  if (!handle.server.listening) await once(handle.server, 'listening');
  const bootMs = Date.now() - tBoot0;
  await http('/api/login', { method: 'POST', body: JSON.stringify({ username: 'sim_owner', password: 'SimOwnerPassword2026!' }) });

  const wacDifferenceBeforeStocktakeMinor = wacDeviationMinor;
  const stocktake = await http('/api/stocktakes', {
    method: 'POST',
    body: JSON.stringify({ storeId, idempotencyKey: randomUUID(), scope: 'FULL', includeZeroStock: true, blindMode: false, title: 'تسوية فروق تقريب WAC بالمحاكاة' }),
  });
  if (stocktake.status !== 201 || !stocktake.body?.session?.id) throw new Error(`API stocktake creation failed: ${JSON.stringify(stocktake.body)}`);
  const stocktakeLines = stocktake.body.lines ?? [];
  const stocktakeCount = await http(`/api/stocktakes/${stocktake.body.session.id}/lines`, {
    method: 'PATCH',
    body: JSON.stringify({ lines: stocktakeLines.map((line) => ({ lineId: line.id, countedQuantity: Number(line.liveQuantity ?? line.expectedQuantity ?? 0) })) }),
  });
  if (stocktakeCount.status !== 200) throw new Error(`API stocktake count failed: ${JSON.stringify(stocktakeCount.body)}`);
  const stocktakeCommit = await http(`/api/stocktakes/${stocktake.body.session.id}/commit`, {
    method: 'POST',
    body: JSON.stringify({ idempotencyKey: randomUUID(), uncountedStrategy: 'SKIP_UNCOUNTED' }),
  });
  if (stocktakeCommit.status !== 200) throw new Error(`API stocktake commit failed: ${JSON.stringify(stocktakeCommit.body)}`);

  await handle.shutdown();
  handle = null;
  const finalDb = new Database(dbPath, { fileMustExist: true });
  try {
    integrity = finalDb.pragma('integrity_check');
    fk = finalDb.pragma('foreign_key_check');
    unbalanced = finalDb.prepare(`
      SELECT je.id FROM journal_entries je JOIN journal_lines jl ON jl.journal_entry_id = je.id
      GROUP BY je.id HAVING SUM(CASE WHEN jl.entry_type='DEBIT' THEN jl.amount ELSE 0 END) != SUM(CASE WHEN jl.entry_type='CREDIT' THEN jl.amount ELSE 0 END) OR SUM(CASE WHEN jl.entry_type='DEBIT' THEN jl.amount ELSE 0 END) <= 0
    `).all();
    const valuationRows = finalDb.prepare('SELECT quantity_on_hand, wac_cost FROM inventory_items WHERE tenant_id = ? AND store_id = ?').all(tenantId, storeId);
    invValuation = valuationRows.reduce((sum, row) => sum + BigInt(row.quantity_on_hand) * BigInt(row.wac_cost), 0n);
    const ledgerRow = finalDb.prepare(`
      SELECT COALESCE(SUM(CASE WHEN jl.entry_type='DEBIT' THEN jl.amount ELSE -jl.amount END), 0) AS net
      FROM journal_lines jl INNER JOIN accounts a ON a.id = jl.account_id INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
      WHERE je.tenant_id = ? AND je.store_id = ? AND a.account_code = '1300'
    `).get(tenantId, storeId);
    invLedgerValue = BigInt(ledgerRow.net);
    wacDeviationMinor = invValuation - invLedgerValue;
    wacDeviationPct = invLedgerValue === 0n ? null : Number(wacDeviationMinor * 1_000_000n / invLedgerValue) / 10_000;
    finalDb.pragma('wal_checkpoint(TRUNCATE)');
    dbSizeMb = Number((statSync(dbPath).size / (1024 * 1024)).toFixed(2));
  } finally { finalDb.close(); }
  if (wacDeviationMinor !== 0n) throw new Error(`WAC reconciliation failed after API stocktake: ${wacDeviationMinor}`);
  exp1300 += wacDifferenceBeforeStocktakeMinor;
  legacyPnlReference.operatingProfit = (BigInt(legacyPnlReference.operatingProfit) + wacDifferenceBeforeStocktakeMinor).toString();

  const benchmarkPort = await freePort();
  baseUrl = `http://127.0.0.1:${benchmarkPort}`;
  process.env.PORT = String(benchmarkPort);
  handle = await serverMod.createServerApp({
    licensePublicKey: publicKey,
    licenseIdentityProvider: () => ({ machineId, isHardwareBacked: true }),
    watermarkSecret,
    dailyBackupSecret,
    nowProvider: () => simulationNow.getTime(),
    onRequestFailure: (failure) => console.error(`Simulation API failure: ${JSON.stringify(failure)}`),
    onDailyBackupSecretUpdate: () => ({ ok: true }),
  });
  if (!handle.server.listening) await once(handle.server, 'listening');
  const benchmarkLogin = await http('/api/login', { method: 'POST', body: JSON.stringify({ username: 'sim_owner', password: 'SimOwnerPassword2026!' }) });
  if (benchmarkLogin.status !== 200) throw new Error(`Benchmark login failed: ${JSON.stringify(benchmarkLogin.body)}`);

  const endpoints = [
    ['GET /api/data', '/api/data'],
    ['GET /api/sales?limit=50 (3yr)', `/api/sales?storeId=${storeId}&from=2024-01-01&to=2026-12-31&limit=50`],
    ['GET /api/purchases?limit=50', `/api/purchases?storeId=${storeId}&limit=50`],
    ['GET /api/shifts?limit=50', `/api/shifts?storeId=${storeId}&limit=50`],
    ['GET /api/journal-entries?limit=50', `/api/journal-entries?storeId=${storeId}&limit=50`],
    ['GET /api/reports/trial-balance', `/api/reports/trial-balance?storeId=${storeId}`],
    ['GET /api/reports/profit-loss (30d)', `/api/reports/profit-loss?storeId=${storeId}&from=2026-11-01&to=2026-11-30`],
    ['GET /api/reports/profit-loss (3yr limit=100)', `/api/reports/profit-loss?storeId=${storeId}&from=2024-01-01&to=2026-12-31`],
    ['GET /api/reports/financial-map (30d)', `/api/reports/financial-map?storeId=${storeId}&from=2026-11-01&to=2026-11-30`],
    ['GET /api/reports/financial-map (3yr ALL)', `/api/reports/financial-map?storeId=${storeId}&from=2024-01-01&to=2026-12-31`],
    ['GET /api/reports/purchases (3yr)', `/api/reports/purchases?storeId=${storeId}&from=2024-01-01&to=2026-12-31`],
    ['GET /api/reports/top-products (3yr)', `/api/reports/top-products?storeId=${storeId}&from=2024-01-01&to=2026-12-31`],
    ['GET /api/reports/export.csv?type=sales (3yr)', `/api/reports/export.csv?type=sales&storeId=${storeId}&from=2024-01-01&to=2026-12-31`],
  ];

  const latencies = {};
  const responses = {};
  for (const [label, path] of endpoints) {
    const samples = [];
    let res = null;
    for (let sampleIndex = 0; sampleIndex < 3; sampleIndex += 1) {
      const t0 = Date.now();
      console.log(`Benchmark ${label} sample ${sampleIndex + 1}/3`);
      try { res = await http(path); }
      catch (error) { throw new Error(`Benchmark request failed for ${label} sample ${sampleIndex + 1}: ${error instanceof Error ? error.message : String(error)}`); }
      samples.push(Date.now() - t0);
      if (res.status !== 200) throw new Error(`${label} returned ${res.status}: ${JSON.stringify(res.body)}`);
    }
    latencies[label] = { status: res.status, ms: samples[0], sampleMs: samples, payloadKb: Number((res.bytes / 1024).toFixed(1)), truncatedHeader: res.headers.get('x-export-truncated') };
    responses[label] = res.body;
  }

  const mem = process.memoryUsage();
  const tb = responses['GET /api/reports/trial-balance'];
  const plAll = responses['GET /api/reports/profit-loss (3yr limit=100)'];
  const salesRep = responses['GET /api/sales?limit=50 (3yr)'];
  const fmapAll = responses['GET /api/reports/financial-map (3yr ALL)'];
  const apiData = responses['GET /api/data'];
  const supRep = responses['GET /api/reports/purchases (3yr)'];

  const tbNet = (code) => {
    const a = tb.accounts.find((x) => x.accountCode === code);
    return a ? BigInt(a.debitBalance.amount) - BigInt(a.creditBalance.amount) : 0n;
  };
  const sumSupDue = (apiData.suppliers ?? []).reduce((s, x) => s + BigInt(typeof x.balanceDue === 'object' ? x.balanceDue.amount : x.balanceDue), 0n);
  const supRepUnpaid = (supRep.suppliers ?? []).reduce((s, x) => s + BigInt(typeof x.balanceDue === 'object' ? x.balanceDue.amount : x.balanceDue), 0n);

  const reconciliation = [
    ['TrialBalance.isBalanced', String(tb.totals.isBalanced), 'true'],
    ['GL 1010 (Drawer) vs Expected', tbNet('1010').toString(), exp1010.toString()],
    ['GL 1010 vs /api/data.treasuryBalances.drawer', BigInt(apiData.treasuryBalances.drawer.amount).toString(), tbNet('1010').toString()],
    ['GL 1015 (Safe) vs Expected', tbNet('1015').toString(), exp1015.toString()],
    ['GL 1015 vs /api/data.treasuryBalances.safe', BigInt(apiData.treasuryBalances.safe.amount).toString(), tbNet('1015').toString()],
    ['GL 1020 (Bank) vs Expected', tbNet('1020').toString(), exp1020.toString()],
    ['GL 1020 vs /api/data.treasuryBalances.bank', BigInt(apiData.treasuryBalances.bank.amount).toString(), tbNet('1020').toString()],
    ['GL 1300 (Inventory) vs Expected', tbNet('1300').toString(), exp1300.toString()],
    ['Inventory Valuation SUM(qty*wac) vs GL 1300', invValuation.toString(), tbNet('1300').toString()],
    ['GL 2010 (AP) vs Expected', (-tbNet('2010')).toString(), exp2010.toString()],
    ['Suppliers balanceDue vs GL 2010', sumSupDue.toString(), (-tbNet('2010')).toString()],
    ['PurchaseSupplierReport unpaid vs GL 2010', supRepUnpaid.toString(), (-tbNet('2010')).toString()],
    ['GL 4010 (Revenue) vs Expected', (-tbNet('4010')).toString(), exp4010.toString()],
    ['GL 5010 (COGS) vs Expected', tbNet('5010').toString(), exp5010.toString()],
    ['P&L netSales vs GL 4010', BigInt(plAll.profitLoss.netSales.amount).toString(), (-tbNet('4010')).toString()],
    ['/api/sales summary.netSales vs GL 4010', BigInt(salesRep.payload.summary.netSales.amount).toString(), (-tbNet('4010')).toString()],
    ['P&L cogs vs GL 5010', BigInt(plAll.profitLoss.cogs.amount).toString(), tbNet('5010').toString()],
    ['GL 6090 (Expenses) vs Expected', tbNet('6090').toString(), exp6090.toString()],
    ['P&L directExpenses vs GL 6090', BigInt(plAll.profitLoss.directExpenses.amount).toString(), tbNet('6090').toString()],
    ['/api/sales summary.directExpenses vs GL 6090', BigInt(salesRep.payload.summary.directExpenses.amount).toString(), tbNet('6090').toString()],
    ['GL 6095 (Shift Var) vs Expected', tbNet('6095').toString(), exp6095.toString()],
    ['P&L shiftCashVarianceLoss vs GL 6095', BigInt(plAll.profitLoss.shiftCashVarianceLoss.amount).toString(), tbNet('6095').toString()],
    ['P&L netCashRemaining vs (1010+1015+1020)', BigInt(plAll.cashPosition.netCashRemaining.amount).toString(), (tbNet('1010') + tbNet('1015') + tbNet('1020')).toString()],
    ['FinancialMap runningFinalCash vs P&L netCashRemaining', String(fmapAll.summary?.runningFinalCash), BigInt(plAll.cashPosition.netCashRemaining.amount).toString()],
  ].map(([name, actual, expected]) => ({
    name, actual, expected,
    diff: /^-?\d+$/.test(actual) && /^-?\d+$/.test(expected) ? (BigInt(actual) - BigInt(expected)).toString() : 'N/A',
    pass: actual === expected,
  }));

  const legacyPnlComparisons = Object.entries(legacyPnlReference).map(([metric, expected]) => {
    const actual = metric === 'cashSales' || metric === 'electronicSales'
      ? plAll.cashFlow[metric].amount
      : plAll.profitLoss[metric].amount;
    return { metric, legacyArrayValue: expected, sqlReportValue: actual, diff: (BigInt(actual) - BigInt(expected)).toString(), pass: actual === expected };
  });

  Object.assign(out, {
    counts: { days: 1095, totalPurchases, totalSales, salePurchaseMovements: totalPurchases + totalSales, totalInstallments, totalReturns, totalExpenses, totalShifts, apiSampleSalesCount, apiSampleSalesDurationMs, tGenMs },
    sqliteCheck: { integrity, fkErrors: fk.length, unbalancedJEs: unbalanced.length, dbSizeMb, bootMs },
    wac: { ledgerInventoryMinor: invLedgerValue.toString(), quantityTimesWacMinor: invValuation.toString(), deviationMinor: wacDeviationMinor.toString(), deviationPercent: wacDeviationPct },
    stocktakeReconciliation: { sessionId: stocktake.body.session.id, linesCounted: stocktakeLines.length, adjustmentMinor: wacDifferenceBeforeStocktakeMinor.toString(), deviationAfterMinor: wacDeviationMinor.toString() },
    memoryMb: { rss: Number((mem.rss / 1048576).toFixed(1)), heapUsed: Number((mem.heapUsed / 1048576).toFixed(1)) },
    queryPlans,
    latencies,
    legacyPnlReference,
    legacyPnlComparisons,
    reconciliation,
  });

  writeFileSync(
    process.argv[2] ?? join(tmpdir(), 'simulate-3yr-results.json'),
    JSON.stringify(out, null, 2),
  );
  console.log(JSON.stringify(out, null, 2));

  const unexpectedReconciliationFailures = reconciliation.filter((row) => !row.pass);
  const failedLegacyPnlComparisons = legacyPnlComparisons.filter((row) => !row.pass);
  if (integrity[0]?.integrity_check !== 'ok' || fk.length || unbalanced.length || unexpectedReconciliationFailures.length || failedLegacyPnlComparisons.length || apiSampleSalesCount !== 1000 || wacDeviationMinor !== 0n) {
    throw new Error(`Simulation verification failed: ${JSON.stringify({ unexpectedReconciliationFailures, failedLegacyPnlComparisons, integrity, fkErrors: fk.length, unbalancedJEs: unbalanced.length })}`);
  }
} finally {
  try { await handle?.shutdown(); } catch {}
  try { rmSync(dataDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }); } catch {}
}
