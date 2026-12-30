// 一条龙出片：克隆配音 → 排时间轴和字幕 → 逐帧渲染 → 混音成片
// 用法：node tools/run.mjs <项目目录> [成片名] [--novoice]
//
// 引擎、字体、依赖都在技能包里，项目目录只有内容。
// 引擎脚本从技能包根调用，路径不受项目位置影响。
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flags = argv.filter(a => a.startsWith("--"));
const pos = argv.filter(a => !a.startsWith("--"));
const P = path.resolve(pos[0] || path.join(ROOT, "work"));
const NAME = pos[1] || "成片";
const nov = flags.includes("--novoice");

// 运行时信息：优先看技能包根的，再看项目里的
const rt = {};
const rtCandidates = [path.join(ROOT, "runtime.json"), path.join(P, "runtime.json")];
for (const f of rtCandidates) {
  if (existsSync(f)) {
    try { Object.assign(rt, JSON.parse(readFileSync(f, "utf8"))); } catch { }
  }
}
if (!rt.node && !rt.ffmpeg) {
  console.error("还没准备好环境。请先运行一次：node tools/setup.mjs");
  process.exit(1);
}
const NODE = rt.node || process.execPath;
const PY = rt.python || "python";
const cfg = existsSync(path.join(P, "config.json")) ? JSON.parse(readFileSync(path.join(P, "config.json"), "utf8")) : {};

function step(title, cmd, args, opts = {}) {
  console.log("\n【" + title + "】");
  const r = spawnSync(cmd, args, { stdio: "inherit", cwd: P, ...opts });
  if (r.status !== 0) {
    console.error("✗ " + title + " 失败。");
    process.exit(r.status || 1);
  }
}

const pyEnv = { ...process.env, FFMPEG: rt.ffmpeg || "", FFPROBE: rt.ffprobe || "", PYTHONIOENCODING: "utf-8", TMP: process.env.TMP || "D:/tmp", TEMP: process.env.TEMP || "D:/tmp" };

// 1. 配音（优先克隆音色，失败自动退回系统内置音色）
if (!nov && cfg.voice !== false) {
  const ref = path.join(P, "ref.wav");
  const args = [path.join(ROOT, "voice", "clone_voice.py"), P];
  if (existsSync(ref)) args.push("--ref", ref);
  step("生成配音", PY, args, { env: pyEnv });
} else {
  console.log("\n【生成配音】跳过（不做配音，只出字幕和配乐）");
}

// 2. 排时间轴 + 字幕
step("编排画面与字幕", NODE, [path.join(ROOT, "engine", "build.mjs"), P], {
  env: { ...process.env, FFMPEG: rt.ffmpeg || "", FFPROBE: rt.ffprobe || "" }
});

// 3. 逐帧渲染
step("渲染画面", NODE, [path.join(ROOT, "engine", "render.mjs"), P], {
  env: { ...process.env, FFMPEG: rt.ffmpeg || "", FFPROBE: rt.ffprobe || "", CHROME_PATH: rt.chrome || "" }
});

// 4. 混音成片
step("配音与配乐合成", PY, [path.join(ROOT, "voice", "mix.py"), P, NAME], { env: pyEnv });

console.log("\n成片已完成：" + path.join(P, "out", NAME + ".mp4"));
