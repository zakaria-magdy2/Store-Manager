import { spawnSync } from 'node:child_process';
import { createHash, sign } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const desktopDir = dirname(scriptsDir);
const workspaceDir = dirname(dirname(desktopDir));
const stageRootDir = join(desktopDir, 'stage');
const stageWebDir = join(stageRootDir, 'web');
const isPreviewDataResetBuild = process.argv.includes('--preview-data-reset');

const syncCheckResult = spawnSync(
  process.execPath,
  [join(scriptsDir, 'sync-license-public-key.mjs'), '--check'],
  { cwd: desktopDir, stdio: 'inherit' },
);
if (syncCheckResult.status !== 0) {
  throw new Error(
    `Desktop embedded license public key check failed (exit ${String(syncCheckResult.status ?? 1)})`,
  );
}

await rm(stageRootDir, { recursive: true, force: true });

const pnpmArgs = [
  '--filter',
  '@retailos/web',
  'deploy',
  '--prod',
  '--legacy',
  '--prefer-offline',
  stageWebDir,
];

const deployResult =
  process.platform === 'win32'
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'pnpm', ...pnpmArgs], {
        cwd: workspaceDir,
        stdio: 'inherit',
      })
    : spawnSync('pnpm', pnpmArgs, {
        cwd: workspaceDir,
        stdio: 'inherit',
      });

if (deployResult.status !== 0) {
  throw new Error(
    `Failed to stage @retailos/web runtime via pnpm deploy (exit ${String(deployResult.status ?? 1)})`,
  );
}

// Flatten pnpm virtual store into plain physical directories (zero symlinks / junctions)
// so the Windows installer and Electron resources work reliably on any install path.
const rawNodeModules = join(stageWebDir, 'node_modules');
const flatNodeModules = join(stageWebDir, '.flat_node_modules');
await mkdir(flatNodeModules, { recursive: true });

const pnpmStoreDir = join(rawNodeModules, '.pnpm');
if (existsSync(pnpmStoreDir)) {
  const storeEntries = await readdir(pnpmStoreDir);
  for (const storeEntry of storeEntries) {
    if (storeEntry === 'node_modules' || storeEntry === 'lock.yaml') {
      continue;
    }
    const innerModulesDir = join(pnpmStoreDir, storeEntry, 'node_modules');
    if (!existsSync(innerModulesDir)) {
      continue;
    }
    const pkgEntries = await readdir(innerModulesDir);
    for (const pkgEntry of pkgEntries) {
      const fullPkgPath = join(innerModulesDir, pkgEntry);
      if (pkgEntry.startsWith('@')) {
        const scopedEntries = await readdir(fullPkgPath);
        for (const scopedPkg of scopedEntries) {
          const scopedFullPath = join(fullPkgPath, scopedPkg);
          const stat = await lstat(scopedFullPath);
          if (stat.isSymbolicLink() || !stat.isDirectory()) {
            continue;
          }
          const destPath = join(flatNodeModules, pkgEntry, scopedPkg);
          await mkdir(dirname(destPath), { recursive: true });
          await cp(scopedFullPath, destPath, { recursive: true, dereference: true });
          // Remove nested pnpm node_modules inside flattened package since dependencies are hoisted.
          await rm(join(destPath, 'node_modules'), { recursive: true, force: true });
        }
      } else {
        const stat = await lstat(fullPkgPath);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          continue;
        }
        const destPath = join(flatNodeModules, pkgEntry);
        await cp(fullPkgPath, destPath, { recursive: true, dereference: true });
        await rm(join(destPath, 'node_modules'), { recursive: true, force: true });
      }
    }
  }
}

await rm(rawNodeModules, { recursive: true, force: true });
await rename(flatNodeModules, rawNodeModules);

// Remove source/test folders from workspace packages inside node_modules/@retailos/*
const retailosModDir = join(rawNodeModules, '@retailos');
if (existsSync(retailosModDir)) {
  for (const pkgName of await readdir(retailosModDir)) {
    for (const trimDir of ['src', 'tests', 'tsconfig.tsbuildinfo', 'tsconfig.json', 'tsconfig.eslint.json']) {
      await rm(join(retailosModDir, pkgName, trimDir), { recursive: true, force: true });
    }
  }
}

// Never bundle live or test databases, tests, build configs, or duplicate web dist artifacts.
for (const unsafeEntry of [
  'data',
  'tests',
  'dist',
  '.turbo',
  '.playwright-results',
  'playwright-report',
  'test-results',
  'build.mjs',
  'playwright.config.mjs',
  'pnpm-lock.yaml',
]) {
  await rm(join(stageWebDir, unsafeEntry), { recursive: true, force: true });
}
if (!isPreviewDataResetBuild) {
  await rm(join(stageWebDir, 'dev-data-reset.mjs'), { force: true });
}
const rootEntries = await readdir(stageWebDir);
for (const entry of rootEntries) {
  if (entry.startsWith('.test-')) {
    await rm(join(stageWebDir, entry), { recursive: true, force: true });
  }
}

