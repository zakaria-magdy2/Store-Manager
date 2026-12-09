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

test('Post-fa5289e hardening: shift variance double-post prevention in both orders, dedicated 6095 فروقات الصندوق account auto-creation, CSP form-action self, and centralized support WhatsApp config', async () => {
  const dataDir = await createTestTempDir('retailos-post-fa5289e-');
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
  process.env.RETAILOS_COMPANY_NAME = 'شركة اختبار حزمة ما بعد fa5289e';
  process.env.RETAILOS_COMPANY_CODE = 'POST5289';
  process.env.RETAILOS_CURRENCY = 'EGP';
  process.env.RETAILOS_STORE_NAME = 'الفرع الأول';

  const app = await createServerApp({
    host: '127.0.0.1',
    port: freePort,
    dataDir,
    watermarkSecret: randomBytes(32).toString('hex'),
    dailyBackupSecret: 'post-fa5289e-daily-secret-1234',
    onDailyBackupSecretUpdate: () => ({ ok: true }),
    licensePublicKey: publicKey,
    licenseIdentityProvider: () => ({ machineId, isHardwareBacked: true }),
    supportWhatsappPhone: '01099887766',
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
    return {
      status: res.status,
      headers: res.headers,
      body: txt ? JSON.parse(txt) : null,
      cookie: setCookie,
    };
  };

  const accNet = (tbBody, code) => {
    const a = tbBody.accounts.find((x) => x.accountCode === code);
    assert.ok(a, `Expected account ${code} in trial balance`);
    return BigInt(a.debitBalance.amount) - BigInt(a.creditBalance.amount);
  };

  try {
    const htmlRes = await fetch(`${baseUrl}/`, { headers: { Origin: baseUrl } });
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get('content-security-policy') ?? '';
    assert.match(csp, /form-action 'self'/);

    const bootUnauth = await api('/api/bootstrap', { cookie: '' });
    assert.equal(bootUnauth.status, 200);
    assert.match(bootUnauth.headers.get('content-security-policy') ?? '', /form-action 'self'/);
    assert.deepEqual(bootUnauth.body.supportWhatsapp, {
      phone: '01099887766',
      url: 'https://wa.me/201099887766',
    });

    const licToken = signLicenseToken(privateKey, {
      licenseId: randomUUID(),
      customerName: 'Post fa5289e Audit',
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
        ownerUsername: 'owner_post',
        password: 'OwnerPostPass2026!',
      }),
    });
    assert.equal(setupRes.status, 201);

    const loginRes = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'owner_post', password: 'OwnerPostPass2026!' }),
    });
    assert.equal(loginRes.status, 200);
    defaultCookie = loginRes.cookie;

    const boot = await api('/api/data');
    assert.equal(boot.status, 200);
    assert.deepEqual(boot.body.supportWhatsapp, {
      phone: '01099887766',
      url: 'https://wa.me/201099887766',
    });

    const storeAId = boot.body.selectedStoreId;
    const storeBRes = await api('/api/stores', {
      method: 'POST',
      body: JSON.stringify({ name: 'الفرع الثاني', code: 'BR2' }),
    });
    assert.equal(storeBRes.status, 201);
    const storeBId = storeBRes.body.id;

    // Simulate legacy pre-existing DB without account 6095 so auto-creation on first variance post is proven
    const rawDb = new Database(dbPath);
    try {
      rawDb.prepare("DELETE FROM accounts WHERE account_code = '6095'").run();
    } finally {
      rawDb.close();
    }

    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    // -------------------------------------------------------------------------
    // Order 1 (Store A): /api/shifts/end FIRST, then /api/accounting/shift-close
    // Drawer = 1000, counted = 900 -> 6095 = 100 DR, 1010 = 900, 6090 = 0, 4010 = 0
    // -------------------------------------------------------------------------
    const openA = await api('/api/accounting/opening-balances', {
      method: 'POST',
      body: JSON.stringify({
        storeId: storeAId,
        idempotencyKey: randomUUID(),
        entryDate: today,
        cashDrawer: '1000',
        cashSafe: '0',
        bank: '0',
      }),
    });
    assert.equal(openA.status, 201);

    const startA = await api('/api/shifts/start', {
      method: 'POST',
      body: JSON.stringify({ storeId: storeAId, openingCash: '1000' }),
    });
    assert.equal(startA.status, 201);
    const shiftAId = startA.body.shift.id;

    const endA = await api('/api/shifts/end', {
      method: 'POST',
      body: JSON.stringify({
        idempotencyKey: randomUUID(),
        shiftId: shiftAId,
        actualCash: '900',
        transferToSafe: '0',
      }),
    });
    assert.equal(endA.status, 200);
    assert.equal(endA.body.shift.variance, '-100');

    const closeA = await api('/api/accounting/shift-close', {
      method: 'POST',
      body: JSON.stringify({
        storeId: storeAId,
        idempotencyKey: randomUUID(),
        actualCashAmount: '900',
      }),
    });
    assert.equal(closeA.status, 200);
    assert.equal(closeA.body.alreadyRecorded, true);
    assert.equal(closeA.body.variance.amount, '-100');

    const tbA = await api(`/api/reports/trial-balance?storeId=${storeAId}`);
    assert.equal(tbA.status, 200);
    assert.equal(tbA.body.totals.isBalanced, true);
    assert.equal(accNet(tbA.body, '6095'), 100n);
    assert.equal(accNet(tbA.body, '1010'), 900n);
    assert.equal(accNet(tbA.body, '6090'), 0n);
    assert.equal(accNet(tbA.body, '4010'), 0n);

    const plA = await api(`/api/reports/profit-loss?storeId=${storeAId}&from=${today}&to=${today}&tzOffset=0`);
    assert.equal(plA.status, 200);
    assert.equal(plA.body.profitLoss.shiftCashVarianceLoss.amount, '100');

    // -------------------------------------------------------------------------
    // Order 2 (Store B): /api/accounting/shift-close FIRST, then /api/shifts/end
    // Drawer = 1000, counted = 900 -> 6095 = 100 DR, 1010 = 900, 6090 = 0, 4010 = 0
    // -------------------------------------------------------------------------
    const openB = await api('/api/accounting/opening-balances', {
      method: 'POST',
      body: JSON.stringify({
        storeId: storeBId,
        idempotencyKey: randomUUID(),
        entryDate: today,
        cashDrawer: '1000',
        cashSafe: '0',
        bank: '0',
      }),
    });
    assert.equal(openB.status, 201);

    const startB1 = await api('/api/shifts/start', {
      method: 'POST',
      body: JSON.stringify({ storeId: storeBId, openingCash: '1000' }),
    });
    assert.equal(startB1.status, 201);
    const shiftB1Id = startB1.body.shift.id;

    const closeB1 = await api('/api/accounting/shift-close', {
      method: 'POST',
      body: JSON.stringify({
        storeId: storeBId,
        idempotencyKey: randomUUID(),
        actualCashAmount: '900',
      }),
    });
    assert.equal(closeB1.status, 201);
    assert.equal(closeB1.body.alreadyRecorded, false);
    assert.equal(closeB1.body.variance.amount, '-100');

    // Second shift-close call even with a different idempotencyKey must be ignored
    const closeB1Repeat = await api('/api/accounting/shift-close', {
      method: 'POST',
      body: JSON.stringify({
        storeId: storeBId,
        idempotencyKey: randomUUID(),
        actualCashAmount: '900',
      }),
    });
    assert.equal(closeB1Repeat.status, 200);
    assert.equal(closeB1Repeat.body.alreadyRecorded, true);

    const endB1 = await api('/api/shifts/end', {
      method: 'POST',
      body: JSON.stringify({
        idempotencyKey: randomUUID(),
        shiftId: shiftB1Id,
        actualCash: '900',
        transferToSafe: '0',
      }),
    });
    assert.equal(endB1.status, 200);
    assert.equal(endB1.body.shift.variance, '-100');

    const tbB1 = await api(`/api/reports/trial-balance?storeId=${storeBId}`);
    assert.equal(tbB1.status, 200);
    assert.equal(tbB1.body.totals.isBalanced, true);
    assert.equal(accNet(tbB1.body, '6095'), 100n);
    assert.equal(accNet(tbB1.body, '1010'), 900n);
    assert.equal(accNet(tbB1.body, '6090'), 0n);
    assert.equal(accNet(tbB1.body, '4010'), 0n);

    // -------------------------------------------------------------------------
    // Store B Shift 2: Cash Overage (+150) must credit 6095 (فروقات الصندوق), NOT 4010
    // -------------------------------------------------------------------------
    const startB2 = await api('/api/shifts/start', {
      method: 'POST',
      body: JSON.stringify({ storeId: storeBId }),
    });
    assert.equal(startB2.status, 201);
    assert.equal(startB2.body.shift.openingCash, '900');

    const closeB2 = await api('/api/accounting/shift-close', {
      method: 'POST',
      body: JSON.stringify({
        storeId: storeBId,
        idempotencyKey: randomUUID(),
        actualCashAmount: '1050',
      }),
    });
    assert.equal(closeB2.status, 201);
    assert.equal(closeB2.body.status, 'OVERAGE');
    assert.equal(closeB2.body.variance.amount, '150');

    const endB2 = await api('/api/shifts/end', {
      method: 'POST',
      body: JSON.stringify({
        idempotencyKey: randomUUID(),
        shiftId: startB2.body.shift.id,
        actualCash: '1050',
        transferToSafe: '0',
      }),
    });
    assert.equal(endB2.status, 200);

    const tbB2 = await api(`/api/reports/trial-balance?storeId=${storeBId}`);
    assert.equal(tbB2.status, 200);
    assert.equal(tbB2.body.totals.isBalanced, true);
    // 6095 net = +100 DR (shortage) - 150 CR (overage) = -50 (50 CR)
    assert.equal(accNet(tbB2.body, '6095'), -50n);
    assert.equal(accNet(tbB2.body, '1010'), 1050n);
    assert.equal(accNet(tbB2.body, '4010'), 0n);
    assert.equal(accNet(tbB2.body, '6090'), 0n);

    const verifyDb = new Database(dbPath, { readonly: true });
    try {
      const closingEntries = verifyDb
        .prepare("SELECT store_id, idempotency_key FROM journal_entries WHERE source_type = 'SESSION_CLOSING' ORDER BY created_at ASC")
        .all();
      assert.equal(closingEntries.length, 3);
      assert.equal(closingEntries.filter((r) => r.store_id === storeAId).length, 1);
      assert.equal(closingEntries.filter((r) => r.store_id === storeBId).length, 2);
      const acc6095 = verifyDb
        .prepare("SELECT account_name FROM accounts WHERE account_code = '6095'")
        .get();
      assert.equal(acc6095?.account_name, 'فروقات الصندوق');
    } finally {
      verifyDb.close();
    }
  } finally {
    await app.shutdown();
    await cleanupTempDir(dataDir);
  }
});
