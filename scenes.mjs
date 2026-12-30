// 通用手绘风场景库（数据驱动）：画面由 lines.json 每行的字段决定，不写死内容。
// lines.json 每行是一个对象：{ "say": "这一句旁白", "scene": "场景类型", ...该类型的参数 }
// 场景类型见 references/场景字段表.md：big / text / bullets / cards / flow / compare / quote / icons / stat / timeline / terminal / outro
import { readFileSync } from "node:fs";
import { A, R, ICON, W, H, LAND, ACC, INK, GRAY, sk, hand, write, head, note } from "./engine/lib.mjs";

const RAW = JSON.parse(readFileSync(process.env.PV_LINES || new URL("./lines.json", import.meta.url), "utf8"));
const rows = RAW.map(e => (typeof e === "string" ? { say: e } : e));

// ---- 版面常量（横版 1920×1080 / 竖版 1080×1440 通用）----
const M = LAND ? 110 : 80;                 // 左右边距
const TOP = LAND ? 300 : 330;              // 舞台顶（标题之下）
const BOT = LAND ? 930 : 1220;             // 舞台底（字幕之上）
const CW = W - 2 * M;                      // 内容宽
const F = LAND ? 1 : 0.62;                 // 缩放系数（竖版字更小）

// ---- 工具 ----
const S = (inner, at, d, out) => sk(inner, A({ at, fx: "draw", d, out }));
const ON = (x, y, inner, at, fx = "up", st = "") => `<div ${A({ at, fx, pen: false })} style="position:absolute;left:${x}px;top:${y}px;${st}">${inner}</div>`;
const T = (x, y, text, at, size, o = {}) => write(x, y, text, at, { size, ...o });
const plain = s => String(s ?? "").replace(/<[^>]+>/g, "");
const wid = s => [...plain(s)].reduce((n, ch) => n + (/[A-Za-z0-9.,:;'"]/.test(ch) ? .56 : 1), 0);   // 估算手写字宽度（em）
const cx = (text, size) => Math.round((W - wid(text) * size) / 2);                                   // 居中
// 元素出现时间：给了关键词就按旁白念到该词的时刻，没给就按本场时长均分
const atOf = (c, i, n, kw) => {
  if (kw) { try { return c.at(kw); } catch { } }
  const d = Math.max(1.2, c.ve - c.vs);
  return c.vs + d * (i + .2) / Math.max(1, n);
};
// 自动折行：按可用宽度切行
const wrap = (text, size, maxW) => {
  const out = []; let cur = "";
  for (const ch of plain(text)) {
    if (wid(cur + ch) * size > maxW && cur) { out.push(cur); cur = ch; }
    else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
};
const kwOf = (row, i) => row.kw?.[i] || (Array.isArray(row.items) && row.items[i] && (row.items[i].kw || row.items[i].at)) || null;
const txtOf = it => (typeof it === "string" ? it : (it?.t ?? it?.title ?? ""));
const iconOf = it => (typeof it === "object" && it?.icon) || null;

// ================= 场景类型 =================
const MAP = {

  // 大字强调：转折、金句
  big: (row, c) => {
    const t = atOf(c, 0, 1, row.kw?.[0]);
    const size = Math.round((row.bigSize || (LAND ? 150 : 92)) * (row.bigScale || 1));
    const big = row.big || plain(row.title);
    const y = LAND ? 470 : 560;
    // 放射线画在字的四周（半径按字宽算），不压到字上
    const burstR = Math.round(wid(big) * size * .52) + 30;
    return head(c, row.tag, row.title || "") +
      S(R.burst(W / 2, y + size * .32, burstR, 7, { color: ACC }), t - .1, .6) +
      T(cx(big, size), y, big, t, size, { color: ACC }) +
      (row.sub ? T(cx(row.sub, Math.round(44 * F)), y + size * 1.08, row.sub, t + .5, Math.round(44 * F), { color: GRAY }) : "");
  },

  // 陈述句：观点、金句，配荧光笔/下划线
  text: (row, c) => {
    const t0 = atOf(c, 0, 1, row.kw?.[0]);
    const size = Math.round((row.size || 54) * F);
    const lines = wrap(row.text || plain(row.title), size, CW * .86);
    const lh = Math.round(size * 1.55);
    const y0 = LAND ? 420 : 470;
    return head(c, row.tag, row.title || "") +
      lines.map((l, i) => T(M + 20, y0 + i * lh, l, t0 + i * .18, size)).join("") +
      (row.underline !== false
        ? S(R.under(M + 20, y0 + (lines.length - 1) * lh - size * .18, M + 20 + wid(lines[lines.length - 1]) * size, { color: ACC }), t0 + lines.length * .18, .45)
        : "");
  },

  // 要点列表：3-5 条
  bullets: (row, c) => {
    const items = row.items || [];
    const n = items.length;
    const t0 = c.vs + .15;
    const maxW = CW * .74;
    const size = Math.round(Math.min((row.size || 54) * F, maxW / Math.max(4, Math.max(...items.map(i => wid(txtOf(i)))))));
    const gap = Math.min(Math.round(size * 2.25), Math.round((BOT - TOP - 60) / Math.max(1, n)));
    const y0 = TOP + Math.max(0, Math.round((BOT - TOP - gap * n) / 2));
    let out = head(c, row.tag, row.title || "");
    items.forEach((it, i) => {
      const t = atOf(c, i, n, kwOf(row, i));
      const y = y0 + i * gap;
      const num = i + 1;
      out += S(R.ell(M + 46, y + size * .42, size * .78, size * .78, { color: ACC }), t, .35) +
        T(M + 46 - wid(String(num)) * size * .5 * .5, y + size * .16, String(num), t + .1, Math.round(size * .62), { color: ACC }) +
        T(M + 46 + size * .62, y + size * .12, txtOf(it), t + .05, size);
    });
    return out;
  },

  // 并列卡片：2-4 张
  cards: (row, c) => {
    const cards = row.cards || row.items || [];
    const n = cards.length, gap = Math.round(40 * F);
    const cw = Math.round((CW - gap * (n - 1)) / n);
    const ch = Math.round(Math.min(430 * F, (BOT - TOP - 40)));
    const y = TOP + Math.round((BOT - TOP - ch) / 2) + 20;
    const t0 = c.vs + .15;
    let out = head(c, row.tag, row.title || "");
    cards.forEach((cd, i) => {
      const t = atOf(c, i, n, kwOf(row, i));
      const x = M + i * (cw + gap);
      const ic = (typeof cd === "object" && cd.icon) ? cd.icon : null;
      const title = typeof cd === "object" ? (cd.t || cd.title || "") : "";
      const desc = typeof cd === "object" ? (cd.d || cd.desc || "") : "";
      out += S(R.rect(x, y, cw, ch), t, .5) +
        (ic && ICON[ic] ? S(ICON[ic](x + cw / 2, y + ch * .3, Math.round(96 * F), ACC), t + .15, .5) : "") +
        T(x + Math.round(cw / 2 - wid(title) * Math.round(40 * F) / 2), y + ch * .52, title, t + .25, Math.round(40 * F), { color: ACC }) +
        (desc ? wrap(desc, Math.round(30 * F), cw - 50).map((l, k) =>
          T(x + 25, y + ch * .66 + k * Math.round(40 * F), l, t + .35 + k * .1, Math.round(30 * F), { color: GRAY })).join("") : "");
    });
    return out;
  },

  // 流程：3-5 步
  flow: (row, c) => {
    const steps = row.steps || row.items || [];
    const n = steps.length;
    const t0 = c.vs + .15;
    const y = LAND ? 560 : 700;
    const span = CW - 160;
    const step = n > 1 ? span / (n - 1) : 0;
    let out = head(c, row.tag, row.title || "");
    steps.forEach((st, i) => {
      const t = atOf(c, i, n, kwOf(row, i));
      const x = M + 80 + i * step;
      const label = txtOf(st);
      const size = Math.round(Math.min(46 * F, (step * .92) / Math.max(3, wid(label))));
      out += S(R.ell(x, y, 78 * F, 78 * F, { color: ACC }), t, .4) +
        T(x - wid(String(i + 1)) * size * .5, y - size * .58, String(i + 1), t + .08, Math.round(size * .72), { color: ACC }) +
        T(x - wid(label) * size / 2, y + 70 * F, label, t + .12, size);
      if (i < n - 1) out += S(R.arrow([[x + 52 * F, y], [x + step - 52 * F, y]], { w: 4 }), t + .18, .35);
    });
    return out;
  },

  // 前后对比
  compare: (row, c) => {
    const L = row.left || { label: "以前", items: [] }, R2 = row.right || { label: "现在", items: [] };
    const t0 = c.vs + .15;
    const bw = Math.round((CW - 220) / 2);
    const bh = Math.round(BOT - TOP - 60);
    const y = TOP + 40;
    const size = Math.round(40 * F);
    const box = (x, data, good) => {
      const items = data.items || [];
      let o = S(R.rect(x, y, bw, bh), t0, .5);
      items.forEach((it, i) => {
        const t = t0 + .3 + i * .35;
        const yy = y + 90 + i * Math.round(size * 1.9);
        if (yy > y + bh - 40) return;
        o += (good ? S(R.check(x + 46, yy, .9, { color: ACC }), t, .3) : S(R.cross(x + 46, yy, 18, { color: GRAY }), t, .3)) +
          T(x + 92, yy - size * .1, txtOf(it), t + .05, size);
      });
      o += T(x + 28, y + 22, data.label || "", t0 + .1, Math.round(46 * F), { color: good ? ACC : GRAY });
      return o;
    };
    return head(c, row.tag, row.title || "") +
      box(M, L, false) +
      box(M + bw + 220, R2, true) +
      S(R.arrow([[M + bw + 50, y + bh / 2], [M + bw + 170, y + bh / 2]], { w: 5, color: ACC }), t0 + .4, .4);
  },

  // 便利贴强调
  quote: (row, c) => {
    const t = atOf(c, 0, 1, row.kw?.[0]);
    const text = row.text || plain(row.title);
    const size = Math.round((row.size || 46) * F);
    const lines = wrap(text, size, CW * .62);
    const w = Math.round(CW * .68), h = Math.round(lines.length * size * 1.6 + 70);
    const x = Math.round((W - w) / 2), y = Math.round((TOP + BOT) / 2 - h / 2);
    return head(c, row.tag, row.title || "") +
      note(x, y, w, lines.map((l, i) => `<div style="line-height:1.5">${l}</div>`).join(""), A({ at: t, fx: "pop", pen: false }), { size, r: -2 }) +
      S(R.under(x + 30, y + h + 26, x + w - 90, { color: ACC }), t + .3, .4);
  },

  // 图标墙
  icons: (row, c) => {
    const items = row.items || [];
    const n = items.length, cols = Math.min(n, LAND ? 4 : 3);
    const rowsN = Math.ceil(n / cols);
    const cellW = CW / cols, cellH = Math.min((BOT - TOP) / rowsN, 260 * F);
    const t0 = c.vs + .15;
    let out = head(c, row.tag, row.title || "");
    items.forEach((it, i) => {
      const t = atOf(c, i, n, kwOf(row, i));
      const col = i % cols, rw = Math.floor(i / cols);
      const cx0 = M + cellW * (col + .5);
      const cy0 = TOP + cellH * rw + cellH * .38;
      const ic = iconOf(it) || "star";
      const label = txtOf(it);
      out += S(ICON[ic] && ICON[ic] ? ICON[ic](cx0, cy0, Math.round(110 * F), ACC) : ICON.star(cx0, cy0, Math.round(110 * F), ACC), t, .5) +
        T(cx0 - wid(label) * Math.round(36 * F) / 2, cy0 + 76 * F, label, t + .15, Math.round(36 * F));
    });
    return out;
  },

  // 大数字
  stat: (row, c) => {
    const t = atOf(c, 0, 1, row.kw?.[0]);
    const num = row.big || "0";
    const size = Math.round((row.bigSize || 210) * F);
    const y = LAND ? 400 : 520;
    const w = wid(num) * size;
    return head(c, row.tag, row.title || "") +
      S(R.circle(W / 2, y + size * .38, w * .62 + 60, size * .78, { color: ACC }), t - .1, .6) +
      T(cx(num, size), y, num, t, size, { color: ACC }) +
      (row.unit ? T(W / 2 + w * .5 + 20, y + size * .42, row.unit, t + .3, Math.round(48 * F), { color: ACC }) : "") +
      (row.desc ? T(cx(row.desc, Math.round(42 * F)), y + size * .95, row.desc, t + .5, Math.round(42 * F), { color: GRAY }) : "");
  },

  // 时间线
  timeline: (row, c) => {
    const steps = row.steps || row.items || [];
    const n = steps.length;
    const y = LAND ? 600 : 760;
    const x0 = M + 60, x1 = W - M - 60;
    const t0 = c.vs + .15;
    let out = head(c, row.tag, row.title || "") + S(R.line(x0, y, x1, y, { w: 4 }), t0, .7);
    steps.forEach((st, i) => {
      const t = atOf(c, i, n, kwOf(row, i));
      const x = n > 1 ? x0 + (x1 - x0) * i / (n - 1) : (x0 + x1) / 2;
      const label = txtOf(st);
      const desc = typeof st === "object" ? (st.d || "") : "";
      const size = Math.round(38 * F);
      const up = i % 2 === 0;
      out += S(R.ell(x, y, 34 * F, 34 * F, { color: ACC }), t, .3) +
        T(x - wid(label) * size / 2, up ? y - 100 * F : y + 40 * F, label, t + .05, size) +
        (desc ? T(x - wid(desc) * Math.round(28 * F) / 2, up ? y - 56 * F : y + 86 * F, desc, t + .1, Math.round(28 * F), { color: GRAY }) : "");
    });
    return out;
  },

  // 命令/操作行
  terminal: (row, c) => {
    const lines = row.lines || row.items || [];
    const t0 = c.vs + .15;
    const size = Math.round((row.size || 40) * F);
    const bw = Math.round(CW * .82), bh = Math.round(Math.min((BOT - TOP - 40), lines.length * size * 1.7 + 90));
    const x = Math.round((W - bw) / 2), y = TOP + 20;
    let out = head(c, row.tag, row.title || "") +
      S(R.rect(x, y, bw, bh), t0, .5) +
      S(R.line(x, y + 54, x + bw, y + 54, { w: 3, color: GRAY }), t0 + .1, .3) +
      [0, 1, 2].map(i => S(R.ell(x + 34 + i * 30, y + 27, 18, 18, { color: GRAY }), t0 + .12 + i * .05, .2)).join("");
    lines.forEach((l, i) => {
      const t = t0 + .25 + i * .16;
      const text = plain(typeof l === "string" ? l : (l?.t || ""));
      out += T(x + 34, y + 82 + i * Math.round(size * 1.7), text, t, size);
    });
    return out;
  },

  // 收尾
  outro: (row, c) => {
    const t = atOf(c, 0, 1, row.kw?.[0]);
    const big = row.big || "谢谢观看";
    const size = Math.round((row.bigSize || 120) * F);
    const y = LAND ? 430 : 560;
    let out = head(c, row.tag, row.title || "") +
      S(R.circle(W / 2, y + size * .34, wid(big) * size * .62, size * .92, { color: ACC }), t - .1, .6) +
      T(cx(big, size), y, big, t, size, { color: ACC });
    if (row.footer) {
      const fs = Math.round(44 * F);
      const lines = wrap(row.footer, fs, CW * .7);
      out += lines.map((l, i) => T(cx(l, fs), y + size * 1.05 + i * Math.round(fs * 1.5), l, t + .4 + i * .15, fs, { color: GRAY })).join("");
    }
    return out;
  },
};

// 兜底：没写 scene 就按要点列表处理；未知类型也回落到要点列表（保证不崩）
export const SCENES = rows.map(r => (c) => {
  const fn = MAP[r.scene] || MAP.bullets;
  try { return fn(r, c); }
  catch (e) { return head(c, r.tag, r.title || "") + T(M + 20, TOP + 60, plain(r.say || ""), c.vs + .2, Math.round(44 * F)); }
});

// ---- 无限画布排布（transition = "canvas" 时生效）----
// 每场是一块独立白板，放在无限画布的某个格子。镜头按顺序在格子间平移缩放。
// 排布原则：开场与收尾放对角，中段主体走"之字形"，镜头轨迹自然形成由远及近的推进感。
const OPEN = new Set(["open", "title", "intro"]);
const CLOSE = new Set(["outro", "end"]);
export const LAYOUT = (() => {
  const n = rows.length;
  if (!n) return [];
  const COLS = Math.max(2, Math.min(4, Math.ceil(Math.sqrt(n))));
  const ROWS = Math.ceil(n / COLS);

  // 先定开场和收尾的位置
  let head_i = rows.findIndex(r => OPEN.has(r.scene));
  let tail_i = -1;
  for (let i = n - 1; i >= 0; i--) { if (CLOSE.has(rows[i].scene)) { tail_i = i; break; } }
  if (head_i < 0) head_i = 0;
  if (tail_i < 0) tail_i = n - 1;
  if (tail_i === head_i) tail_i = (head_i + 1) % n;

  const pos = new Array(n).fill(null);
  pos[head_i] = [0, 0];
  pos[tail_i] = [COLS - 1, ROWS - 1];

  // 之字形格子顺序：第 0 行从左到右，第 1 行从右到左，交替
  const cells = [];
  for (let r = 0; r < ROWS; r++) {
    const cols = [...Array(COLS).keys()];
    if (r % 2 === 1) cols.reverse();
    for (const c of cols) cells.push([c, r]);
  }

  // 把开场和收尾占掉的格子从候选里去掉，其余按之字形顺序填
  const taken = new Set([pos[head_i].join(","), pos[tail_i].join(",")]);
  const free = cells.filter(([c, r]) => !taken.has(`${c},${r}`));
  let k = 0;
  for (let i = 0; i < n; i++) {
    if (pos[i]) continue;
    pos[i] = free[k] || [i % COLS, Math.floor(i / COLS)];
    k++;
  }
  return pos;
})();
