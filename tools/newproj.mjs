// 新建一个视频项目。
//
// 架构说明：引擎、字体、依赖全部留在技能包里，项目目录只放"内容"（配置、稿子、参考音、产出）。
// 原因：Windows 上复制 22MB 字体和几百兆 node_modules 会触发系统限制直接把 Node 进程杀掉，
// 学员看到的是"建项目失败"且没有任何提示。这里一个字节都不复制，从根上避开这个问题。
//
// 用法：node tools/newproj.mjs <项目目录> [项目名]
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = process.argv[2];
const P = path.resolve(arg || path.join(ROOT, "work", "视频" + new Date().toISOString().slice(0, 10).replace(/-/g, "")));
const name = process.argv[3] || path.basename(P);

// 只建目录和几个小文本文件
mkdirSync(P, { recursive: true });
mkdirSync(path.join(P, "voice"), { recursive: true });   // 逐句配音 wav 落这里
mkdirSync(path.join(P, "out"), { recursive: true });     // 成片落这里

// 配置：第一次用模板，之后保留学员自己的改动
const cfgPath = path.join(P, "config.json");
if (!existsSync(cfgPath)) {
  const tpl = path.join(ROOT, "templates", "config.json");
  writeFileSync(cfgPath, existsSync(tpl) ? readFileSync(tpl, "utf8") : JSON.stringify({ theme: "chalkboard", transition: "canvas" }, null, 1), "utf8");
}

// 稿子：第一次给示例，之后保留学员写的
const linesPath = path.join(P, "lines.json");
if (!existsSync(linesPath)) {
  const tpl = path.join(ROOT, "templates", "lines.example.json");
  writeFileSync(linesPath, existsSync(tpl) ? readFileSync(tpl, "utf8") : "[]", "utf8");
}

// 运行时信息：告诉脚本引擎和素材在哪儿
const rtPath = path.join(P, "runtime.json");
const rt = existsSync(path.join(ROOT, "runtime.json"))
  ? JSON.parse(readFileSync(path.join(ROOT, "runtime.json"), "utf8").replace(/^\uFEFF/, ""))
  : {};
rt.skillRoot = ROOT;
writeFileSync(rtPath, JSON.stringify(rt, null, 1), "utf8");

console.log("项目已就绪：" + P);
