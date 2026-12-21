const { spawn, execFile } = require("node:child_process");
const { once } = require("node:events");
const { statSync, realpathSync } = require("node:fs");
const { win32: path } = require("node:path");
const { promisify } = require("node:util");

const office = (exe) => [
  "Microsoft Office/root/Office16/" + exe,
  "Microsoft Office/Office16/" + exe,
];
const chrome = "Google/Chrome/Application/chrome.exe";
const apps = {
  chrome: { label: "Google Chrome", paths: [chrome], user: chrome },
  edge: {
    label: "Microsoft Edge",
    paths: ["Microsoft/Edge/Application/msedge.exe"],
  },
  word: { label: "Word", paths: office("WINWORD.EXE") },
  excel: { label: "Excel", paths: office("EXCEL.EXE") },
  vscode: {
    label: "VS Code",
    paths: ["Microsoft VS Code/Code.exe"],
    user: "Programs/Microsoft VS Code/Code.exe",
  },
  whatsapp: {
    label: "WhatsApp",
    id: "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App",
  },
  teams: { label: "Teams", id: "MSTeams_8wekyb3d8bbwe!MSTeams" },
};
const windowsApps = Object.freeze(Object.keys(apps));

const builtinSystemApps = Object.freeze({
  paint: { exe: "mspaint.exe" },
  mspaint: { exe: "mspaint.exe" },
  "ms paint": { exe: "mspaint.exe" },
  regedit: { exe: "regedit.exe" },
  "registry editor": { exe: "regedit.exe" },
  taskmgr: { exe: "taskmgr.exe" },
  "task manager": { exe: "taskmgr.exe" },
  cmd: { exe: "cmd.exe" },
  "command prompt": { exe: "cmd.exe" },
  powershell: { exe: "WindowsPowerShell/v1.0/powershell.exe" },
  "windows powershell": { exe: "WindowsPowerShell/v1.0/powershell.exe" },
  control: { exe: "control.exe" },
  "control panel": { exe: "control.exe" },
  "snipping tool": { exe: "SnippingTool.exe" },
  snippingtool: { exe: "SnippingTool.exe" },
  "device manager": { exe: "mmc.exe", args: ["devmgmt.msc"] },
  devmgmt: { exe: "mmc.exe", args: ["devmgmt.msc"] },
  services: { exe: "mmc.exe", args: ["services.msc"] },
  "event viewer": { exe: "mmc.exe", args: ["eventvwr.msc"] },
  eventvwr: { exe: "mmc.exe", args: ["eventvwr.msc"] },
  "disk management": { exe: "mmc.exe", args: ["diskmgmt.msc"] },
  diskmgmt: { exe: "mmc.exe", args: ["diskmgmt.msc"] },
  "resource monitor": { exe: "perfmon.exe", args: ["/res"] },
  resmon: { exe: "perfmon.exe", args: ["/res"] },
  perfmon: { exe: "perfmon.exe" },
  "system info": { exe: "msinfo32.exe" },
  msinfo32: { exe: "msinfo32.exe" },
  msconfig: { exe: "msconfig.exe" },
  cleanmgr: { exe: "cleanmgr.exe" },
  "disk cleanup": { exe: "cleanmgr.exe" },
  charmap: { exe: "charmap.exe" },
  "character map": { exe: "charmap.exe" },
  osk: { exe: "osk.exe" },
  "on-screen keyboard": { exe: "osk.exe" },
  magnifier: { exe: "magnify.exe" },
  narrator: { exe: "narrator.exe" },
  explorer: { root: true, exe: "explorer.exe" },
  notepad: { exe: "notepad.exe" },
  calc: { exe: "calc.exe" },
  calculator: { exe: "calc.exe" },
  wordpad: { exe: "write.exe" },
});
const builtinWindowsAppNames = Object.freeze(Object.keys(builtinSystemApps));

const reservedAppNames = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "tostring",
  "valueof",
]);

