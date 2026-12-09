import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createServerApp } from '../server.mjs';
import {
  CARTON_SIZES,
  CARTON_TYPES,
  QUICK_COLORS,
  buildMultiCartonDistribution,
  mergeDuplicateSkuNewProducts,
} from '../public/carton-presets.mjs';
import { resolveSupportWhatsappConfig } from '../public/support-config.mjs';
import { cleanupTempDir, createTestTempDir } from './e2e-server-harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const EXPECTED_KEY_PERSIST_ERROR =
  'تعذر حفظ مفتاح النسخ الاحتياطي. تأكد من مساحة القرص وصلاحيات المجلد وحاول مرة أخرى.';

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

test('backup key persist failure and mirror fs error return sanitized Arabic messages without paths or raw English', async () => {
  const dataDir = await createTestTempDir('retailos-sec-sanitization-');
  const mirrorDir = await createTestTempDir('retailos-sec-mirror-');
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
  process.env.RETAILOS_COMPANY_NAME = 'شركة اختبار تعقيم الأخطاء';
  process.env.RETAILOS_COMPANY_CODE = 'SECSAN1';
  process.env.RETAILOS_CURRENCY = 'EGP';
  process.env.RETAILOS_STORE_NAME = 'الفرع الرئيسي';

  const app = await createServerApp({
    host: '127.0.0.1',
    port: freePort,
    dataDir,
    watermarkSecret: randomBytes(32).toString('hex'),
    dailyBackupSecret: 'initial-sec-daily-key-2026!',
    onDailyBackupSecretUpdate: () => {
      throw new Error('EACCES: permission denied, open C:\\Users\\secret\\backup-key.bin');
    },
    licensePublicKey: publicKey,
    licenseIdentityProvider: () => ({ machineId, isHardwareBacked: true }),
  });

  const baseUrl = app.origin;
  let sessionCookie = '';
  const api = async (path, opts = {}) => {
    const headers = {
      Origin: baseUrl,
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(sessionCookie ? { Cookie: sessionCookie } : {}),
      ...(opts.headers ?? {}),
    };
    const res = await fetch(`${baseUrl}${path}`, { ...opts, headers });
    const setCookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    if (setCookie) sessionCookie = setCookie;
    const txt = await res.text();
    return {
      status: res.status,
      body: txt ? JSON.parse(txt) : null,
    };
  };

  try {
    const licToken = signLicenseToken(privateKey, {
      licenseId: randomUUID(),
      customerName: 'Sec Test Store',
      machineId,
      issuedAt: new Date(Date.now() - 86400_000).toISOString(),
      expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString(),
      planName: 'Annual',
    });
    assert.equal(
      (await api('/api/license/activate', { method: 'POST', body: JSON.stringify({ token: licToken }) })).status,
      200,
    );

    const ownerPass = 'OwnerSecTest2026!';
    assert.equal(
      (
        await api('/api/setup', {
          method: 'POST',
          body: JSON.stringify({
            ownerName: 'المالك',
            ownerUsername: 'owner_sec',
            password: ownerPass,
          }),
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await api('/api/login', {
          method: 'POST',
          body: JSON.stringify({ username: 'owner_sec', password: ownerPass }),
        })
      ).status,
      200,
    );

    // 1) 503 onDailyBackupSecretUpdate failure must hide raw EACCES / C:\Users\... message
    const masterKeyRes = await api('/api/backups/daily/master-key', {
      method: 'POST',
      body: JSON.stringify({
        currentPassword: ownerPass,
        masterPassphrase: 'NewMasterPassphrase-2026!',
      }),
    });
    assert.equal(masterKeyRes.status, 503);
    assert.equal(masterKeyRes.body.code, 'BACKUP_KEY_PERSIST_FAILED');
    assert.equal(masterKeyRes.body.error, EXPECTED_KEY_PERSIST_ERROR);
    assert.ok(!/EACCES|permission denied|C:\\|backup-key\.bin/i.test(masterKeyRes.body.error));

    // 2) Mirror filesystem failure must return sanitized Arabic error without raw fs error or path
    const blockedMirrorTarget = join(mirrorDir, 'target-sub');
    await mkdir(blockedMirrorTarget, { recursive: true });
    const settingsRes = await api('/api/backups/settings', {
      method: 'POST',
      body: JSON.stringify({ mirrorPath: blockedMirrorTarget, autoMirror: false }),
    });
    assert.equal(settingsRes.status, 200);

    // Replace directory with regular file so mkdir/copy fails with EEXIST/ENOTDIR
    await rm(blockedMirrorTarget, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    await writeFile(blockedMirrorTarget, 'blocker', 'utf8');

    const syncRes = await api('/api/backups/mirror/sync-now', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.equal(syncRes.status, 400);
    assert.match(syncRes.body.error, /[\u0600-\u06FF]/);
    assert.ok(!/EEXIST|ENOTDIR|EACCES|ENOSPC|ENOENT|target-sub|retailos-sec-mirror|C:\\/i.test(syncRes.body.error));

    const dailyRes = await api('/api/backups/daily');
    assert.equal(dailyRes.status, 200);
    assert.equal(dailyRes.body.mirror.lastMirrorStatus, 'ERROR');
    assert.equal(dailyRes.body.mirror.lastMirrorError, syncRes.body.error);
  } finally {
    await app.shutdown();
    await cleanupTempDir(dataDir);
    await cleanupTempDir(mirrorDir);
  }
});

test('suppliersView escapes quotes and HTML tags in data-model-key without breaking grouping', async () => {
  const rawAppSource = await readFile(join(here, '..', 'public', 'app.js'), 'utf8');
  const appSource = rawAppSource
    .replace(/^\s*import\s*\{[\s\S]*?\}\s*from\s*['"]\.\/carton-presets\.mjs['"];?\s*/u, '')
    .replace(/^\s*import\s*\{[\s\S]*?\}\s*from\s*['"]\.\/support-config\.mjs['"];?\s*/u, '');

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
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      createElement: () => ({ ...stubEl }),
      addEventListener() {},
      removeEventListener() {},
      body: { ...stubEl },
      documentElement: { dataset: {}, setAttribute() {}, style: {}, classList: { add() {}, remove() {}, toggle() {} } },
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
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

  const xssName = 'قميص "أصلي" <img src=x>';
  const moneyZero = { amount: '0', currency: 'EGP', decimals: 2 };
  const html = vm.runInContext(
    `state.supplierDatePreset = 'all';
    state.supplierFrom = '';
    state.supplierTo = '';
    state.data = {
      company: { name: 'متجر', currency: 'EGP' },
      selectedStoreId: 'store-1',
      products: [],
      categories: [],
      suppliers: [{
        id: 'sup-1',
        name: 'مورد الاختبار',
        phone: '01000000000',
        isActive: true,
        creditFromSupplier: '0',
        supplierRefunds: [],
        purchases: [{
          id: 'pur-1',
          invoiceNumber: 'INV-1',
          purchasedAt: '2026-12-01T10:00:00.000Z',
          totalAmount: { amount: '10000', currency: 'EGP', decimals: 2 },
          paidAmount: { amount: '10000', currency: 'EGP', decimals: 2 },
          remainingAmount: ${JSON.stringify(moneyZero)},
          payments: [],
          returns: [],
          items: [{
            id: 'item-1',
            productName: ${JSON.stringify(xssName)},
            sku: 'TSH-XSS-1',
            quantity: '2',
            returnableQuantity: '2',
            unitCost: { amount: '5000', currency: 'EGP', decimals: 2 },
            retailPrice: null
          }]
        }]
      }]
    };
    suppliersView();`,
    context,
  );

  assert.ok(html.includes('data-model-key="قميص &quot;أصلي&quot; &lt;img src=x&gt;"'));
  assert.ok(!html.includes('data-model-key="قميص "'));
  assert.ok(!html.includes('<img src=x>'));

  const matched = vm.runInContext(
    `(() => {
      const p = state.data.suppliers[0].purchases[0];
      const groups = groupPurchaseItemsByModel(p, state.data.products);
      return groups.some((g) => g.key === ${JSON.stringify(xssName)});
    })()`,
    context,
  );
  assert.equal(matched, true);
});
