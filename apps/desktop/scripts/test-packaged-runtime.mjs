import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { cp, mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const desktopDir = dirname(scriptsDir);

export class ProcessEnumerationError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'ProcessEnumerationError';
  }
}

export function parseCliArg(flagName, argv = process.argv) {
  const index = argv.indexOf(flagName);
  if (index === -1 || index + 1 >= argv.length) {
    return null;
  }
  return argv[index + 1];
}

export function pathsEqual(candidatePath, otherPath, platform = process.platform) {
  if (typeof candidatePath !== 'string' || typeof otherPath !== 'string') {
    return false;
  }
  const a = candidatePath.trim();
  const b = otherPath.trim();
  if (!a || !b) {
    return false;
  }
  if (platform === 'win32') {
    return win32.resolve(a).toLowerCase() === win32.resolve(b).toLowerCase();
  }
  return resolve(a) === resolve(b);
}

export function isPathInsideOrEqual(candidatePath, baseDir, platform = process.platform) {
  if (platform === 'win32') {
    const resolvedCandidate = win32.resolve(candidatePath);
    const resolvedBase = win32.resolve(baseDir);
    const c = resolvedCandidate.toLowerCase();
    const b = resolvedBase.toLowerCase();
    return c === b || c.startsWith(`${b}${win32.sep}`);
  }
  const resolvedCandidate = resolve(candidatePath);
  const resolvedBase = resolve(baseDir);
  return resolvedCandidate === resolvedBase || resolvedCandidate.startsWith(`${resolvedBase}${sep}`);
}

export function isCompleteProcessIdentity(identity) {
  return Boolean(
    identity &&
      typeof identity === 'object' &&
      Number.isInteger(identity.pid) &&
      identity.pid > 0 &&
      typeof identity.executablePath === 'string' &&
      identity.executablePath.trim().length > 0 &&
      typeof identity.creationDate === 'string' &&
      identity.creationDate.trim().length > 0,
  );
}

export function isSameProcessIdentity(expected, actual, { platform = process.platform } = {}) {
  if (!isCompleteProcessIdentity(expected) || !isCompleteProcessIdentity(actual)) {
    return false;
  }
  if (expected.pid !== actual.pid) {
    return false;
  }
  if (!pathsEqual(expected.executablePath, actual.executablePath, platform)) {
    return false;
  }
  if (expected.creationDate.trim() !== actual.creationDate.trim()) {
    return false;
  }
  if (
    expected.parentPid !== null &&
    expected.parentPid !== undefined &&
    actual.parentPid !== null &&
    actual.parentPid !== undefined &&
    expected.parentPid !== actual.parentPid
  ) {
    return false;
  }
  return true;
}

export function formatProcessIdentity(identity) {
  if (!identity || typeof identity !== 'object') {
    return 'unknown-process';
  }
  const pid = Number.isInteger(identity.pid) ? String(identity.pid) : 'unknown-pid';
  const exe =
    typeof identity.executablePath === 'string' && identity.executablePath.trim()
      ? identity.executablePath.trim()
      : 'unknown-path';
  const created =
    typeof identity.creationDate === 'string' && identity.creationDate.trim()
      ? identity.creationDate.trim()
      : 'unknown-creation-date';
  const ppid =
    Number.isInteger(identity.parentPid) && identity.parentPid > 0
      ? String(identity.parentPid)
      : 'unknown-ppid';
  return `PID=${pid}, ExecutablePath="${exe}", CreationDate=${created}, ParentPID=${ppid}`;
}

export function sanitizeStartupDiagnostics(value) {
  return String(value ?? '')
    .replace(/(--electron-stdio-secret\s+)\S+/gi, '$1[REDACTED]')
    .replace(
      /(\b(?:passphrase|password|secret|token|dailyBackupSecret|watermarkSecret|recoveryKey)\b\s*["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi,
      '$1[REDACTED]',
    )
    .slice(-16_000);
}

async function readAsarIndex(asarPath) {
  const handle = await open(asarPath, 'r');
  try {
    const headerSizeBuf = Buffer.alloc(16);
    await handle.read(headerSizeBuf, 0, 16, 0);
    const jsonSize = headerSizeBuf.readUInt32LE(12);
    const jsonBuf = Buffer.alloc(jsonSize);
    await handle.read(jsonBuf, 0, jsonSize, 16);
    return JSON.parse(jsonBuf.toString('utf8'));
  } finally {
    await handle.close();
  }
}

function collectAsarPaths(node, prefix = '', acc = []) {
  const entries = node?.files ?? {};
  for (const [name, meta] of Object.entries(entries)) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (meta && typeof meta === 'object' && 'files' in meta) {
      acc.push(`${rel}/`);
      collectAsarPaths(meta, rel, acc);
    } else {
      acc.push(rel);
    }
  }
  return acc;
}

function defaultRunPowerShellProcessQuery(encodedCommand) {
  return spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
    maxBuffer: 32 * 1024 * 1024,
  });
}

const WIN32_PROCESS_QUERY_SCRIPT = [
  '$OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
  '[Console]::OutputEncoding = $OutputEncoding',
  "$ErrorActionPreference = 'Stop'",
  String.raw`$nativeSource = @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public sealed class RetailOsProcessRow {
  public uint ProcessId { get; set; }
  public uint ParentProcessId { get; set; }
  public string Name { get; set; }
  public string ExecutablePath { get; set; }
  public string CommandLine { get; set; }
  public string CreationDate { get; set; }
}

public static class RetailOsProcessSnapshot {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct ProcessEntry32 {
    public uint Size;
    public uint Usage;
    public uint ProcessId;
    public IntPtr DefaultHeapId;
    public uint ModuleId;
    public uint Threads;
    public uint ParentProcessId;
    public int BasePriority;
    public uint Flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string ExeFile;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct FileTime {
    public uint Low;
    public uint High;
    public long Value { get { return ((long)High << 32) | Low; } }
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct UnicodeString {
    public ushort Length;
    public ushort MaximumLength;
    public IntPtr Buffer;
  }

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);
  [DllImport("kernel32.dll", EntryPoint = "Process32FirstW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool Process32First(IntPtr snapshot, ref ProcessEntry32 entry);
  [DllImport("kernel32.dll", EntryPoint = "Process32NextW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool Process32Next(IntPtr snapshot, ref ProcessEntry32 entry);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint processId);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder path, ref uint size);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool GetProcessTimes(IntPtr process, out FileTime creation, out FileTime exit, out FileTime kernel, out FileTime user);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CloseHandle(IntPtr handle);
  [DllImport("ntdll.dll")]
  private static extern int NtQueryInformationProcess(IntPtr process, int informationClass, IntPtr information, uint informationLength, out uint returnLength);

  private static string ReadCommandLine(IntPtr process) {
    uint required = 0;
    NtQueryInformationProcess(process, 60, IntPtr.Zero, 0, out required);
    int headerSize = Marshal.SizeOf(typeof(UnicodeString));
    if (required < headerSize || required > 1048576) return null;
    IntPtr buffer = Marshal.AllocHGlobal((int)required);
    try {
      uint returned = 0;
      int status = NtQueryInformationProcess(process, 60, buffer, required, out returned);
      if (status < 0 || returned < headerSize) return null;
      UnicodeString value = (UnicodeString)Marshal.PtrToStructure(buffer, typeof(UnicodeString));
      long start = buffer.ToInt64();
      long text = value.Buffer.ToInt64();
      if (value.Length > value.MaximumLength || (value.Length & 1) != 0 || text < start || text + value.Length > start + returned) return null;
      return Marshal.PtrToStringUni(value.Buffer, value.Length / 2);
    } finally {
      Marshal.FreeHGlobal(buffer);
    }
  }

  private static void ReadIdentity(uint processId, RetailOsProcessRow row) {
    const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
    if (process == IntPtr.Zero) return;
    try {
      StringBuilder path = new StringBuilder(32768);
      uint pathSize = (uint)path.Capacity;
      if (QueryFullProcessImageName(process, 0, path, ref pathSize)) row.ExecutablePath = path.ToString();
      FileTime creation, exit, kernel, user;
      if (GetProcessTimes(process, out creation, out exit, out kernel, out user)) {
        row.CreationDate = DateTime.FromFileTimeUtc(creation.Value).ToString("o");
      }
      row.CommandLine = ReadCommandLine(process);
    } finally {
      CloseHandle(process);
    }
  }

  public static RetailOsProcessRow[] Read() {
    const uint TH32CS_SNAPPROCESS = 0x00000002;
    IntPtr snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snapshot == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error());
    var rows = new List<RetailOsProcessRow>();
    try {
      ProcessEntry32 entry = new ProcessEntry32();
      entry.Size = (uint)Marshal.SizeOf(typeof(ProcessEntry32));
      if (!Process32First(snapshot, ref entry)) throw new Win32Exception(Marshal.GetLastWin32Error());
      do {
        var row = new RetailOsProcessRow {
          ProcessId = entry.ProcessId,
          ParentProcessId = entry.ParentProcessId,
          Name = entry.ExeFile
        };
        ReadIdentity(entry.ProcessId, row);
        rows.Add(row);
        entry.Size = (uint)Marshal.SizeOf(typeof(ProcessEntry32));
      } while (Process32Next(snapshot, ref entry));
      int iterationError = Marshal.GetLastWin32Error();
      if (iterationError != 18) throw new Win32Exception(iterationError);
      if (rows.Count == 0) throw new InvalidOperationException("Windows process snapshot returned no entries");
      return rows.ToArray();
    } finally {
      CloseHandle(snapshot);
    }
  }
}
'@`,
  'Add-Type -TypeDefinition $nativeSource -ErrorAction Stop',
  '$rows = [RetailOsProcessSnapshot]::Read()',
  'ConvertTo-Json -InputObject $rows -Compress -Depth 3',
].join('; ');

