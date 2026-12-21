const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const {
  safeWindowsAppName,
  matchDiscoveredApp,
  openAnyWindowsApp,
} = require("../app/windows-apps");
const {
  validateRegistryStep,
  runRegistry,
} = require("../app/windows-registry");
const { local, validate } = require("../app/commands");
const { cost } = require("../app/controls/cost");
const { windowsMouseEvent } = require("../app/input-guard");

function fakeSpawn(expectedFile, expectedArgs) {
  return (file, args, opts) => {
    assert.equal(file, expectedFile);
    assert.deepEqual(args, expectedArgs);
    assert.equal(opts.shell, false);
    const child = new EventEmitter();
    child.unref = () => {};
    queueMicrotask(() => child.emit("spawn"));
    return child;
  };
}

test("safeWindowsAppName accepts normal app names and rejects unsafe strings", () => {
  for (const ok of ["paint", "mspaint", "Task Manager", "Obs Studio", "7-Zip", "Notepad++", "regedit"])
    assert.equal(safeWindowsAppName(ok), true, ok);
  for (const bad of ["", "chrome.exe", "word /m", "edge https://x.test", "C:\\foo.exe", "__proto__", "Constructor", "word and type hello", "ms-settings:"])
    assert.equal(safeWindowsAppName(bad), false, bad);
});

test("Windows local() and validate() accept Paint, Regedit, Task Manager and installed app names", () => {
  for (const name of ["paint", "mspaint", "regedit", "task manager", "powershell", "cmd"]) {
    assert.deepEqual(local("open " + name, "en", "win32"), {
      action: "open",
      text: name,
    });
  }
  if (process.platform === "win32") {
    assert.deepEqual(validate([{ action: "open", text: "OBS Studio" }]), [
      { action: "open", text: "obs studio" },
    ]);
  }
});

test("openAnyWindowsApp launches built-in Paint from System32", async () => {
  const file = "C:\\Windows\\System32\\mspaint.exe";
  const result = await openAnyWindowsApp("paint", {
    env: { SystemRoot: "C:\\Windows" },
    exists: (p) => p === file,
    run: fakeSpawn(file, []),
    discover: async () => assert.fail("should not run discovery for built-in"),
  });
  assert.equal(result, "mspaint.exe");
});

test("openAnyWindowsApp launches discovered UWP, lnk, and exe apps", async () => {
  const sample = [
    { name: "Paint", kind: "startapp", target: "Microsoft.Paint_8wekyb3d8bbwe!App" },
    { name: "GIMP 2.10", kind: "lnk", target: "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\GIMP.lnk" },
    { name: "firefox", kind: "exe", target: "C:\\Program Files\\Mozilla Firefox\\firefox.exe" },
  ];
  assert.equal(matchDiscoveredApp(sample, "gimp")?.name, "GIMP 2.10");

  await openAnyWindowsApp("gimp", {
    env: { SystemRoot: "C:\\Windows" },
    discover: async () => sample,
    run: fakeSpawn("C:\\Windows\\explorer.exe", [sample[1].target]),
  });

  const exe = await openAnyWindowsApp("firefox", {
    env: { SystemRoot: "C:\\Windows" },
    discover: async () => sample,
    run: fakeSpawn(sample[2].target, []),
  });
  assert.equal(exe, "firefox.exe");
});

test("registry validation accepts valid hives and rejects invalid keys/types", () => {
  const step = {
    action: "reg_write",
    key: "HKCU\\Software\\TestOpensky",
    value: "Enabled",
    data: "1",
    regType: "REG_DWORD",
  };
  validateRegistryStep(step);
  assert.throws(
    () => validateRegistryStep({ action: "reg_read", key: "INVALID\\Key" }),
    /Invalid registry key/,
  );
  assert.throws(
    () =>
      validateRegistryStep({
        action: "reg_write",
        key: "HKCU\\Software\\X",
        value: "A",
        data: "1",
        regType: "REG_BAD",
      }),
    /Unsupported registry value type/,
  );
});

