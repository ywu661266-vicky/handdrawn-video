// 找浏览器 + 用 Node 22 自带 WebSocket 直接走 Chrome DevTools Protocol（CDP）驱动截图。
// 不依赖 puppeteer / 任何 npm 包，让技能包体积压到 3MB 以内，运行时复用 WorkBuddy 自带的 Edge/Chrome。
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT, RT } from "./env.mjs";

const pf = k => (process.env[k] || "").replace(/\\/g, "/");

const candidates = () => [
  process.env.CHROME_PATH, RT.chrome,
  // Windows
  pf("ProgramFiles") + "/Microsoft/Edge/Application/msedge.exe",
  pf("ProgramFiles(x86)") + "/Microsoft/Edge/Application/msedge.exe",
  pf("LOCALAPPDATA") + "/Microsoft/Edge/Application/msedge.exe",
  pf("ProgramFiles") + "/Google/Chrome/Application/chrome.exe",
  pf("ProgramFiles(x86)") + "/Google/Chrome/Application/chrome.exe",
  pf("LOCALAPPDATA") + "/Google/Chrome/Application/chrome.exe",
  pf("ProgramFiles") + "/Chromium/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  // mac
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  // Linux
  "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  "/usr/bin/microsoft-edge",
].filter(Boolean);

export function findChrome() {
  const hit = candidates().find(p => { try { return existsSync(p); } catch { return false; } });
  if (!hit) {
    console.error("找不到浏览器（Edge / Chrome / Chromium 都没找到）。");
    console.error("Windows 10/11 自带 Edge，一般在 C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe。");
    console.error("可以手动指定环境变量 CHROME_PATH 指向浏览器 exe 后重试。");
    process.exit(1);
  }
  return hit;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// 极简 CDP 客户端：请求/响应按 id 配对，事件按 method（带 sessionId 时按 method:sessionId）分发。
class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = {};
    // 注意：wsConnect 已经 await 过 open，构造时连接往往已是 OPEN，必须立即置 ready，否则命令只进队列不发送
    this.ready = (typeof ws.readyState === "number") ? ws.readyState === 1 : true;
    this.queue = [];
    ws.addEventListener("open", () => { this.ready = true; for (const o of this.queue) this.ws.send(JSON.stringify(o)); this.queue.length = 0; });
    ws.addEventListener("message", e => { try { this._on(JSON.parse(String(e.data))); } catch (err) { console.error("CDP 消息解析失败:", err.message); } });
    ws.addEventListener("error", () => {});
  }
  _on(msg) {
    if (typeof msg.id === "number") {
      const p = this.pending.get(msg.id);
      if (p) { this.pending.delete(msg.id); p(msg); }
    } else if (msg.method) {
      const key = msg.sessionId ? msg.method + ":" + msg.sessionId : msg.method;
      const h = this.handlers[key] || this.handlers[msg.method];
      if (h) h(msg.params);
    }
  }
  on(method, sessionId, cb) {
    if (sessionId) this.handlers[method + ":" + sessionId] = cb;
    else this.handlers[method] = cb;
  }
  call(method, params = {}, sessionId = null) {
    const id = ++this.id;
    const obj = { id, method, params: params || {} };
    if (sessionId) obj.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, m => {
        if (m.error) reject(new Error((m.error.message) || JSON.stringify(m.error)));
        else resolve(m.result);
      });
      const wire = JSON.stringify(obj);
      if (this.ready) this.ws.send(wire); else this.queue.push(obj);
    });
  }
}

async function wsConnect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res);
    ws.addEventListener("error", e => rej(e));
  });
  return ws;
}

async function launchBrowser() {
  const exe = findChrome();
  let proc = null, wsUrl = null;
  for (const port of [9222, 9223, 9224, 9225, 9226, 9227, 9228, 9229, 9230, 9231, 9232]) {
    const ud = path.join(os.tmpdir(), "pv-chrome-" + Math.random().toString(36).slice(2));
    const args = [
      "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
      "--hide-scrollbars", "--force-color-profile=srgb", "--allow-file-access-from-files",
      "--font-render-hinting=none", "--remote-debugging-port=" + port,
      "--user-data-dir=" + ud, "about:blank"
    ];
    const p = spawn(exe, args, { stdio: ["ignore", "pipe", "pipe"] });
    let url = null;
    const onData = d => {
      const m = d.toString().match(/DevTools listening on (ws:\/\/[^\s'"]+)/i);
      if (m) url = m[1];
    };
    p.stderr.on("data", onData);
    p.stdout.on("data", onData);
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (p.exitCode !== null) break;     // 进程已退出，换端口
      if (url) break;                      // 已拿到 DevTools 地址
      await sleep(150);
    }
    if (url) { proc = p; wsUrl = url; break; }
    try { p.kill(); } catch { }
  }
  if (!proc) throw new Error("无法启动浏览器（Edge/Chrome 启动失败，检查是否被占用或未安装）");
  const ws = await wsConnect(wsUrl);
  const cdp = new CDP(ws);

  async function newPage() {
    const { targetId } = await cdp.call("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.call("Target.attachToTarget", { targetId, flatten: true });
    await cdp.call("Page.enable", {}, sessionId);
    await cdp.call("Runtime.enable", {}, sessionId);
    const page = {
      sessionId,
      send(method, params) { return cdp.call(method, params, sessionId); },
      on(event, cb) {
        if (event === "pageerror") cdp.on("Runtime.exceptionThrown", sessionId, p => {
          const ex = p.exceptionDetails;
          cb({ message: (ex && (ex.exception && ex.exception.description) || ex.text) || "页面错误" });
        });
      },
      async evaluate(fn, ...args) {
        const expr = `(${fn.toString()})(${args.map(a => JSON.stringify(a)).join(",")})`;
        const r = await cdp.call("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }, sessionId);
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
        return r.result && r.result.value;
      },
      async evaluateOnNewDocument(fn) {
        await cdp.call("Page.addScriptToEvaluateOnNewDocument", { source: "(" + fn.toString() + ")()" }, sessionId);
      },
      async setViewport({ width, height, deviceScaleFactor = 1 }) {
        await cdp.call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false, isMobile: false }, sessionId);
      },
      async goto(url, { waitUntil = "load" } = {}) {
        await cdp.call("Page.navigate", { url }, sessionId);
        if (waitUntil === "load") {
          for (let i = 0; i < 120; i++) {
            const rs = await this.evaluate(() => document.readyState);
            if (rs === "complete" || rs === "interactive") break;
            await sleep(100);
          }
        }
      },
      createCDPSession() { return { send: (m, p) => cdp.call(m, p, sessionId) }; }
    };
    return page;
  }

  async function close() {
    try { await cdp.call("Browser.close"); } catch {}
    try { ws.close(); } catch {}
    try { proc.kill(); } catch {}
  }
  return { newPage, close };
}

export { launchBrowser };