const WIN32_PROCESS_QUERY_ENCODED = Buffer.from(WIN32_PROCESS_QUERY_SCRIPT, 'utf16le').toString('base64');

export function queryWindowsProcessTable({
  runCommand = defaultRunPowerShellProcessQuery,
  platform = process.platform,
} = {}) {
  if (platform !== 'win32') {
    throw new ProcessEnumerationError(
      `Windows process enumeration is unavailable on platform "${platform}"`,
    );
  }

  let res;
  try {
    res = runCommand(WIN32_PROCESS_QUERY_ENCODED);
  } catch (err) {
    throw new ProcessEnumerationError(
      `Failed to invoke Windows process query: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err instanceof Error ? err : undefined },
    );
  }

  if (!res || res.error) {
    const msg = res?.error ? res.error.message : 'missing spawnSync result';
    throw new ProcessEnumerationError(`Windows process query execution failed: ${msg}`, {
      cause: res?.error,
    });
  }

  if (res.status !== 0) {
    const stderrText = String(res.stderr ?? '').trim();
    throw new ProcessEnumerationError(
      `Windows process query exited with code ${String(res.status)}${stderrText ? `: ${stderrText}` : ''}`,
    );
  }

  const stdoutText = String(res.stdout ?? '').trim();
  if (!stdoutText) {
    throw new ProcessEnumerationError('Windows process query returned empty output');
  }

  let parsed;
  try {
    parsed = JSON.parse(stdoutText);
  } catch (err) {
    throw new ProcessEnumerationError(
      `Windows process query returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err instanceof Error ? err : undefined },
    );
  }

  if (!Array.isArray(parsed)) {
    throw new ProcessEnumerationError(
      'Windows process query returned non-array payload',
    );
  }

  if (parsed.length === 0) {
    throw new ProcessEnumerationError(
      'Windows process query returned 0 processes on a live host (treating empty process table as enumeration failure)',
    );
  }

  const table = new Map();
  for (const row of parsed) {
    if (!row || typeof row !== 'object') {
      continue;
    }
    const pid = Number(row.ProcessId);
    if (!Number.isInteger(pid) || pid <= 0) {
      continue;
    }
    const rawParent = row.ParentProcessId;
    const parentPid =
      rawParent !== null && rawParent !== undefined && Number.isInteger(Number(rawParent)) && Number(rawParent) > 0
        ? Number(rawParent)
        : null;
    table.set(pid, {
      pid,
      parentPid,
      name: typeof row.Name === 'string' ? row.Name : null,
      executablePath:
        typeof row.ExecutablePath === 'string' && row.ExecutablePath.trim()
          ? row.ExecutablePath.trim()
          : null,
      commandLine: typeof row.CommandLine === 'string' ? row.CommandLine : null,
      creationDate:
        typeof row.CreationDate === 'string' && row.CreationDate.trim()
          ? row.CreationDate.trim()
          : null,
    });
  }

  if (table.size === 0) {
    throw new ProcessEnumerationError(
      'Windows process query yielded no valid process entries',
    );
  }

  return table;
}

export function listRunningRetailOsPids({
  queryProcessTable,
  runCommand = defaultRunPowerShellProcessQuery,
  platform = process.platform,
} = {}) {
  try {
    const table = queryProcessTable
      ? queryProcessTable()
      : queryWindowsProcessTable({ runCommand, platform });
    const pids = [];
    for (const entry of table.values()) {
      if (typeof entry.name === 'string' && ['raff.exe', 'retailos.exe'].includes(entry.name.toLowerCase())) {
        pids.push(entry.pid);
      }
    }
    return { ok: true, pids };
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    return { ok: false, error };
  }
}

