// 一键准备运行环境。
// 探测优先级：1) 随包附带的 runtime/（完全离线包） 2) WorkBuddy / 系统已装好的工具 3) PATH。
// 这样「精简版」（不含 runtime 二进制）放进 WorkBuddy 或本机就能直接跑，
// 不用联网下载任何东西，也不用装 Node / Python / ffmpeg。
// 用法：node tools/setup.mjs
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, cpSync, readdirSync, globSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RT = path.join(ROOT, "runtime");
// 学员安装包把运行时放在包根的「运行时/」目录（技能目录外面）。
// 技能在包里时：<包根>/技能/handdrawn-video → <包根>/运行时
// 技能已安装到用户目录时：找不到包根，退回技能内的 runtime/ 和系统 PATH。
const PKG_RT = path.resolve(ROOT, "..", "..", "运行时");
const TOOLS = path.join(ROOT, "tools");
const say = (s) => console.log(s);
const fail = (s) => { console.error("✗ " + s); process.exitCode = 1; };

// 解压 zip：用系统 PowerShell Expand-Archive（Windows 自带，路径含中文/空格都稳）
function unzip(zip, dest, only = null) {
  mkdirSync(dest, { recursive: true });
  if (only) {
    const tmp = path.join(dest, "_tmp_extract");
    try { rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
    const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
      `Expand-Archive -Force -LiteralPath '${zip}' -DestinationPath '${tmp}'`], { stdio: "inherit" });
    if (r.status !== 0) throw new Error("解压失败：" + zip);
    for (const rel of only) {
      const from = path.join(tmp, rel), to = path.join(dest, path.basename(rel));
      if (!existsSync(from)) throw new Error("压缩包里找不到 " + rel);
      cpSync(from, to, { force: true });
    }
    try { rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
    return;
  }
  const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
    `Expand-Archive -Force -LiteralPath '${zip}' -DestinationPath '${dest}'`], { stdio: "inherit" });
  if (r.status !== 0) throw new Error("解压失败：" + zip);
}

const HOME = os.homedir();
const isWin = process.platform === "win32";

// 跑一条命令看是否存在/可用
function probe(cmd, args) {
  try { const r = spawnSync(cmd, args, { encoding: "utf8", stdio: "ignore" }); return r.status === 0 ? cmd : null; }
  catch { return null; }
}
function runOk(exe, args) {
  try { return spawnSync(exe, args, { encoding: "utf8", stdio: "ignore" }).status === 0; } catch { return false; }
}

// ---- 1. Node ----
let nodeBin = process.execPath;
const nodeDir = path.join(TOOLS, "node");
if (!existsSync(path.join(nodeDir, "node.exe")) && existsSync(path.join(RT, "node-win-x64.zip"))) {
  say("· 解压 Node 运行环境…");
  try {
    unzip(path.join(RT, "node-win-x64.zip"), nodeDir);
    const inner = readdirSync(nodeDir).find(d => existsSync(path.join(nodeDir, d, "node.exe")));
    if (inner) {
      for (const f of readdirSync(path.join(nodeDir, inner))) cpSync(path.join(nodeDir, inner, f), path.join(nodeDir, f), { force: true, recursive: true });
      rmSync(path.join(nodeDir, inner), { recursive: true, force: true });
    }
  } catch (e) { say("  Node 解压跳过：" + e.message); }
}
if (existsSync(path.join(nodeDir, "node.exe"))) nodeBin = path.join(nodeDir, "node.exe");
// 学员安装包：Node 放在包根的「运行时/node/」
for (const base of [PKG_RT, path.resolve(ROOT, "..", "运行时")]) {
  const exe = path.join(base, "node", "node.exe");
  if (existsSync(exe)) { nodeBin = exe; break; }
}