// Keep test fixtures, build traces, and source maps from production dependencies out of the installer.
const nonRuntimeDirectories = new Set([
  '.git',
  '.github',
  '.turbo',
  '__fixtures__',
  '__tests__',
  'coverage',
  'fixture',
  'fixtures',
  'playwright-report',
  'test',
  'test-results',
  'tests',
]);
let removedRuntimeDirectories = 0;
let removedRuntimeFiles = 0;

async function removeNonRuntimeArtifacts(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const targetPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (nonRuntimeDirectories.has(entry.name.toLowerCase())) {
        await rm(targetPath, { recursive: true, force: true });
        removedRuntimeDirectories += 1;
      } else {
        await removeNonRuntimeArtifacts(targetPath);
      }
      continue;
    }

    if (
      entry.isFile()
      && (
        /(?:^|[._-])(?:test|spec)(?:[._-]|$)/i.test(entry.name)
        || /(?:^|[._-])(?:fixture|fixtures|mock|mocks|sample|samples)(?:[._-]|$)/i.test(entry.name)
        || /\.(?:map|snap|tsbuildinfo|log|sqlite(?:-wal|-shm)?|sqlite3|db)$/i.test(entry.name)
        || /^tsconfig(?:\..+)?\.json$/i.test(entry.name)
      )
    ) {
      await rm(targetPath, { force: true });
      removedRuntimeFiles += 1;
    }
  }
}

await removeNonRuntimeArtifacts(stageWebDir);
console.log(
  `Removed ${removedRuntimeDirectories} development/test directories and ${removedRuntimeFiles} development/test files from the staged runtime.`,
);

if (isPreviewDataResetBuild) {
  const issuedAt = new Date();
  const expiresAt = new Date(issuedAt.getTime() + 7 * 24 * 60 * 60 * 1000);
  await writeFile(
    join(stageWebDir, 'preview-reset-mode.js'),
    [
      'export const PREVIEW_RESET_MODE = true;',
      'export const BETA_AUTO_LOGIN = true;',
      `export const BETA_BUILD_ISSUED_AT = ${JSON.stringify(issuedAt.toISOString())};`,
      `export const BETA_BUILD_EXPIRES_AT = ${JSON.stringify(expiresAt.toISOString())};`,
      '',
    ].join('\n'),
    'utf8',
  );
  console.warn(
    `[stage-web-runtime] Building explicit 7-day zero-login Beta preview (expires ${expiresAt.toISOString()}) with operational-data reset enabled.`,
  );
}

const argon2NativeDir = join(
  stageWebDir,
  'node_modules',
  '@node-rs',
  'argon2-win32-x64-msvc',
);
await mkdir(argon2NativeDir, { recursive: true });
for (const runtimeDll of ['vcruntime140.dll', 'vcruntime140_1.dll']) {
  await cp(
    join(desktopDir, 'build', 'vcredist', runtimeDll),
    join(argon2NativeDir, runtimeDll),
  );
}

const requiredPaths = [
  join(stageWebDir, 'server.mjs'),
  join(stageWebDir, 'excel-spreadsheet.mjs'),
  join(stageWebDir, 'public', 'index.html'),
  join(stageWebDir, 'public', 'app.js'),
  join(stageWebDir, 'public', 'carton-presets.mjs'),
  join(stageWebDir, 'public', 'support-config.mjs'),
  join(stageWebDir, 'public', 'styles.css'),
  join(
    stageWebDir,
    'node_modules',
    '@retailos',
    'infrastructure',
    'dist',
    'database',
    'migrator.js',
  ),
  join(
    stageWebDir,
    'node_modules',
    '@retailos',
    'infrastructure',
    'dist',
    'database',
    'migrations',
    '027_supplier_refunds.js',
  ),
  join(
    stageWebDir,
    'node_modules',
    '@retailos',
    'infrastructure',
    'dist',
    'database',
    'migrations',
    '028_system_licensing.js',
  ),
  join(
    stageWebDir,
    'node_modules',
    '@retailos',
    'infrastructure',
    'dist',
    'database',
    'migrations',
    '029_system_licensing_guard.js',
  ),
  join(stageWebDir, 'node_modules', '@retailos', 'application', 'dist', 'index.js'),
  join(stageWebDir, 'node_modules', '@retailos', 'core', 'dist', 'index.js'),
  join(stageWebDir, 'node_modules', '@retailos', 'shared', 'dist', 'index.js'),
  join(stageWebDir, 'node_modules', 'better-sqlite3', 'prebuilds', 'win32-x64.node'),
  join(stageWebDir, 'node_modules', '@node-rs', 'argon2', 'index.js'),
  join(
    stageWebDir,
    'node_modules',
    '@node-rs',
    'argon2-win32-x64-msvc',
    'argon2.win32-x64-msvc.node',
  ),
  join(argon2NativeDir, 'vcruntime140.dll'),
  join(argon2NativeDir, 'vcruntime140_1.dll'),
  join(stageWebDir, 'node_modules', 'kysely', 'package.json'),
  join(stageWebDir, 'node_modules', 'zod', 'package.json'),
];