function safeWindowsAppName(text) {
  if (typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 80) return false;
  if (reservedAppNames.has(trimmed.toLowerCase())) return false;
  if (/[\\/:*?"<>|]|\.exe$/i.test(trimmed)) return false;
  if (/\band\s+(?:type|click|press|open|run|scroll|wait)\b/i.test(trimmed))
    return false;
  return /^[a-z0-9][a-z0-9 ._+-]*$/i.test(trimmed);
}

const normalizeKey = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

let cachedApps = null;
let cachedAt = 0;
const cacheTtlMs = 60_000;

async function discoverWindowsApps({
  env = process.env,
  exec = promisify(execFile),
  force = false,
} = {}) {
  if (!force && cachedApps && Date.now() - cachedAt < cacheTtlMs)
    return cachedApps;
  const systemRoot = env.SystemRoot || env.windir || "C:\\Windows";
  const ps = path.join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const script = `
$items = @()
try {
  Get-StartApps | ForEach-Object {
    if ($_.Name -and $_.AppID) {
      $items += [pscustomobject]@{ name = $_.Name; kind = 'startapp'; target = $_.AppID }
    }
  }
} catch {}
$menuRoots = @(
  "$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs",
  "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs"
)
foreach ($root in $menuRoots) {
  if (Test-Path $root) {
    Get-ChildItem -Path $root -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
      $items += [pscustomobject]@{ name = $_.BaseName; kind = 'lnk'; target = $_.FullName }
    }
  }
}
$regPaths = @(
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\*',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\*'
)
foreach ($rp in $regPaths) {
  Get-ItemProperty -Path $rp -ErrorAction SilentlyContinue | ForEach-Object {
    $exe = $_.'(default)'
    if ($exe) {
      $keyName = $_.PSChildName -replace '\\.exe$',''
      $cleanExe = $exe.Trim('"')
      if ($cleanExe -and (Test-Path $cleanExe)) {
        $items += [pscustomobject]@{ name = $keyName; kind = 'exe'; target = $cleanExe }
      }
    }
  }
}
$items | ConvertTo-Json -Compress -Depth 2
`;
  try {
    const { stdout } = await exec(
      ps,
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        shell: false,
        windowsHide: true,
        timeout: 8000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    const trimmed = String(stdout || "").trim();
    const parsed = trimmed ? JSON.parse(trimmed) : [];
    const list = Array.isArray(parsed) ? parsed : [parsed];
    cachedApps = list.filter((x) => x && x.name && x.target);
    cachedAt = Date.now();
    return cachedApps;
  } catch {
    return cachedApps || [];
  }
}

function matchDiscoveredApp(list, query) {
  const lower = query.trim().toLowerCase();
  const compact = normalizeKey(query);
  const rank = (item) =>
    item.kind === "startapp" ? 0 : item.kind === "exe" ? 1 : 2;
  const sorted = [...list].sort((a, b) => rank(a) - rank(b));
  const exact = sorted.find((x) => x.name.toLowerCase() === lower);
  if (exact) return exact;
  if (compact) {
    const byCompact = sorted.find((x) => normalizeKey(x.name) === compact);
    if (byCompact) return byCompact;
    const prefix = sorted.filter((x) => normalizeKey(x.name).startsWith(compact));
    if (prefix.length === 1) return prefix[0];
    if (prefix.length > 1) return prefix[0];
    const contains = sorted.filter((x) => normalizeKey(x.name).includes(compact));
    if (contains.length === 1) return contains[0];
  }
  return null;
}

async function spawnDetached(file, args, run = spawn) {
  const child = run(file, args, {
    detached: true,
    stdio: "ignore",
    shell: false,
  });
  await once(child, "spawn");
  child.unref();
}

async function openAnyWindowsApp(
  name,
  {
    env = process.env,
    exists = isFile,
    installed = registered,
    run = spawn,
    discover = discoverWindowsApps,
  } = {},
) {
  if (!safeWindowsAppName(name)) throw Error("Unsupported app");
  const key = name.trim().toLowerCase().replace(/\s+/g, " ");
  if (windowsApps.includes(key))
    return openWindowsApp(key, { env, exists, installed, run });

  const systemRoot = env.SystemRoot || env.windir || "C:\\Windows";
  if (Object.hasOwn(builtinSystemApps, key)) {
    const entry = builtinSystemApps[key];
    const file = entry.root
      ? path.join(systemRoot, entry.exe)
      : path.join(systemRoot, "System32", entry.exe);
    const args = entry.args ? [...entry.args] : [];
    if (!exists(file)) throw Error(`Could not find ${name}.`);
    try {
      await spawnDetached(file, args, run);
      return path.basename(file);
    } catch {
      throw Error(`Could not open ${name}.`);
    }
  }

  const list = await discover({ env });
  const match = matchDiscoveredApp(list, key);
  if (!match)
    throw Error(`Could not find an installed Windows app matching "${name}".`);

  try {
    const explorer = path.join(systemRoot, "explorer.exe");
    if (match.kind === "startapp") {
      await spawnDetached(explorer, ["shell:AppsFolder\\" + match.target], run);
      return;
    }
    if (match.kind === "lnk") {
      await spawnDetached(explorer, [match.target], run);
      return;
    }
    await spawnDetached(match.target, [], run);
    return path.basename(match.target);
  } catch {
    throw Error(`Could not open ${match.name}.`);
  }
}

function isFile(file) {
  try {
    // Do not follow an install directory or executable redirected elsewhere.
    return (
      statSync(file).isFile() &&
      realpathSync.native(file).toLowerCase() === file.toLowerCase()
    );
  } catch {
    return false;
  }
}

let getPackages;
function registered(family) {
  // A size query checks registration for this user without listing their apps.
  getPackages ??= require("koffi")
    .load("kernel32.dll")
    .func(
      "int GetPackagesByPackageFamily(const char16_t *, void *, void *, void *, void *)",
    );
  const count = Buffer.alloc(4);
  const result = getPackages(family, count, null, Buffer.alloc(4), null);
  return result === 122 && count.readUInt32LE() > 0; // ERROR_INSUFFICIENT_BUFFER
}

// No PATH search. Only fixed locations or an exact packaged app ID can launch.
async function openWindowsApp(
  name,
  {
    env = process.env,
    exists = isFile,
    installed = registered,
    run = spawn,
  } = {},
) {
  if (!windowsApps.includes(name)) throw Error("Unsupported app");
  const app = apps[name];
  const candidates = [];
  const add = (root, relative) => {
    if (/^[a-z]:[\\/]/i.test(root) && !root.split(/[\\/]/).includes(".."))
      candidates.push(path.join(root, relative));
  };
  const args = [];
  if (app.id) {
    try {
      if (installed(app.id.split("!")[0])) add(env.SystemRoot, "explorer.exe");
    } catch {
      throw Error("Could not check whether " + app.label + " is installed.");
    }
    args.push("shell:AppsFolder\\" + app.id);
  } else {
    for (const root of new Set([
      env.ProgramFiles,
      env.ProgramW6432,
      env["ProgramFiles(x86)"],
    ]))
      for (const relative of app.paths) add(root, relative);
    if (app.user) add(env.LOCALAPPDATA, app.user);
  }
  const file = candidates.find(exists);
  if (!file)
    throw Error(
      app.label + " was not found in a standard Windows installation.",
    );
  try {
    const child = run(file, args, {
      detached: true,
      stdio: "ignore",
      shell: false,
    });
    await once(child, "spawn");
    child.unref();
    // Store apps use Explorer to launch. It isn't the app that should get input.
    if (!app.id) return path.basename(file);
  } catch {
    // A spawn error can contain the user's full installation path.
    throw Error("Could not open " + app.label + ".");
  }
}

module.exports = {
  windowsApps,
  builtinWindowsAppNames,
  safeWindowsAppName,
  discoverWindowsApps,
  matchDiscoveredApp,
  openWindowsApp,
  openAnyWindowsApp,
};
