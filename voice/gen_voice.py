# 用 edge-tts（免费）给 lines.json 每句配音 → 后处理（去首尾静音、压停顿、48k 单声道）→ voice/sNN.wav
# 用法: python voice/gen_voice.py [音色] [语速] [项目目录]
#   音色默认 zh-CN-XiaoxiaoNeural（女声，讲解自然）
#   其它可换：zh-CN-XiaoyiNeural(活泼) zh-CN-YunxiNeural(男声阳光) zh-CN-YunjianNeural(男声浑厚)
#             zh-CN-XiaoshuangNeural(童声) zh-CN-liaoning-XiaobeiNeural(东北口音)
#   语速默认 +10%，慢一点用 +0%
import asyncio, json, os, re, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).parent.resolve()
P = Path(sys.argv[3]).resolve() if len(sys.argv) > 3 else HERE.parent
VOICE = sys.argv[1] if len(sys.argv) > 1 else "zh-CN-XiaoxiaoNeural"
RATE = sys.argv[2] if len(sys.argv) > 2 else "+10%"

# ffmpeg / ffprobe：环境变量 → 项目根 runtime.json → PATH
_rt = {}
for _p in (P / "runtime.json", HERE.parent / "runtime.json"):
    if _p.exists():
        try:
            _rt = json.load(open(_p, encoding="utf-8")); break
        except Exception: pass
FF = os.environ.get("FFMPEG") or _rt.get("ffmpeg") or "ffmpeg"
FP = os.environ.get("FFPROBE") or _rt.get("ffprobe") or "ffprobe"

import edge_tts

# 去首尾静音 + 句中 >0.32s 停顿压到 0.26s + 48k 单声道
TRIM = "silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse"
GAP = "silenceremove=stop_periods=-1:stop_duration=0.32:stop_threshold=-42dB:stop_silence=0.26"


def dur(f):
    r = subprocess.run([FP, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(f)],
                       capture_output=True, text=True)
    return float(r.stdout.strip())


def say_text(e):
    """lines.json 每项：字符串，或 {"say": "旁白", "sub": "字幕"}（也支持 {显示|读法}）"""
    if isinstance(e, dict):
        t = e.get("say", e.get("text", ""))
    else:
        t = e
    return re.sub(r"\{([^|}]*)\|([^}]*)\}", r"\2", t)      # 配音念竖线后面那个


async def tts(text, mp3, tries=3):
    last = None
    for i in range(tries):
        try:
            c = edge_tts.Communicate(text, VOICE, rate=RATE)
            await c.save(str(mp3))
            if mp3.exists() and mp3.stat().st_size > 1024:
                return
            last = "返回内容为空"
        except Exception as e:
            last = str(e)
        await asyncio.sleep(1.2 * (i + 1))
    raise RuntimeError(f"语音合成失败（已重试 {tries} 次）：{last}")


def post(src, dst):
    subprocess.run([FF, "-y", "-loglevel", "error", "-i", str(src), "-af", f"{TRIM},{GAP}",
                    "-ar", "48000", "-ac", "1", str(dst)], check=True)


def main():
    lines = json.loads((P / "lines.json").read_text(encoding="utf-8"))
    vd = P / "voice"; raw = P / "voice_raw"
    vd.mkdir(exist_ok=True); raw.mkdir(exist_ok=True)
    total, cached, made = 0.0, 0, 0
    for i, e in enumerate(lines):
        text = say_text(e)
        if not text.strip():
            print(f"s{i + 1:02d} 跳过（没有旁白文本）", flush=True); continue
        n = i + 1
        mp3 = raw / f"s{n:02d}.mp3"; wav = vd / f"s{n:02d}.wav"
        if wav.exists() and wav.stat().st_size > 2000:      # 已有配音就复用（改稿重跑更快）
            d = dur(wav); total += d; cached += 1
            print(f"s{n:02d} {d:.2f}s  {text[:18]}（复用）", flush=True); continue
        asyncio.run(tts(text, mp3))
        post(mp3, wav)
        d = dur(wav); total += d; made += 1
        print(f"s{n:02d} {d:.2f}s  {text[:18]}", flush=True)
    print(f"完成：{made} 句新配音，{cached} 句复用，共 {total:.1f}s")


main()