export function validateServerProcessOwnership(
  candidateIdentity,
  {
    expectedExePath,
    expectedParentPid = null,
    expectedServerScriptPath,
    preExistingPids = new Set(),
    spawnedMainIdentity = null,
    processTable = null,
    liveParentIdentity = undefined,
    platform = process.platform,
  },
) {
  if (!isCompleteProcessIdentity(candidateIdentity)) {
    return {
      valid: false,
      unverified: true,
      reason: `Incomplete server process identity (${formatProcessIdentity(candidateIdentity)})`,
    };
  }
  if (preExistingPids.has(candidateIdentity.pid)) {
    return {
      valid: false,
      unverified: false,
      reason: `PID ${candidateIdentity.pid} existed before this test started`,
    };
  }
  if (!pathsEqual(candidateIdentity.executablePath, expectedExePath, platform)) {
    return {
      valid: false,
      unverified: false,
      reason: `ExecutablePath mismatch for PID ${candidateIdentity.pid}: expected "${expectedExePath}", got "${candidateIdentity.executablePath}"`,
    };
  }

  let cmdMatches = false;
  const hasCommandLine =
    typeof candidateIdentity.commandLine === 'string' &&
    candidateIdentity.commandLine.trim().length > 0;
  if (hasCommandLine && expectedServerScriptPath) {
    const cmdText =
      platform === 'win32'
        ? candidateIdentity.commandLine.toLowerCase()
        : candidateIdentity.commandLine;
    const expectedScript =
      platform === 'win32'
        ? win32.resolve(expectedServerScriptPath).toLowerCase()
        : resolve(expectedServerScriptPath);
    cmdMatches =
      cmdText.includes('--electron-stdio-secret') && cmdText.includes(expectedScript);
  }

  if (!spawnedMainIdentity || !isCompleteProcessIdentity(spawnedMainIdentity)) {
    return {
      valid: false,
      parentUnverified: true,
      unverified: true,
      reason: `Ownership proof failed for PID ${candidateIdentity.pid}: recorded spawnedMainIdentity is missing or incomplete (${formatProcessIdentity(spawnedMainIdentity)})`,
    };
  }

  if (spawnedMainIdentity.creationDate) {
    const serverCreatedMs = Date.parse(candidateIdentity.creationDate);
    const mainCreatedMs = Date.parse(spawnedMainIdentity.creationDate);
    if (Number.isFinite(serverCreatedMs) && Number.isFinite(mainCreatedMs) && serverCreatedMs < mainCreatedMs - 1000) {
      return {
        valid: false,
        unverified: false,
        reason: `CreationDate ${candidateIdentity.creationDate} precedes spawned parent creation ${spawnedMainIdentity.creationDate}`,
      };
    }
  }

  const effectiveExpectedParentPid = spawnedMainIdentity.pid ?? expectedParentPid;
  let liveParent = null;
  if (liveParentIdentity !== undefined) {
    liveParent = liveParentIdentity;
  } else if (
    processTable &&
    Number.isInteger(effectiveExpectedParentPid) &&
    effectiveExpectedParentPid > 0
  ) {
    liveParent = processTable.get(effectiveExpectedParentPid) ?? null;
  }

  // Require a live, verified parent matching spawnedMainIdentity; NEVER let CommandLine bypass missing/reused parent.
  if (!liveParent) {
    return {
      valid: false,
      parentMissing: true,
      unverified: Boolean(
        candidateIdentity.parentPid === spawnedMainIdentity.pid || cmdMatches,
      ),
      reason: `Ownership proof failed for PID ${candidateIdentity.pid}: live parent PID ${spawnedMainIdentity.pid} is not running or process table was unavailable`,
    };
  }

  if (!isCompleteProcessIdentity(liveParent)) {
    return {
      valid: false,
      parentUnverified: true,
      unverified: true,
      reason: `Ownership proof failed for PID ${candidateIdentity.pid}: live parent PID ${spawnedMainIdentity.pid} has incomplete identity (${formatProcessIdentity(liveParent)})`,
    };
  }

  if (!isSameProcessIdentity(spawnedMainIdentity, liveParent, { platform })) {
    return {
      valid: false,
      parentPidReused: true,
      unverified: true,
      reason: `Ownership proof failed for PID ${candidateIdentity.pid}: parent PID ${spawnedMainIdentity.pid} was reused by another process (expected [${formatProcessIdentity(spawnedMainIdentity)}], actual [${formatProcessIdentity(liveParent)}])`,
    };
  }

  if (candidateIdentity.parentPid !== spawnedMainIdentity.pid) {
    return {
      valid: false,
      unverified: false,
      reason: `Ownership proof failed for PID ${candidateIdentity.pid}: ParentProcessId (${String(candidateIdentity.parentPid)}) does not match expected parent PID ${String(spawnedMainIdentity.pid)}`,
    };
  }

  if (hasCommandLine && expectedServerScriptPath && !cmdMatches) {
    return {
      valid: false,
      unverified: false,
      reason: `Ownership proof failed for PID ${candidateIdentity.pid}: CommandLine does not reference "${expectedServerScriptPath}" with --electron-stdio-secret`,
    };
  }

  return { valid: true, identity: candidateIdentity };
}

function findUnverifiedPotentialChildren(
  table,
  rootIdentity,
  rootStatus,
  { preExistingPids = new Set(), knownOwnedIdentities = new Map(), platform = process.platform } = {},
) {
  const rootCreatedMs =
    typeof rootIdentity?.creationDate === 'string' && rootIdentity.creationDate.trim()
      ? Date.parse(rootIdentity.creationDate)
      : Number.NaN;
  const statusLabel =
    rootStatus === 'ROOT_REUSED'
      ? 'reused'
      : rootStatus === 'ROOT_UNVERIFIED'
        ? 'unverified'
        : 'exited';

  const unverified = [];
  for (const entry of table.values()) {
    if (!entry || entry.parentPid !== rootIdentity.pid) {
      continue;
    }
    if (entry.pid === rootIdentity.pid || preExistingPids.has(entry.pid)) {
      continue;
    }
    const knownOwned = knownOwnedIdentities.get(entry.pid);
    if (knownOwned && isSameProcessIdentity(knownOwned, entry, { platform })) {
      continue;
    }
    if (typeof entry.creationDate === 'string' && entry.creationDate.trim()) {
      const entryCreatedMs = Date.parse(entry.creationDate);
      if (
        Number.isFinite(rootCreatedMs) &&
        Number.isFinite(entryCreatedMs) &&
        entryCreatedMs < rootCreatedMs - 1000
      ) {
        continue;
      }
    }
    unverified.push({
      identity: entry,
      parentPid: rootIdentity.pid,
      depth: 1,
      reason: `Potential descendant PID ${entry.pid} has ParentProcessId=${rootIdentity.pid} matching ${statusLabel} root PID; cannot verify test ownership (${formatProcessIdentity(entry)})`,
    });
  }
  return unverified;
}

export function collectProcessTreeIdentities(
  rootIdentity,
  {
    queryProcessTable = () => queryWindowsProcessTable(),
    preExistingPids = new Set(),
    knownOwnedIdentities = new Map(),
    platform = process.platform,
  } = {},
) {
  if (!isCompleteProcessIdentity(rootIdentity)) {
    throw new ProcessEnumerationError(
      `Cannot collect process tree without complete root identity (${formatProcessIdentity(rootIdentity)})`,
    );
  }

  const table = queryProcessTable();
  const liveRoot = table.get(rootIdentity.pid);

  // Never walk children from an unverified, exited, or reused Root PID.
  if (!liveRoot) {
    return {
      rootStatus: 'ROOT_EXITED',
      identities: new Map(),
      depths: new Map(),
      unverifiedDescendants: findUnverifiedPotentialChildren(
        table,
        rootIdentity,
        'ROOT_EXITED',
        { preExistingPids, knownOwnedIdentities, platform },
      ),
    };
  }

  if (!isCompleteProcessIdentity(liveRoot)) {
    return {
      rootStatus: 'ROOT_UNVERIFIED',
      identities: new Map(),
      depths: new Map(),
      unverifiedDescendants: [
        {
          identity: liveRoot,
          parentPid: rootIdentity.parentPid ?? null,
          depth: 0,
          reason: `Live root PID ${rootIdentity.pid} has incomplete identity (${formatProcessIdentity(liveRoot)})`,
        },
        ...findUnverifiedPotentialChildren(table, rootIdentity, 'ROOT_UNVERIFIED', {
          preExistingPids,
          knownOwnedIdentities,
          platform,
        }),
      ],
    };
  }

  if (!isSameProcessIdentity(rootIdentity, liveRoot, { platform })) {
    return {
      rootStatus: 'ROOT_REUSED',
      actualRoot: liveRoot,
      identities: new Map(),
      depths: new Map(),
      unverifiedDescendants: findUnverifiedPotentialChildren(
        table,
        rootIdentity,
        'ROOT_REUSED',
        { preExistingPids, knownOwnedIdentities, platform },
      ),
    };
  }

  const childrenByParent = new Map();
  for (const entry of table.values()) {
    if (entry.parentPid !== null && entry.parentPid !== undefined) {
      if (!childrenByParent.has(entry.parentPid)) {
        childrenByParent.set(entry.parentPid, []);
      }
      childrenByParent.get(entry.parentPid).push(entry);
    }
  }

  const identities = new Map([[liveRoot.pid, liveRoot]]);
  const depths = new Map([[liveRoot.pid, 0]]);
  const unverifiedDescendants = [];

  const queue = [{ pid: liveRoot.pid, creationDate: liveRoot.creationDate, depth: 0 }];
  const visited = new Set([liveRoot.pid]);

  while (queue.length > 0) {
    const current = queue.shift();
    const currentCreatedMs = Date.parse(current.creationDate);
    for (const childEntry of childrenByParent.get(current.pid) ?? []) {
      if (visited.has(childEntry.pid) || preExistingPids.has(childEntry.pid)) {
        continue;
      }
      visited.add(childEntry.pid);

      if (typeof childEntry.creationDate === 'string' && childEntry.creationDate.trim()) {
        const childCreatedMs = Date.parse(childEntry.creationDate);
        if (
          Number.isFinite(currentCreatedMs) &&
          Number.isFinite(childCreatedMs) &&
          childCreatedMs < currentCreatedMs - 1000
        ) {
          continue;
        }
      }

      if (!isCompleteProcessIdentity(childEntry)) {
        unverifiedDescendants.push({
          identity: childEntry,
          parentPid: current.pid,
          depth: current.depth + 1,
          reason: `Descendant PID ${childEntry.pid} (parent PID ${current.pid}) has incomplete identity (${formatProcessIdentity(childEntry)})`,
        });
        continue;
      }

      identities.set(childEntry.pid, childEntry);
      depths.set(childEntry.pid, current.depth + 1);
      queue.push({
        pid: childEntry.pid,
        creationDate: childEntry.creationDate,
        depth: current.depth + 1,
      });
    }
  }

  return {
    rootStatus: 'LIVE_VERIFIED',
    identities,
    depths,
    unverifiedDescendants,
  };
}

