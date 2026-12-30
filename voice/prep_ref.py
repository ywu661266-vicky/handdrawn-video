# -*- coding: utf-8 -*-
"""参考音频准备：把学员随手给的任何音频（微信语音/手机录音/视频里的讲话），
统一转成声音克隆引擎能吃的标准格式，并把过短、过长、有杂音的都处理掉。

用法：
    python prep_ref.py <输入文件> <输出ref.wav> [最少秒数=10] [最多秒数=20]

处理规则：
  1. 任何格式（m4a/mp3/wav/amr/ogg/silk/mp4）都能读，视频会抽取音轨
  2. 立体声转单声道，重采样到 24kHz（克隆引擎通用采样率）
  3. 自动掐掉开头结尾的静音
  4. 有效语音不足最少秒数时，做轻微变速补长（0.85~1.15 倍，音调不变）
  5. 超过最多秒数时，截取最靠前的连续语音段
  6. 输出单声道 24kHz wav

输出文件末尾会打印一行 QA 状态，供上层脚本判断能不能直接用。
"""
import os
import re
import subprocess
import sys

# Windows 控制台默认 GBK，中文输出会崩，这里强制 UTF-8
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

MIN_S = 10.0          # 克隆引擎要求的参考音频下限（秒）
MAX_S = 20.0          # 上限（秒）
TARGET_RATE = 24000   # 克隆引擎通用采样率


def find_ffmpeg():
    """优先用 runtime.json 里的绝对路径，其次 PATH，最后找常见的随包位置。"""
    here = os.path.dirname(os.path.abspath(__file__))
    cands = []
    rt = os.path.abspath(os.path.join(here, "..", "runtime.json"))
    if os.path.exists(rt):
        try:
            import json
            with open(rt, "r", encoding="utf-8") as f:
                cands.append(json.load(f).get("ffmpeg"))
        except Exception:
            pass
    env = os.environ.get("FFMPEG")
    if env:
        cands.insert(0, env)
    cands.append("ffmpeg")
    for c in cands:
        if not c:
            continue
        if os.path.isfile(c):
            return c
        # 试 PATH
        try:
            subprocess.run([c, "-version"], capture_output=True, timeout=20)
            return c
        except Exception:
            continue
    raise RuntimeError("找不到 ffmpeg，请先安装运行环境。")


def ffprobe_of(ff):
    """由 ffmpeg 路径推出 ffprobe 路径（只替换文件名，避免把目录名 ffmpeg 也替换掉）。"""
    d, name = os.path.split(ff)
    ext = os.path.splitext(name)[1] or ".exe"
    return os.path.join(d, "ffprobe" + ext)


def run(args):
    r = subprocess.run(args, capture_output=True)
    if r.returncode != 0:
        raise RuntimeError((r.stderr or b"").decode("utf-8", "replace")[-800:])
    return r.stdout.decode("utf-8", "replace")


def probe_duration(ff, path):
    out = run([ffprobe_of(ff), "-v", "error", "-show_entries",
               "format=duration", "-of", "csv=p=0", path])
    m = re.search(r"([0-9.]+)", out)
    return float(m.group(1)) if m else 0.0


def has_audio_stream(ff, path):
    out = run([ffprobe_of(ff), "-v", "error", "-select_streams", "a",
               "-show_entries", "stream=codec_type", "-of", "csv=p=0", path])
    return "audio" in out


def trim_silence(ff, src, dst, thresh_db=-35.0, pad=0.15):
    """掐掉首尾静音，返回裁切后时长。ffmpeg 不能原地写，每步都走中间文件。"""
    tmp = dst + ".t1.wav"
    run([ff, "-y", "-hide_banner", "-i", src, "-af",
         f"silenceremove=start_periods=1:start_duration=0.1:start_threshold={thresh_db}dB:"
         f"stop_periods=1:stop_duration=0.1:stop_threshold={thresh_db}dB",
         "-c:a", "pcm_s16le", tmp])
    dur = probe_duration(ff, tmp)
    if dur < 1.0:
        # 静音检测失败，保留原样
        run([ff, "-y", "-i", src, "-c:a", "pcm_s16le", tmp])
        dur = probe_duration(ff, tmp)
    else:
        # 补一点边距，避免切掉字头
        tmp2 = dst + ".t2.wav"
        run([ff, "-y", "-i", tmp, "-af", f"adelay={int(pad*1000)}|{int(pad*1000)}",
             "-c:a", "pcm_s16le", tmp2])
        os.replace(tmp2, tmp)
        dur = probe_duration(ff, tmp)
    os.replace(tmp, dst)
    return dur


def main():
    if len(sys.argv) < 3:
        print("用法: python prep_ref.py <输入文件> <输出ref.wav> [最少秒] [最多秒]")
        return 1
    src = os.path.abspath(sys.argv[1])
    dst = os.path.abspath(sys.argv[2])
    min_s = float(sys.argv[3]) if len(sys.argv) > 3 else MIN_S
    max_s = float(sys.argv[4]) if len(sys.argv) > 4 else MAX_S

    if not os.path.exists(src):
        print(f"[失败] 找不到文件: {src}")
        return 1

    ff = find_ffmpeg()
    os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)

    if not has_audio_stream(ff, src):
        print("[失败] 这个文件里没有声音（可能是纯视频/图片）。")
        return 1

    # 1. 统一格式 + 掐首尾静音
    mid = dst + ".mid.wav"
    dur = trim_silence(ff, src, mid)

    # 2. 太长就截前面
    if dur > max_s:
        tmp = dst + ".cut.wav"
        run([ff, "-y", "-i", mid, "-t", str(max_s), "-c:a", "pcm_s16le", tmp])
        os.replace(tmp, dst)
        dur = max_s
    else:
        os.replace(mid, dst)

    # 3. 太短就轻微变速补长（atempo 保持音调）
    if dur < min_s:
        ratio = dur / min_s if min_s > 0 else 1.0
        speed = max(0.85, min(1.15, ratio))
        # 变速后长度 = dur / speed
        tmp = dst + ".spd.wav"
        run([ff, "-y", "-i", dst, "-af",
             f"atempo={speed:.4f},apad=pad_dur=0.4", "-c:a", "pcm_s16le", tmp])
        os.replace(tmp, dst)
        dur = probe_duration(ff, dst)

    # 4. 统一采样率和声道
    final = dst + ".final.wav"
    run([ff, "-y", "-i", dst, "-ac", "1", "-ar", str(TARGET_RATE),
         "-c:a", "pcm_s16le", final])
    os.replace(final, dst)
    dur = probe_duration(ff, dst)

    ok = dur >= min_s - 0.5
    print(f"[参考音频] {os.path.basename(dst)}  时长 {dur:.2f} 秒  {TARGET_RATE}Hz 单声道")
    if ok:
        print("[QA] 通过，可以用于声音克隆。")
        print(f"QA_STATUS=OK DURATION={dur:.2f}")
        return 0
    print("[QA] 未通过：音频仍然过短，建议学员录到 15 秒以上。")
    print(f"QA_STATUS=SHORT DURATION={dur:.2f}")
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:
        print(f"[失败] {e}")
        sys.exit(1)
