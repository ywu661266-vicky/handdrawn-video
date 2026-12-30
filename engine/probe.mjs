// 调试：在一段时间点上看某个场景里各元素的实际可见状态
// 用法: node probe.mjs <项目目录> <时间秒> [场景序号]
import path from "node:path";
import { pathToFileURL } from "node:url";
import { launchBrowser } from "./chrome.mjs";

const P = path.resolve(process.argv[2] || ".");
const T = +process.argv[3] || 5;
const SC = +(process.argv[4] || 0);

const browser = await launchBrowser();
const page = await browser.newPage();
page.on("pageerror", e => console.error("页面报错:", e.message));
// 必须跟 render.mjs 一样：关掉 runtime.js 自己的动画循环，否则会覆盖我们手动 seek 的状态
await page.evaluateOnNewDocument(() => { window.__PV_RENDER__ = true; });
await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(P + "/index.html").href, { waitUntil: "load" });
await page.evaluate(async () => { await document.fonts.ready; });
await page.evaluate(t => window.seek(t), T);

const info = await page.evaluate((sc) => {
  const secs = [...document.querySelectorAll("section.scene")];
  const s = secs[sc];
  if (!s) return { err: "no scene " + sc };
  const cs = getComputedStyle(s);
  const out = { sceneRect: s.getBoundingClientRect().toJSON(), sceneStyle: { display: cs.display, opacity: cs.opacity, visibility: cs.visibility, zIndex: cs.zIndex, overflow: cs.overflow, transform: cs.transform }, items: [] };
  s.querySelectorAll(".a").forEach(el => {
    const c = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    out.items.push({
      cls: el.className, at: el.dataset.at, fx: el.dataset.fx,
      opacity: c.opacity, visibility: c.visibility, display: c.display,
      color: c.color, filter: c.filter.slice(0, 40),
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      text: (el.textContent || "").trim().slice(0, 30)
    });
  });
  // 字幕
  const cap = document.querySelector("#cap");
  if (cap) { const c = getComputedStyle(cap); out.cap = { opacity: c.opacity, text: (cap.textContent || "").trim().slice(0, 30) }; }
  return out;
}, SC);

console.log(JSON.stringify(info, null, 1));
await browser.close();
