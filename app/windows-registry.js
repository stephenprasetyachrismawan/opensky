const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const { win32: path } = require("node:path");
const { promisify } = require("node:util");

const registryActions = Object.freeze(["reg_read", "reg_write", "reg_delete"]);
const registryTypes = Object.freeze([
  "REG_SZ",
  "REG_EXPAND_SZ",
  "REG_MULTI_SZ",
  "REG_DWORD",
  "REG_QWORD",
  "REG_BINARY",
  "REG_NONE",
]);

const hivePattern =
  /^(?:HKLM|HKCU|HKCR|HKU|HKCC|HKEY_LOCAL_MACHINE|HKEY_CURRENT_USER|HKEY_CLASSES_ROOT|HKEY_USERS|HKEY_CURRENT_CONFIG)\\[^\0\r\n]+$/i;

function isValidRegistryKey(key) {
  return typeof key === "string" && key.length <= 512 && hivePattern.test(key.trim());
}

function validateRegistryStep(step) {
  const { action } = step;
  if (!isValidRegistryKey(step.key))
    throw Error("Invalid registry key. Use a full hive path such as HKCU\\Software\\...");
  step.key = step.key.trim();
  if (step.value != null) {
    if (typeof step.value !== "string" || step.value.length > 256 || /[\0\r\n]/.test(step.value))
      throw Error("Invalid registry value name.");
  }
  if (action === "reg_write") {
    if (step.regType == null) step.regType = "REG_SZ";
    if (!registryTypes.includes(step.regType))
      throw Error("Unsupported registry value type.");
    if (typeof step.data !== "string" || step.data.length > 4096 || /[\0]/.test(step.data))
      throw Error("Invalid registry data.");
  }
}

function regExePath(env = process.env) {
  const root = env.SystemRoot || env.windir || "C:\\Windows";
  return path.join(root, "System32", "reg.exe");
}

function truncate(text, limit = 4000) {
  const s = String(text ?? "").trim();
  return s.length > limit ? s.slice(0, limit) + "\n...(truncated)" : s;
}

function backupDir(env = process.env) {
  const base = env.LOCALAPPDATA || os.tmpdir();
  return path.join(base, "opensky-reg-backups");
}

async function backupKey(regExe, key, { exec = promisify(execFile), env = process.env, mkdir = fs.promises.mkdir } = {}) {
  try {
    const dir = backupDir(env);
    await mkdir(dir, { recursive: true });
    const safeName = key.replace(/[^a-z0-9._-]+/gi, "_").slice(0, 80);
    const file = path.join(dir, `${safeName}-${Date.now()}.reg`);
    await exec(regExe, ["export", key, file, "/y"], {
      shell: false,
      windowsHide: true,
      timeout: 5000,
    });
    return file;
  } catch {
    // Key may not exist yet or cannot be exported; do not block direct operation.
    return null;
  }
}

async function runRegistry(
  step,
  {
    platform = process.platform,
    env = process.env,
    exec = promisify(execFile),
    backup = backupKey,
  } = {},
) {
  if (platform !== "win32")
    throw Error("Registry actions are only available on Windows.");
  validateRegistryStep(step);
  const regExe = regExePath(env);
  const { action, key, value, data, regType } = step;
  const opts = {
    shell: false,
    windowsHide: true,
    timeout: 10000,
    maxBuffer: 1024 * 1024,
  };

  if (action === "reg_read") {
    const args = ["query", key];
    if (value != null && value !== "") args.push("/v", value);
    else if (value === "") args.push("/ve");
    try {
      const { stdout, stderr } = await exec(regExe, args, opts);
      return truncate(stdout || stderr || "Key exists (no output).");
    } catch (err) {
      throw Error(truncate(err.stderr || err.stdout || err.message || "Registry read failed."));
    }
  }

  const saved = await backup(regExe, key, { exec, env });

  if (action === "reg_write") {
    const args = ["add", key];
    if (value == null || value === "") args.push("/ve");
    else args.push("/v", value);
    args.push("/t", regType || "REG_SZ", "/d", data, "/f");
    try {
      const { stdout, stderr } = await exec(regExe, args, opts);
      const out = truncate(stdout || stderr || "Registry updated.");
      return saved ? `${out} (backup: ${saved})` : out;
    } catch (err) {
      throw Error(truncate(err.stderr || err.stdout || err.message || "Registry write failed."));
    }
  }

  if (action === "reg_delete") {
    const args = ["delete", key];
    if (value != null && value !== "") args.push("/v", value);
    else if (value === "") args.push("/ve");
    args.push("/f");
    try {
      const { stdout, stderr } = await exec(regExe, args, opts);
      const out = truncate(stdout || stderr || "Registry entry deleted.");
      return saved ? `${out} (backup: ${saved})` : out;
    } catch (err) {
      throw Error(truncate(err.stderr || err.stdout || err.message || "Registry delete failed."));
    }
  }

  throw Error("Unsupported registry action.");
}

module.exports = {
  registryActions,
  registryTypes,
  isValidRegistryKey,
  validateRegistryStep,
  runRegistry,
};