function defaultKillSinglePid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/PID', String(pid), '/F'], { windowsHide: true });
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Ignore if already exited.
  }
}

export function terminateVerifiedProcess(
  expectedIdentity,
  {
    queryProcessTable = () => queryWindowsProcessTable(),
    killSinglePid = defaultKillSinglePid,
    preExistingPids = new Set(),
    platform = process.platform,
  } = {},
) {
  const pid = expectedIdentity?.pid;
  if (Number.isInteger(pid) && preExistingPids.has(pid)) {
    return {
      status: 'REFUSED_PREEXISTING',
      pid,
      reason: `Refused to terminate PID ${pid} because it existed prior to this test`,
    };
  }
  if (!isCompleteProcessIdentity(expectedIdentity)) {
    return {
      status: 'VERIFICATION_FAILED',
      pid: Number.isInteger(pid) ? pid : null,
      reason: `Cannot terminate process with incomplete recorded identity (${formatProcessIdentity(expectedIdentity)})`,
    };
  }

  let table;
  try {
    table = queryProcessTable();
  } catch (err) {
    return {
      status: 'VERIFICATION_FAILED',
      pid: expectedIdentity.pid,
      reason: `Cannot re-verify PID ${expectedIdentity.pid} before termination: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const live = table.get(expectedIdentity.pid);
  if (!live) {
    return { status: 'ALREADY_EXITED', pid: expectedIdentity.pid };
  }

  if (!isCompleteProcessIdentity(live)) {
    return {
      status: 'VERIFICATION_FAILED',
      pid: expectedIdentity.pid,
      reason: `Live process record for PID ${expectedIdentity.pid} lacks verifiable ExecutablePath/CreationDate (${formatProcessIdentity(live)})`,
    };
  }

  if (!isSameProcessIdentity(expectedIdentity, live, { platform })) {
    return {
      status: 'IDENTITY_MISMATCH',
      pid: expectedIdentity.pid,
      expected: expectedIdentity,
      actual: live,
      reason: `Refused to terminate PID ${expectedIdentity.pid}: identity mismatch (expected [${formatProcessIdentity(expectedIdentity)}], actual [${formatProcessIdentity(live)}])`,
    };
  }

  killSinglePid(expectedIdentity.pid);
  return { status: 'TERMINATED', pid: expectedIdentity.pid };
}

export async function waitForVerifiedProcessesExit(
  expectedIdentities,
  {
    queryProcessTable = () => queryWindowsProcessTable(),
    timeoutMs = 10_000,
    pollIntervalMs = 150,
    platform = process.platform,
  } = {},
) {
  const deduped = new Map();
  const invalidExpected = [];
  for (const identity of expectedIdentities) {
    if (!isCompleteProcessIdentity(identity)) {
      invalidExpected.push({
        identity,
        reason: `Incomplete recorded identity (${formatProcessIdentity(identity)})`,
      });
      continue;
    }
    deduped.set(identity.pid, identity);
  }

  if (deduped.size === 0) {
    return { stillRunning: [], unverified: invalidExpected, reusedPids: [] };
  }

  const deadline = Date.now() + timeoutMs;
  let lastSnapshot = null;

  while (true) {
    let table = null;
    let queryErr = null;
    try {
      table = queryProcessTable();
    } catch (err) {
      queryErr = err instanceof Error ? err : new Error(String(err));
    }

    if (table) {
      const stillRunning = [];
      const unverified = [...invalidExpected];
      const reusedPids = [];

      for (const expected of deduped.values()) {
        const live = table.get(expected.pid);
        if (!live) {
          continue;
        }
        if (!isCompleteProcessIdentity(live)) {
          unverified.push({
            identity: expected,
            reason: `Live process record for PID ${expected.pid} cannot be verified (${formatProcessIdentity(live)})`,
          });
          continue;
        }
        if (!isSameProcessIdentity(expected, live, { platform })) {
          reusedPids.push({
            pid: expected.pid,
            expected,
            actual: live,
          });
          continue;
        }
        stillRunning.push(live);
      }

      lastSnapshot = { stillRunning, unverified, reusedPids };
      if (stillRunning.length === 0 && unverified.length === 0) {
        return lastSnapshot;
      }
    } else if (Date.now() >= deadline) {
      return {
        stillRunning: [],
        unverified: [
          ...invalidExpected,
          ...Array.from(deduped.values()).map((identity) => ({
            identity,
            reason: `Failed to verify exit of PID ${identity.pid}: ${queryErr?.message ?? 'enumeration failed'}`,
          })),
        ],
        reusedPids: [],
      };
    }

    if (Date.now() >= deadline) {
      return (
        lastSnapshot ?? {
          stillRunning: [],
          unverified: [
            ...invalidExpected,
            ...Array.from(deduped.values()).map((identity) => ({
              identity,
              reason: `Timed out before verifying exit of PID ${identity.pid}`,
            })),
          ],
          reusedPids: [],
        }
      );
    }

    await new Promise((resolvePromise) => setTimeout(resolvePromise, pollIntervalMs));
  }
}

export async function removeDirWithRetries(dirPath, { maxAttempts = 10, delayMs = 300 } = {}) {
  if (!dirPath || !existsSync(dirPath)) {
    return;
  }
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await rm(dirPath, { recursive: true, force: true });
      if (!existsSync(dirPath)) {
        return;
      }
      lastError = new Error(`Directory still exists after rm attempt ${attempt}: ${dirPath}`);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
    if (attempt < maxAttempts) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, delayMs));
    }
  }
  throw new Error(
    `Failed to delete temporary test directory "${dirPath}" after ${maxAttempts} attempts: ${lastError?.message ?? 'unknown error'}`,
    { cause: lastError ?? undefined },
  );
}

export function resolveRealPathBestEffort(
  targetPath,
  { realpathFn = realpathSync, existsFn = existsSync } = {},
) {
  const abs = resolve(targetPath);
  if (existsFn(abs)) {
    return realpathFn(abs);
  }
  const tailSegments = [];
  let current = abs;
  while (!existsFn(current)) {
    const parent = dirname(current);
    if (parent === current) {
      return abs;
    }
    tailSegments.push(current.slice(parent.length).replace(/^[\\/]+/, ''));
    current = parent;
  }
  const realBase = realpathFn(current);
  return tailSegments.length > 0 ? join(realBase, ...tailSegments.reverse()) : realBase;
}

export function assertSafeTestEnvironment(
  explicitExe,
  tempUserDataDir,
  {
    listRunningPids = () => listRunningRetailOsPids(),
    platform = process.platform,
    protectedInstallDirs: customProtectedInstallDirs,
    realpathFn = realpathSync,
    existsFn = existsSync,
  } = {},
) {
  const runningCheck = listRunningPids();
  if (!runningCheck || runningCheck.ok !== true) {
    const errDetail = runningCheck?.error
      ? runningCheck.error.message
      : 'unknown enumeration failure';
    throw new Error(
      `Refusing to run test-packaged-runtime (fail-closed): unable to verify whether RetailOS.exe is already running (${errDetail})`,
      { cause: runningCheck?.error },
    );
  }

  const preExistingPids = new Set(runningCheck.pids);
  if (preExistingPids.size > 0) {
    throw new Error(
      `Refusing to run test-packaged-runtime while RetailOS.exe is already running (PIDs: ${Array.from(preExistingPids).join(', ')}). Close existing instances first to avoid affecting a live session.`,
    );
  }

  const systemTmp = resolve(tmpdir());
  const realTmp = resolveRealPathBestEffort(systemTmp, { realpathFn, existsFn });
  const resolvedUserDataDir = resolve(tempUserDataDir);
  const realUserDataDir = resolveRealPathBestEffort(resolvedUserDataDir, { realpathFn, existsFn });

  assert.ok(
    isPathInsideOrEqual(resolvedUserDataDir, systemTmp, platform) &&
      !pathsEqual(resolvedUserDataDir, systemTmp, platform) &&
      isPathInsideOrEqual(realUserDataDir, realTmp, platform) &&
      !pathsEqual(realUserDataDir, realTmp, platform),
    `Unsafe test userDataDir outside system temp: ${tempUserDataDir}`,
  );
  if (process.env.APPDATA) {
    const logicalAppData = resolve(process.env.APPDATA);
    const realAppData = resolveRealPathBestEffort(logicalAppData, { realpathFn, existsFn });
    assert.equal(
      isPathInsideOrEqual(resolvedUserDataDir, logicalAppData, platform) ||
        isPathInsideOrEqual(realUserDataDir, logicalAppData, platform) ||
        isPathInsideOrEqual(realUserDataDir, realAppData, platform),
      false,
      `Refusing to run with userDataDir inside live APPDATA: ${tempUserDataDir}`,
    );
  }

  if (explicitExe) {
    const resolvedExe = resolve(explicitExe);
    const rawProtectedInstallDirs = Array.isArray(customProtectedInstallDirs)
      ? [...customProtectedInstallDirs]
      : [];

    if (!Array.isArray(customProtectedInstallDirs)) {
      if (process.env.LOCALAPPDATA) {
        rawProtectedInstallDirs.push(join(process.env.LOCALAPPDATA, 'Programs', 'Raff'));
        rawProtectedInstallDirs.push(join(process.env.LOCALAPPDATA, 'Raff'));
        rawProtectedInstallDirs.push(join(process.env.LOCALAPPDATA, 'Programs', 'RetailOS'));
        rawProtectedInstallDirs.push(join(process.env.LOCALAPPDATA, 'RetailOS'));
      }
      if (process.env.ProgramFiles) {
        rawProtectedInstallDirs.push(join(process.env.ProgramFiles, 'Raff'));
        rawProtectedInstallDirs.push(join(process.env.ProgramFiles, 'RetailOS'));
      }
      if (process.env['ProgramFiles(x86)']) {
        rawProtectedInstallDirs.push(join(process.env['ProgramFiles(x86)'], 'Raff'));
        rawProtectedInstallDirs.push(join(process.env['ProgramFiles(x86)'], 'RetailOS'));
      }
      if (process.env.APPDATA) {
        rawProtectedInstallDirs.push(process.env.APPDATA);
      }
    }

    const protectedTargets = [];
    for (const protectedDir of rawProtectedInstallDirs) {
      if (typeof protectedDir !== 'string' || !protectedDir.trim()) {
        continue;
      }
      const logicalProtected = resolve(protectedDir);
      const realProtected = resolveRealPathBestEffort(logicalProtected, { realpathFn, existsFn });
      protectedTargets.push(logicalProtected);
      if (!pathsEqual(logicalProtected, realProtected, platform)) {
        protectedTargets.push(realProtected);
      }
    }

    for (const protectedTarget of protectedTargets) {
      if (isPathInsideOrEqual(resolvedExe, protectedTarget, platform)) {
        throw new Error(
          `Refusing to target a live RetailOS installation path via --exe: ${resolvedExe}. Use a temporary isolated install directory inside temp instead.`,
        );
      }
    }

    if (!existsFn(resolvedExe)) {
      throw new Error(`Specified --exe path does not exist: ${resolvedExe}`);
    }

    // Resolve symlinks and Windows junctions fail-closed before running or cleaning target files.
    const realExe = realpathFn(resolvedExe);
    const realExeDir = realpathFn(dirname(resolvedExe));

    for (const protectedTarget of protectedTargets) {
      if (
        isPathInsideOrEqual(realExe, protectedTarget, platform) ||
        isPathInsideOrEqual(realExeDir, protectedTarget, platform)
      ) {
        throw new Error(
          `Refusing to target a live RetailOS installation path via --exe Symlink/Junction: logical="${resolvedExe}", real="${realExe}" resolves inside protected path "${protectedTarget}".`,
        );
      }
    }
  }

  return preExistingPids;
}

function pushUnverifiedBlocker(unverifiedOwned, entry) {
  const pid = entry?.identity?.pid ?? null;
  const reason = entry?.reason ?? '';
  if (
    !unverifiedOwned.some(
      (existing) => (existing?.identity?.pid ?? null) === pid && existing?.reason === reason,
    )
  ) {
    unverifiedOwned.push(entry);
  }
}

export async function cleanupPackagedTestRun({
  ownedProcesses,
  spawnedMainIdentity = null,
  trackedServerIdentity = null,
  unverifiedMainPid = null,
  extraUnverified = [],
  controlFilePath = null,
  expectedExePath,
  expectedServerScriptPath,
  preExistingPids = new Set(),
  tempSandbox,
  primaryError = null,
  queryProcessTable = () => queryWindowsProcessTable(),
  killSinglePid = defaultKillSinglePid,
  removeDir = removeDirWithRetries,
  waitTimeoutMs = 10_000,
  pollIntervalMs = 150,
  platform = process.platform,
}) {
  const cleanupErrors = [];
  const unverifiedOwned = [];
  for (const extra of extraUnverified) {
    pushUnverifiedBlocker(unverifiedOwned, extra);
  }
  const remainingOwned = [];
  const reusedPids = [];

  if (
    trackedServerIdentity &&
    isCompleteProcessIdentity(trackedServerIdentity) &&
    !preExistingPids.has(trackedServerIdentity.pid) &&
    !ownedProcesses.has(trackedServerIdentity.pid)
  ) {
    ownedProcesses.set(trackedServerIdentity.pid, {
      identity: trackedServerIdentity,
      depth: 1,
    });
  }

  if (unverifiedMainPid !== null && !ownedProcesses.has(unverifiedMainPid)) {
    pushUnverifiedBlocker(unverifiedOwned, {
      identity: {
        pid: unverifiedMainPid,
        executablePath: expectedExePath,
        creationDate: null,
        parentPid: null,
      },
      reason: `Spawned main process PID ${unverifiedMainPid} could not be identity-verified at launch`,
    });
  }

  if (controlFilePath && existsSync(controlFilePath)) {
    try {
      const controlRaw = JSON.parse(await readFile(controlFilePath, 'utf8'));
      const candidatePid = controlRaw?.pid;
      if (
        typeof candidatePid === 'number' &&
        Number.isInteger(candidatePid) &&
        candidatePid > 0 &&
        !ownedProcesses.has(candidatePid)
      ) {
        if (preExistingPids.has(candidatePid)) {
          // Do not claim or terminate a pre-existing process
        } else {
          try {
            const table = queryProcessTable();
            const liveCandidate = table.get(candidatePid);
            if (liveCandidate) {
              const ownership = validateServerProcessOwnership(liveCandidate, {
                expectedExePath,
                expectedParentPid: spawnedMainIdentity?.pid ?? null,
                expectedServerScriptPath,
                preExistingPids,
                spawnedMainIdentity,
                processTable: table,
                platform,
              });
              if (ownership.valid) {
                ownedProcesses.set(candidatePid, { identity: ownership.identity, depth: 1 });
              } else if (!isCompleteProcessIdentity(liveCandidate) || ownership.unverified) {
                pushUnverifiedBlocker(unverifiedOwned, {
                  identity: liveCandidate,
                  reason: ownership.reason,
                });
                if (ownership.parentPidReused) {
                  reusedPids.push({
                    pid: candidatePid,
                    expected: {
                      pid: candidatePid,
                      executablePath: expectedExePath,
                      creationDate: 'owned-server',
                    },
                    actual: liveCandidate,
                    reason: ownership.reason,
                  });
                }
              } else {
                reusedPids.push({
                  pid: candidatePid,
                  expected: {
                    pid: candidatePid,
                    executablePath: expectedExePath,
                    creationDate: 'owned-server',
                  },
                  actual: liveCandidate,
                  reason: ownership.reason,
                });
              }
            }
          } catch (enumErr) {
            pushUnverifiedBlocker(unverifiedOwned, {
              identity: {
                pid: candidatePid,
                executablePath: expectedExePath,
                creationDate: null,
                parentPid: spawnedMainIdentity?.pid ?? null,
              },
              reason: `Unable to verify control-file PID ${candidatePid} via the Windows process query: ${enumErr instanceof Error ? enumErr.message : String(enumErr)}`,
            });
          }
        }
      }
    } catch {
      // Control file may be truncated on abrupt failure
    }
  }

  // Build verified roots to traverse (including independently verified server processes even if main exited).
  const verifiedRoots = new Map();
  if (spawnedMainIdentity && isCompleteProcessIdentity(spawnedMainIdentity)) {
    verifiedRoots.set(spawnedMainIdentity.pid, { identity: spawnedMainIdentity, depth: 0 });
  }
  if (
    trackedServerIdentity &&
    isCompleteProcessIdentity(trackedServerIdentity) &&
    !preExistingPids.has(trackedServerIdentity.pid)
  ) {
    verifiedRoots.set(trackedServerIdentity.pid, { identity: trackedServerIdentity, depth: 1 });
  }
  for (const [pid, record] of ownedProcesses.entries()) {
    if (!verifiedRoots.has(pid) && isCompleteProcessIdentity(record.identity) && !preExistingPids.has(pid)) {
      verifiedRoots.set(pid, record);
    }
  }

  const knownOwnedIdentities = new Map();
  for (const [pid, record] of verifiedRoots.entries()) {
    knownOwnedIdentities.set(pid, record.identity);
  }
  for (const [pid, record] of ownedProcesses.entries()) {
    if (
      !knownOwnedIdentities.has(pid) &&
      isCompleteProcessIdentity(record.identity) &&
      !preExistingPids.has(pid)
    ) {
      knownOwnedIdentities.set(pid, record.identity);
    }
  }

  for (const rootRecord of verifiedRoots.values()) {
    try {
      const tree = collectProcessTreeIdentities(rootRecord.identity, {
        queryProcessTable,
        preExistingPids,
        knownOwnedIdentities,
        platform,
      });

      if (tree.unverifiedDescendants.length > 0) {
        for (const unverified of tree.unverifiedDescendants) {
          pushUnverifiedBlocker(unverifiedOwned, unverified);
        }
      }

      if (tree.rootStatus === 'ROOT_REUSED') {
        if (!reusedPids.some((r) => r.pid === rootRecord.identity.pid)) {
          reusedPids.push({
            pid: rootRecord.identity.pid,
            expected: rootRecord.identity,
            actual: tree.actualRoot,
            reason: `Root PID ${rootRecord.identity.pid} was reused by another process; skipped tree traversal`,
          });
        }
        continue;
      }

      if (tree.rootStatus === 'LIVE_VERIFIED') {
        for (const [pid, identity] of tree.identities.entries()) {
          if (!preExistingPids.has(pid) && !ownedProcesses.has(pid)) {
            ownedProcesses.set(pid, {
              identity,
              depth: rootRecord.depth + (tree.depths.get(pid) ?? 0),
            });
          }
          knownOwnedIdentities.set(pid, identity);
        }
      }
    } catch (treeErr) {
      pushUnverifiedBlocker(unverifiedOwned, {
        identity: rootRecord.identity,
        reason: `Failed to enumerate process tree for cleanup: ${treeErr instanceof Error ? treeErr.message : String(treeErr)}`,
      });
    }
  }

  const orderedOwned = Array.from(ownedProcesses.values()).sort((a, b) => b.depth - a.depth);
  for (const record of orderedOwned) {
    const termResult = terminateVerifiedProcess(record.identity, {
      queryProcessTable,
      killSinglePid,
      preExistingPids,
      platform,
    });
    if (termResult.status === 'VERIFICATION_FAILED') {
      pushUnverifiedBlocker(unverifiedOwned, {
        identity: record.identity,
        reason: termResult.reason,
      });
    } else if (termResult.status === 'IDENTITY_MISMATCH') {
      reusedPids.push({
        pid: termResult.pid,
        expected: termResult.expected,
        actual: termResult.actual,
        reason: termResult.reason,
      });
    } else if (termResult.status === 'REFUSED_PREEXISTING') {
      cleanupErrors.push(termResult.reason);
    }
  }

  const waitTargets = orderedOwned
    .filter(
      (record) =>
        !reusedPids.some((reused) => reused.pid === record.identity.pid) &&
        !unverifiedOwned.some((u) => u.identity?.pid === record.identity.pid),
    )
    .map((record) => record.identity);

  if (waitTargets.length > 0) {
    const waitResult = await waitForVerifiedProcessesExit(waitTargets, {
      queryProcessTable,
      timeoutMs: waitTimeoutMs,
      pollIntervalMs,
      platform,
    });
    for (const live of waitResult.stillRunning) {
      remainingOwned.push({
        identity: live,
        reason: `Process still running after ${waitTimeoutMs}ms termination wait timeout`,
      });
    }
    for (const u of waitResult.unverified) {
      pushUnverifiedBlocker(unverifiedOwned, u);
    }
    for (const reused of waitResult.reusedPids) {
      reusedPids.push(reused);
    }
  }

  const blockers = [...remainingOwned, ...unverifiedOwned];
  if (blockers.length > 0) {
    const blockerDetails = blockers
      .map(
        (b) =>
          `[${formatProcessIdentity(b.identity)} -> Reason: ${b.reason}]`,
      )
      .join('; ');
    cleanupErrors.push(
      `Preserving temporary sandbox "${tempSandbox}" because ${blockers.length} test-owned or unverified process(es) remain or could not be verified: ${blockerDetails}. Manual cleanup: verify PID(s) and ExecutablePath above before closing manually, then delete "${tempSandbox}".`,
    );
  } else if (tempSandbox) {
    try {
      await removeDir(tempSandbox, { maxAttempts: 10, delayMs: 300 });
    } catch (cleanupDirError) {
      cleanupErrors.push(
        cleanupDirError instanceof Error ? cleanupDirError.message : String(cleanupDirError),
      );
    }
  }

  if (cleanupErrors.length > 0) {
    const cleanupError = new Error(`Packaged runtime cleanup failed: ${cleanupErrors.join(' | ')}`);
    if (primaryError) {
      throw new AggregateError(
        [primaryError, cleanupError],
        `${primaryError.message}\nAdditionally, ${cleanupError.message}`,
      );
    }
    throw cleanupError;
  }

  return {
    cleanedSandbox: Boolean(tempSandbox),
    reusedPids,
  };
}

export async function captureSpawnedMainIdentity(
  pid,
  expectedExePath,
  {
    queryProcessTable = () => queryWindowsProcessTable(),
    timeoutMs = 3_000,
    platform = process.platform,
  } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const table = queryProcessTable();
      const rec = table.get(pid);
      if (rec) {
        if (!isCompleteProcessIdentity(rec)) {
          throw new ProcessEnumerationError(
            `Spawned main process PID ${pid} returned incomplete identity (${formatProcessIdentity(rec)})`,
          );
        }
        if (!pathsEqual(rec.executablePath, expectedExePath, platform)) {
          throw new ProcessEnumerationError(
            `Spawned main process PID ${pid} executable mismatch: expected "${expectedExePath}", got "${rec.executablePath}"`,
          );
        }
        return rec;
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (!(lastError instanceof ProcessEnumerationError)) {
        throw lastError;
      }
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  throw new ProcessEnumerationError(
    `Unable to capture verifiable process identity for spawned PID ${pid} within ${timeoutMs}ms${lastError ? `: ${lastError.message}` : ''}`,
    { cause: lastError ?? undefined },
  );
}

export async function runPackagedRuntimeTest({ argv = process.argv } = {}) {
  const explicitExe = parseCliArg('--exe', argv);
  const unpackedSourceDir = join(desktopDir, 'release', 'win-unpacked');
  const tempSandbox = await mkdtemp(join(tmpdir(), 'retailos-packaged-smoke-'));
  const tempUserDataDir = join(tempSandbox, 'userData');
  const controlFilePath = join(tempUserDataDir, 'data', '.retailos-control.json');
  const desktopLogPath = join(tempUserDataDir, 'data', 'desktop.log');

  let preExistingPids = new Set();
  let child = null;
  let childStderrTail = '';
  let spawnedMainIdentity = null;
  let trackedServerIdentity = null;
  let unverifiedMainPid = null;
  const unverifiedDuringRun = [];
  let targetExePath = join(unpackedSourceDir, 'Raff.exe');
  let expectedServerScriptPath = join(unpackedSourceDir, 'resources', 'web', 'server.mjs');
  const ownedProcesses = new Map();
  let primaryError = null;
  let controlData = null;
  let earlyExitError = null;

  const describeEarlyExit = async () => {
    const logContent = existsSync(desktopLogPath) ? await readFile(desktopLogPath, 'utf8') : '';
    const stderrContent = sanitizeStartupDiagnostics(childStderrTail);
    const safeLogContent = sanitizeStartupDiagnostics(logContent);
    return [
      earlyExitError?.message ?? `Raff.exe exited prematurely (code=${String(child?.exitCode)}, signal=${String(child?.signalCode)})`,
      stderrContent && `Electron stderr:\n${stderrContent}`,
      safeLogContent,
    ]
      .filter(Boolean)
      .join('\n');
  };

  try {
    preExistingPids = assertSafeTestEnvironment(explicitExe, tempUserDataDir);

    let targetAppDir;
    let copiedOutOfRepo = false;

    if (explicitExe) {
      targetExePath = realpathSync(resolve(explicitExe));
      targetAppDir = dirname(targetExePath);
    } else {
      assert.ok(
        existsSync(join(unpackedSourceDir, 'Raff.exe')),
        `Packaged executable not found at ${join(unpackedSourceDir, 'Raff.exe')}. Run desktop packaging first.`,
      );
      targetAppDir = join(tempSandbox, 'app');
      await cp(unpackedSourceDir, targetAppDir, { recursive: true, dereference: true });
      targetExePath = join(targetAppDir, 'Raff.exe');
      copiedOutOfRepo = true;
    }

    expectedServerScriptPath = join(targetAppDir, 'resources', 'web', 'server.mjs');

    const asarPath = join(targetAppDir, 'resources', 'app.asar');
    assert.ok(existsSync(asarPath), `Missing app.asar at ${asarPath}`);

    const asarHeader = await readAsarIndex(asarPath);
    const asarEntries = collectAsarPaths(asarHeader);
    for (const expectedEntry of [
      'package.json',
      'dist/main.js',
      'dist/runtime.js',
      'dist/license-public-key.generated.js',
      'dist/preload.cjs',
    ]) {
      assert.ok(
        asarEntries.includes(expectedEntry),
        `app.asar missing required entry "${expectedEntry}". Found: ${asarEntries.join(', ')}`,
      );
    }
    const forbiddenAsarEntries = asarEntries.filter(
      (entry) =>
        entry.includes('node_modules') ||
        entry.includes('@retailos') ||
        entry.includes('better-sqlite3'),
    );
    assert.deepEqual(
      forbiddenAsarEntries,
      [],
      `app.asar must NOT contain node_modules or backend packages: ${forbiddenAsarEntries.join(', ')}`,
    );

    const webResourcesDir = join(targetAppDir, 'resources', 'web');
    assert.ok(existsSync(expectedServerScriptPath), 'Missing resources/web/server.mjs');
    assert.ok(
      existsSync(join(webResourcesDir, 'integrity-manifest.json')),
      'Missing resources/web/integrity-manifest.json',
    );
    assert.ok(
      existsSync(join(webResourcesDir, 'node_modules', '@retailos', 'infrastructure', 'dist', 'index.js')),
      'Missing resources/web/node_modules/@retailos/infrastructure',
    );

    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    env.NODE_ENV = 'production';
    env.RETAILOS_DESKTOP_USER_DATA_DIR = tempUserDataDir;
    env.RETAILOS_DESKTOP_LOG = '1';

    child = spawn(targetExePath, [], {
      cwd: targetAppDir,
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    child.stderr?.on('data', (chunk) => {
      childStderrTail = `${childStderrTail}${String(chunk)}`.slice(-16_000);
    });
    if (!(typeof child.pid === 'number' && Number.isInteger(child.pid) && child.pid > 0)) {
      throw new Error('Failed to capture spawned Raff.exe PID');
    }
    unverifiedMainPid = child.pid;

    child.once('exit', (code, signal) => {
      if (!controlData) {
        earlyExitError = new Error(
          `Raff.exe exited prematurely (code=${String(code)}, signal=${String(signal)})`,
        );
      }
    });

    try {
      spawnedMainIdentity = await captureSpawnedMainIdentity(child.pid, targetExePath);
    } catch (identityError) {
      if (earlyExitError || child.exitCode !== null) {
        throw new Error(await describeEarlyExit(), { cause: identityError });
      }
      throw identityError;
    }
    unverifiedMainPid = null;
    ownedProcesses.set(spawnedMainIdentity.pid, { identity: spawnedMainIdentity, depth: 0 });

    let bootstrapJson = null;
    let licenseStatus = null;
    const deadline = Date.now() + 45_000;

    while (Date.now() < deadline) {
      if (earlyExitError) {
        throw new Error(await describeEarlyExit());
      }
      if (existsSync(controlFilePath)) {
        try {
          const parsed = JSON.parse(await readFile(controlFilePath, 'utf8'));
          if (
            !trackedServerIdentity &&
            parsed &&
            typeof parsed.pid === 'number' &&
            Number.isInteger(parsed.pid) &&
            parsed.pid > 0
          ) {
            const table = queryWindowsProcessTable();
            const liveServer = table.get(parsed.pid);
            if (liveServer) {
              const ownership = validateServerProcessOwnership(liveServer, {
                expectedExePath: targetExePath,
                expectedParentPid: spawnedMainIdentity.pid,
                expectedServerScriptPath,
                preExistingPids,
                spawnedMainIdentity,
                processTable: table,
              });
              if (!ownership.valid) {
                throw new Error(
                  `Refusing to track control-file PID ${parsed.pid}: ${ownership.reason}`,
                );
              }
              trackedServerIdentity = ownership.identity;
              ownedProcesses.set(trackedServerIdentity.pid, {
                identity: trackedServerIdentity,
                depth: 1,
              });
            }
          }
          const logSoFar = existsSync(desktopLogPath) ? await readFile(desktopLogPath, 'utf8') : '';
          const windowLoaded =
            logSoFar.includes('webContents did-finish-load') &&
            logSoFar.includes('window ready-to-show');
          if (
            windowLoaded &&
            trackedServerIdentity &&
            parsed &&
            typeof parsed.port === 'number' &&
            parsed.pid === trackedServerIdentity.pid
          ) {
            const bootRes = await fetch(`http://127.0.0.1:${parsed.port}/api/bootstrap`);
            if (bootRes.ok) {
              bootstrapJson = await bootRes.json();
              const licRes = await fetch(`http://127.0.0.1:${parsed.port}/api/license/status`);
              licenseStatus = await licRes.json();
              controlData = parsed;
              break;
            }
          }
        } catch (loopErr) {
          if (loopErr instanceof Error && loopErr.message.startsWith('Refusing to track')) {
            throw loopErr;
          }
        }
      }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    }

    const logText = existsSync(desktopLogPath) ? await readFile(desktopLogPath, 'utf8') : '';
    assert.ok(controlData, `Timed out waiting for packaged RetailOS server. Log:\n${logText}`);
    assert.ok(trackedServerIdentity, 'Managed server identity was not verified via the native Windows process query');
    assert.equal(bootstrapJson?.configured, true);
    assert.equal(bootstrapJson?.setupRequired, true);
    assert.equal(licenseStatus?.status, 'UNLICENSED');
    assert.match(logText, /server ready at http:\/\/127\.0\.0\.1:/);
    assert.match(logText, /webContents did-finish-load/);
    assert.doesNotMatch(logText, /ERR_MODULE_NOT_FOUND|fatal startup error/);

    const knownSnapshotOwned = new Map();
    for (const [pid, rec] of ownedProcesses.entries()) {
      if (isCompleteProcessIdentity(rec.identity) && !preExistingPids.has(pid)) {
        knownSnapshotOwned.set(pid, rec.identity);
      }
    }
    for (const [rootIdentity, baseDepth] of [
      [spawnedMainIdentity, 0],
      [trackedServerIdentity, 1],
    ]) {
      const treeSnapshot = collectProcessTreeIdentities(rootIdentity, {
        preExistingPids,
        knownOwnedIdentities: knownSnapshotOwned,
      });
      if (treeSnapshot.unverifiedDescendants.length > 0) {
        unverifiedDuringRun.push(...treeSnapshot.unverifiedDescendants);
      }
      for (const [pid, identity] of treeSnapshot.identities.entries()) {
        if (!ownedProcesses.has(pid)) {
          ownedProcesses.set(pid, {
            identity,
            depth: baseDepth + (treeSnapshot.depths.get(pid) ?? 0),
          });
        }
        knownSnapshotOwned.set(pid, identity);
      }
    }
    assert.deepEqual(
      unverifiedDuringRun.map((u) => u.reason),
      [],
      'Encountered descendant process(es) with incomplete identity before closing desktop app',
    );

    const exitPromise = new Promise((resolvePromise) => {
      child.once('exit', (code) => resolvePromise(code));
    });
    if (process.platform === 'win32') {
      const closeAttempt = spawnSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          [
            `Add-Type -TypeDefinition 'using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices; public static class WinEnum { public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam); [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam); public static int CloseBrowserWindows(uint targetPid) { int count = 0; EnumWindows((hWnd, lParam) => { uint pid; GetWindowThreadProcessId(hWnd, out pid); if (pid == targetPid) { var sbC = new StringBuilder(256); GetClassName(hWnd, sbC, 256); if (sbC.ToString() == "Chrome_WidgetWin_1" && IsWindowVisible(hWnd)) { if (PostMessage(hWnd, 0x0010, IntPtr.Zero, IntPtr.Zero)) count++; } } return true; }, IntPtr.Zero); return count; } }'`,
            `[WinEnum]::CloseBrowserWindows([uint32]${String(spawnedMainIdentity.pid)})`,
          ].join('; '),
        ],
        { encoding: 'utf8', windowsHide: true },
      );
      if (closeAttempt.status !== 0 || Number.parseInt(closeAttempt.stdout.trim(), 10) < 1) {
        spawnSync('taskkill.exe', ['/PID', String(spawnedMainIdentity.pid)], { windowsHide: true });
      }
    } else {
      child.kill('SIGTERM');
    }

    const exitCode = await Promise.race([
      exitPromise,
      new Promise((resolvePromise) => setTimeout(() => resolvePromise('TIMEOUT'), 15_000)),
    ]);
    if (exitCode === 'TIMEOUT') {
      throw new Error(
        `RetailOS.exe (${formatProcessIdentity(spawnedMainIdentity)}) did not exit cleanly within 15s.\nLog:\n${logText}`,
      );
    }

    const expectedToExit = Array.from(ownedProcesses.values()).map((r) => r.identity);
    const exitVerification = await waitForVerifiedProcessesExit(expectedToExit, {
      timeoutMs: 8_000,
      pollIntervalMs: 200,
    });
    assert.deepEqual(
      exitVerification.stillRunning.map((p) => formatProcessIdentity(p)),
      [],
      `Orphan verified process(es) still running after window close`,
    );
    assert.deepEqual(
      exitVerification.unverified.map((u) => u.reason),
      [],
      'Failed to verify clean exit of test-owned processes',
    );
    assert.equal(
      existsSync(controlFilePath),
      false,
      'Runtime control file should be removed after clean desktop shutdown',
    );

    console.log(
      JSON.stringify({
        ok: true,
        copiedOutOfRepo,
        exePath: targetExePath,
        sandboxDir: tempSandbox,
        spawnedMainPid: spawnedMainIdentity.pid,
        spawnedMainCreationDate: spawnedMainIdentity.creationDate,
        serverPid: trackedServerIdentity.pid,
        serverCreationDate: trackedServerIdentity.creationDate,
        asarEntries,
        serverPort: controlData.port,
        bootstrapConfigured: bootstrapJson.configured,
        licenseStatus: licenseStatus.status,
        exitCode,
        orphanPidsRemaining: exitVerification.stillRunning.length,
      }),
    );
  } catch (error) {
    primaryError = error instanceof Error ? error : new Error(String(error));
    throw primaryError;
  } finally {
    await cleanupPackagedTestRun({
      ownedProcesses,
      spawnedMainIdentity,
      trackedServerIdentity,
      unverifiedMainPid,
      extraUnverified: unverifiedDuringRun,
      controlFilePath,
      expectedExePath: targetExePath,
      expectedServerScriptPath,
      preExistingPids,
      tempSandbox,
      primaryError,
    });
  }
}

function isInvokedDirectly() {
  const selfPath = fileURLToPath(import.meta.url);
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  try {
    return realpathSync(resolve(entryArg)) === realpathSync(selfPath);
  } catch {
    return resolve(entryArg) === resolve(selfPath);
  }
}

if (isInvokedDirectly()) {
  await runPackagedRuntimeTest();
}