// ---- 2. ffmpeg ----
let ffmpeg = null, ffprobe = null;
const ffDir = path.join(TOOLS, "ffmpeg");
function ffFromDir(d) {
  const e = path.join(d, "ffmpeg.exe"), p = path.join(d, "ffprobe.exe");
  return (existsSync(e) && runOk(e, ["-version"])) ? { ffmpeg: e, ffprobe: existsSync(p) ? p : e.replace(/ffmpeg(\.exe)?$/i, "ffprobe.exe") } : null;
}
if (!existsSync(path.join(ffDir, "ffmpeg.exe")) && existsSync(path.join(RT, "ffmpeg-essentials.zip"))) {
  say("· 解压 视频处理引擎 ffmpeg…");
  try { unzip(path.join(RT, "ffmpeg-essentials.zip"), path.join(TOOLS, "ffmpeg"), ["ffmpeg-essentials/bin/ffmpeg.exe", "ffmpeg-essentials/bin/ffprobe.exe"]); } catch (e) { say("  ffmpeg 解压跳过：" + e.message); }
}
{ const r = ffFromDir(ffDir); if (r) { ffmpeg = r.ffmpeg; ffprobe = r.ffprobe; } }
// 学员安装包：ffmpeg 在包根的「运行时/ffmpeg/bin/」
if (!ffmpeg) {
  for (const base of [PKG_RT, path.resolve(ROOT, "..", "运行时")]) {
    for (const c of [path.join(base, "ffmpeg", "bin"), path.join(base, "ffmpeg")]) {
      const r = ffFromDir(c);
      if (r) { ffmpeg = r.ffmpeg; ffprobe = r.ffprobe; break; }
    }
    if (ffmpeg) break;
  }
}
if (!ffmpeg) {
  // 探测 WorkBuddy 自带 ffmpeg、系统 PATH、常见安装位置
  const cands = [
    process.env.FFMPEG,
    ...(globSync(path.join(HOME, ".workbuddy/binaries/ffmpeg/*.exe")) || []),
    ...(globSync("/c/Users/*/.workbuddy/binaries/ffmpeg/*.exe") || []),
    "ffmpeg",
  ].filter(Boolean);
  for (const c of cands) {
    const t = c.replace(/ffprobe(\.exe)?$/i, "ffmpeg.exe").replace(/ffprobe$/i, "ffmpeg");
    if (runOk(t, ["-version"])) { ffmpeg = t; ffprobe = t.replace(/ffmpeg(\.exe)?$/i, "ffprobe.exe"); break; }
  }
  if (!ffmpeg) { const w = spawnSync(isWin ? "where" : "which", ["ffmpeg"], { encoding: "utf8" }); if (w.status === 0) { ffmpeg = w.stdout.trim().split(/\r?\n/)[0]; ffprobe = ffmpeg.replace(/ffmpeg(\.exe)?$/i, "ffprobe.exe"); } }
}