for (const reqPath of requiredPaths) {
  if (!existsSync(reqPath)) {
    throw new Error(`Staged desktop web runtime is missing required artifact: ${reqPath}`);
  }
}

// Verify vendor keygen tools, test harnesses, and private keys are NEVER bundled into desktop stage/release.
if (
  existsSync(join(stageWebDir, 'tools')) ||
  existsSync(join(stageWebDir, 'vendor-keygen')) ||
  existsSync(join(stageWebDir, 'tests')) ||
  existsSync(join(stageWebDir, 'e2e-server-harness.mjs'))
) {
  throw new Error(
    'Security violation: vendor-keygen tools and test harnesses must never be staged.',
  );
}

async function assertNoPrivateKeysStaged(dirPath) {
  const entries = await readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      await assertNoPrivateKeysStaged(fullPath);
      continue;
    }
    const lowerName = entry.name.toLowerCase();
    if (
      lowerName.endsWith('private.pem') ||
      lowerName.includes('vendor-keygen') ||
      lowerName.includes('e2e-server-harness')
    ) {
      throw new Error(`Security violation: forbidden artifact staged at ${fullPath}`);
    }
    if (entry.name.endsWith('.pem') || entry.name.endsWith('.key')) {
      const content = await readFile(fullPath, 'utf8');
      if (content.includes('PRIVATE KEY')) {
        throw new Error(`Security violation: private key material detected in staged file ${fullPath}`);
      }
    }
  }
}

await assertNoPrivateKeysStaged(stageWebDir);

async function collectManifestTargetFiles(dirPath, baseDir = dirPath, acc = []) {
  const entries = await readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'integrity-manifest.json') {
      continue;
    }
    const fullPath = join(dirPath, entry.name);
    if (entry.name === 'node_modules') {
      if (dirPath === baseDir) {
        const retailosScopeDir = join(fullPath, '@retailos');
        if (existsSync(retailosScopeDir)) {
          await collectManifestTargetFiles(retailosScopeDir, baseDir, acc);
        }
      }
      continue;
    }
    if (entry.isDirectory()) {
      await collectManifestTargetFiles(fullPath, baseDir, acc);
      continue;
    }
    if (
      entry.name.endsWith('.mjs') ||
      entry.name.endsWith('.js') ||
      entry.name.endsWith('.html')
    ) {
      const rel = fullPath.slice(baseDir.length + 1).replace(/\\/g, '/');
      acc.push({ rel, fullPath });
    }
  }
  return acc;
}

const manifestPath = join(stageWebDir, 'integrity-manifest.json');
await rm(manifestPath, { force: true });
const privateKeyPath = join(workspaceDir, 'tools', 'vendor-keygen', 'keys', 'private.pem');
const requireSignedManifest = process.env.RETAILOS_REQUIRE_SIGNED_MANIFEST === '1';
if (existsSync(privateKeyPath)) {
  const targetFiles = await collectManifestTargetFiles(stageWebDir);
  targetFiles.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const files = {};
  for (const item of targetFiles) {
    const digest = createHash('sha256')
      .update(await readFile(item.fullPath))
      .digest('hex');
    files[item.rel] = digest;
  }
  const canonicalPayload = JSON.stringify({
    version: 1,
    algorithm: 'sha256',
    files,
  });
  const privateKeyPem = await readFile(privateKeyPath, 'utf8');
  const signature = sign(
    null,
    Buffer.from(`ROS-MANIFEST-V1:${canonicalPayload}`, 'utf8'),
    privateKeyPem,
  ).toString('base64url');
  await writeFile(
    manifestPath,
    `${JSON.stringify({ version: 1, algorithm: 'sha256', files, signature }, null, 2)}\n`,
    'utf8',
  );
  console.log(
    `Signed runtime integrity manifest (${Object.keys(files).length} files) at ${manifestPath}`,
  );
} else if (requireSignedManifest) {
  throw new Error(
    `Fatal: RETAILOS_REQUIRE_SIGNED_MANIFEST=1 requires vendor private key at ${privateKeyPath} to sign integrity-manifest.json`,
  );
} else {
  console.log(
    '[stage-web-runtime] Skipping integrity-manifest signing (local vendor private key not present).',
  );
}

console.log(`Staged standalone RetailOS desktop web runtime at ${stageWebDir}`);