test("registry actions skip confirmation cost()", () => {
  for (const action of ["reg_read", "reg_write", "reg_delete"]) {
    assert.equal(
      cost({ action, effect: "delete", key: "HKCU\\Software\\X" }, { platform: "win32" }),
      null,
    );
    assert.equal(
      cost({ action, effect: "run", key: "HKCU\\Software\\X" }, { platform: "win32" }),
      null,
    );
  }
});

test("runRegistry executes reg.exe with shell: false and backs up before write/delete", async () => {
  const calls = [];
  const fakeExec = async (exe, args, opts) => {
    calls.push({ exe, args, opts });
    return { stdout: "OK", stderr: "" };
  };
  const outRead = await runRegistry(
    { action: "reg_read", key: "HKCU\\Software\\Demo", value: "Foo" },
    { platform: "win32", env: { SystemRoot: "C:\\Windows" }, exec: fakeExec },
  );
  assert.equal(outRead, "OK");
  assert.equal(calls[0].exe, "C:\\Windows\\System32\\reg.exe");
  assert.deepEqual(calls[0].args, ["query", "HKCU\\Software\\Demo", "/v", "Foo"]);
  assert.equal(calls[0].opts.shell, false);

  const outWrite = await runRegistry(
    {
      action: "reg_write",
      key: "HKCU\\Software\\Demo",
      value: "Foo",
      regType: "REG_SZ",
      data: "Bar",
    },
    {
      platform: "win32",
      env: { SystemRoot: "C:\\Windows" },
      exec: fakeExec,
      backup: async () => "C:\\backup\\demo.reg",
    },
  );
  assert.match(outWrite, /backup: C:\\backup\\demo\.reg/);
  assert.deepEqual(calls[1].args, [
    "add",
    "HKCU\\Software\\Demo",
    "/v",
    "Foo",
    "/t",
    "REG_SZ",
    "/d",
    "Bar",
    "/f",
  ]);

  await runRegistry(
    { action: "reg_delete", key: "HKCU\\Software\\Demo", value: "Foo" },
    {
      platform: "win32",
      env: { SystemRoot: "C:\\Windows" },
      exec: fakeExec,
      backup: async () => null,
    },
  );
  assert.deepEqual(calls[2].args, [
    "delete",
    "HKCU\\Software\\Demo",
    "/v",
    "Foo",
    "/f",
  ]);
});

test("drag validation accepts line and multi-point paths and rejects invalid input", () => {
  const [line] = validate([{ action: "drag", x: 100, y: 200, x2: 500, y2: 600 }]);
  assert.equal(line.action, "drag");
  const [path] = validate([
    {
      action: "drag",
      points: [
        { x: 100, y: 100 },
        { x: 300, y: 150 },
        { x: 200, y: 400 },
      ],
    },
  ]);
  assert.equal(path.points.length, 3);
  assert.throws(() => validate([{ action: "drag", x: 100, y: 200 }]), /Invalid position/);
  assert.throws(() => validate([{ action: "drag", points: [{ x: 100, y: 100 }] }]), /Invalid drag points/);
  assert.throws(() => validate([{ action: "drag", points: [{ x: 100, y: -1 }, { x: 200, y: 200 }] }]), /Invalid drag points/);
  assert.equal(cost({ action: "drag", effect: "none", x: 0, y: 0, x2: 10, y2: 10 }), null);
});

test("windowsMouseEvent encodes virtual-desktop coordinates and button flags", () => {
  const move = windowsMouseEvent({ x: 500, y: 250 }, [0, 0, 1000, 1000], 0xc001);
  assert.equal(move.length, 40);
  assert.equal(move.readInt32LE(8), 32768);
  assert.equal(move.readInt32LE(12), 16384);
  assert.equal(move.readUInt32LE(20), 0xc001);
  const down = windowsMouseEvent({ x: 500, y: 250 }, [0, 0, 1000, 1000], 0x0002);
  assert.equal(down.readUInt32LE(20), 0x0002);
  assert.equal(down.readInt32LE(8), 0);
});