// ---- 3. Python（需要 edge_tts + numpy 才能配音/混音）----
let python = null;
const pyDir = path.join(TOOLS, "python");
const pyExe = path.join(pyDir, "python.exe");
function pyHasLibs(exe) {
  if (!exe || !existsSync(exe)) return false;
  try { return spawnSync(exe, ["-c", "import edge_tts, numpy"], { encoding: "utf8", stdio: "ignore" }).status === 0; }
  catch { return false; }
}
function pyCandidates() {
  const list = [];
  if (process.env.PYTHON) list.push(process.env.PYTHON);
  if (existsSync(pyExe)) list.push(pyExe);
  // 学员安装包：Python 放在包根的「运行时/python/」
  for (const base of [PKG_RT, path.resolve(ROOT, "..", "运行时")]) {
    const exe = path.join(base, "python", "python.exe");
    if (existsSync(exe)) { list.push(exe); break; }
  }
  // WorkBuddy 自带 python venv（各平台路径不同）
  try { for (const p of globSync(path.join(HOME, ".workbuddy/binaries/python/envs/*/Scripts/python.exe"))) list.push(p); } catch {}
  try { for (const p of globSync(path.join(HOME, ".workbuddy/binaries/python/envs/*/bin/python"))) list.push(p); } catch {}
  try { for (const p of globSync("/c/Users/*/.workbuddy/binaries/python/envs/*/Scripts/python.exe")) list.push(p); } catch {}
  list.push("python3", "python");
  return list.filter(Boolean);
}
if (!pyHasLibs(pyExe) && existsSync(path.join(RT, "python-embed.zip"))) {
  say("· 解压 配音环境 Python…");
  try {
    unzip(path.join(RT, "python-embed.zip"), pyDir);
    const pth = readdirSync(pyDir).find(f => /^python\d+\._pth$/i.test(f));
    if (pth) {
      const fp = path.join(pyDir, pth);
      let t = readFileSync(fp, "utf8");
      if (!/import site/i.test(t)) t += "\nimport site\n";
      if (!/Lib\\?site-packages/i.test(t)) t += "Lib\\site-packages\n";
      writeFileSync(fp, t, "utf8");
    }
    const wheels = path.join(RT, "wheels");
    if (existsSync(wheels)) {
      say("· 安装配音依赖（离线，无需联网）…");
      const r = spawnSync(pyExe, ["-m", "pip", "install", "--no-index", "--find-links", wheels, "--disable-pip-version-check", "edge-tts", "numpy"], { stdio: "inherit" });
      if (r.status !== 0) { spawnSync(pyExe, ["-m", "ensurepip", "--upgrade"], { stdio: "inherit" }); spawnSync(pyExe, ["-m", "pip", "install", "--no-index", "--find-links", wheels, "--disable-pip-version-check", "edge-tts", "numpy"], { stdio: "inherit" }); }
    }
  } catch (e) { say("  Python 解压跳过：" + e.message); }
}
// 找能 import edge_tts/numpy 的 python
for (const c of pyCandidates()) { if (pyHasLibs(c)) { python = c; break; } }
// 退路：有 python 但缺库，联网装一次
if (!python) {
  for (const c of pyCandidates()) {
    if (!existsSync(c) && c !== "python3" && c !== "python") continue;
    try {
      const r = spawnSync(c, ["-m", "pip", "install", "--quiet", "--disable-pip-version-check", "edge-tts", "numpy"], { stdio: "inherit", timeout: 120000 });
      if (r.status === 0 && pyHasLibs(c)) { python = c; break; }
    } catch {}
  }
}

// ---- 4. 浏览器（Windows 自带 Edge 即可；mac/Linux 找 Chrome/Chromium）----
let chrome = process.env.CHROME_PATH || "";
if (!chrome) {
  const cands = [
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/ProgramData/Microsoft/Windows/AppContainers/...", // 占位，下面 glob 更准
    (process.env.LOCALAPPDATA || "") + "/Microsoft/Edge/Application/msedge.exe",
    (process.env.LOCALAPPDATA || "") + "/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge",
  ].filter(Boolean);
  try { for (const p of globSync(path.join(HOME, ".cache/puppeteer/chrome-headless-shell/*/*/chrome-headless-shell"))) cands.push(p); } catch {}
  try { for (const p of globSync(path.join(HOME, ".cache/puppeteer/chrome/*/*/chrome"))) cands.push(p); } catch {}
  chrome = cands.find(p => existsSync(p)) || "";
}

// ---- 5. 写 runtime.json ----
const rt = { node: nodeBin, ffmpeg, ffprobe, python, chrome, ready: !!(ffmpeg && python && chrome) };
writeFileSync(path.join(ROOT, "runtime.json"), JSON.stringify(rt, null, 1));

// ---- 6. 自检 ----
say("");
say("环境自检：");
const check = (label, ok) => console.log(`  ${ok ? "✓" : "✗"} ${label}`);
check("视频引擎 ffmpeg", !!ffmpeg && runOk(ffmpeg, ["-version"]));
check("配音引擎 Python + edge_tts/numpy", !!python && pyHasLibs(python));
check("浏览器 " + (chrome ? path.basename(chrome) : "（没找到）"), !!chrome);
say("");
if (rt.ready) {
  say("✓ 全部就绪。之后不需要再运行安装，AI 会自动完成剩下的事。");
} else {
  say("✗ 有项目没准备好：");
  if (!ffmpeg) say("   - 没找到 ffmpeg（WorkBuddy 一般自带；或把 ffmpeg.exe 放到 tools/ffmpeg/）");
  if (!python) say("   - 没找到带 edge_tts/numpy 的 Python（联网后会自动安装，或装了 Python 再跑一次本脚本）");
  if (!chrome) say("   - 没找到浏览器（Windows 装一个 Edge 即可）");
  process.exitCode = 1;
}
