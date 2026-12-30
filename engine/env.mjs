// 运行时路径解析：优先读项目根的 runtime.json，其次环境变量，最后退回 PATH。
// 这样学员电脑上没装 ffmpeg / Node / Python 也能跑（安装脚本会把绝对路径写进 runtime.json）。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let R = {};
const rj = path.join(ROOT, "runtime.json");
if (existsSync(rj)) {
  try {
    // Windows 的 PowerShell 写文件常带 UTF-8 BOM，JSON.parse 遇到 BOM 直接报错。
    // 先剥掉 BOM 再解析。
    R = JSON.parse(readFileSync(rj, "utf8").replace(/^\uFEFF/, ""));
  } catch { }
}
export const RT = R;
export const FFMPEG = R.ffmpeg || process.env.FFMPEG || "ffmpeg";
export const FFPROBE = R.ffprobe || process.env.FFPROBE || "ffprobe";
export const PYTHON = R.python || process.env.PYTHON || "python";
export const NODE = R.node || process.execPath;
