# -*- coding: utf-8 -*-
"""克隆配音：用参考音频克隆出说话人的音色，逐句生成旁白。

用法：
    python clone_voice.py <项目目录> [--ref <参考音频.wav>] [--ref-text <参考文本>]

流程：
  1. 读项目的 lines.json，逐句取旁白文字（支持 {显示|读法} 竖线语法）
  2. 自动用 faster-whisper 把参考音频转写成文字（ref_text），供 F5-TTS 对齐音色
  3. 用参考音频 + ref_text 零样本克隆，逐句合成，输出 voice/s01.wav、s02.wav …
  4. 全部输出 48kHz 单声道 wav，引擎按真实时长排时间轴

克隆引擎按可用性依次尝试：
  A. f5-tts（本地，零样本克隆，中文效果最好）——需要首次联网下模型约 1.3GB
  B. 系统内置音色（edge-tts）——最后的保底，一定能出片

注意：不要在这里 print emoji 或特殊符号，Windows 控制台是 GBK，会直接崩。
"""
import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent


# ---------- 通用工具 ----------

def find_ffmpeg():
    """找 ffmpeg：优先 runtime.json，再看环境变量，最后找 PATH。"""
    cands = []
    for rt in (SKILL / "runtime.json",):
        if rt.exists():
            try:
                cands.append(json.loads(rt.read_text(encoding="utf-8")).get("ffmpeg"))
            except Exception:
                pass
    if os.environ.get("FFMPEG"):
        cands.append(os.environ["FFMPEG"])
    cands.append("ffmpeg")
    for c in cands:
        if not c:
            continue
        if os.path.isfile(c):
            return c
        try:
            subprocess.run([c, "-version"], capture_output=True, timeout=20)
            return c
        except Exception:
            continue
    raise RuntimeError("找不到 ffmpeg")


def speak_text(entry):
    """取旁白文字。lines.json 每项可以是字符串或对象 {say, sub}。
    {显示|读法} 语法：念竖线后面的，字幕用前面的。"""
    s = entry.get("say") if isinstance(entry, dict) else entry
    s = str(s or "")
    # 去掉 {xxx|yyy} 的显示部分，保留读法
    s = re.sub(r"\{([^|}]*)\|[^}]*\}", r"\1", s)
    # 去掉字幕分块的竖线
    s = s.replace("|", "")
    return s.strip()


def wav_duration(path):
    """读 wav 时长（秒），不依赖 ffprobe。"""
    try:
        import wave
        with wave.open(str(path), "rb") as w:
            return w.getnframes() / float(w.getframerate())
    except Exception:
        return 0.0


def to_wav_48k(ff, src, dst):
    """统一转 48kHz 单声道 wav。"""
    subprocess.run([ff, "-y", "-loglevel", "error", "-i", str(src),
                    "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", str(dst)],
                   check=True)


# ---------- 参考音频转写（faster-whisper）----------

def transcribe_ref(ref, log):
    """用 faster-whisper 把参考音频转写成文字，作为 F5-TTS 的 ref_text。
    零样本克隆要求 ref_text 与参考音频内容一致，否则音色会失真。
    返回转写文本；失败返回空串。"""
    try:
        from faster_whisper import WhisperModel
    except Exception as e:
        log(f"转写依赖不可用（faster_whisper）：{e}")
        return ""
    try:
        log("加载转写模型（small，离线缓存）…")
        model = WhisperModel("small", device="cpu", compute_type="int8")
    except Exception as e:
        log(f"转写模型加载失败：{e}")
        return ""
    try:
        segments, _ = model.transcribe(str(ref), language="zh", beam_size=5,
                                       vad_filter=True)
        text = "".join(s.text for s in segments).strip()
    except Exception as e:
        log(f"转写失败：{e}")
        return ""
    text = re.sub(r"\s+", "", text)  # F5-TTS 对空格敏感，清掉所有空白
    if len(text) < 4:
        log("转写结果过短，参考音频可能没有人声。")
        return ""
    log(f"参考音频已转写（{len(text)} 字）：{text[:40]}{'…' if len(text) > 40 else ''}")
    return text


# ---------- 方案 A：f5-tts 零样本克隆 ----------

def try_f5tts(lines, ref, outdir, ff, log, ref_text):
    """用 f5-tts 克隆音色逐句生成。成功返回 True，失败返回 False。"""
    # 国内直连 huggingface 经常被墙或超时，默认走镜像。学员网络差时也能下下来。
    os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
    os.environ.setdefault("TMPDIR", "D:/tmp")
    os.environ.setdefault("TMP", "D:/tmp")
    os.environ.setdefault("TEMP", "D:/tmp")
    try:
        from f5_tts.api import F5TTS
    except Exception as e:
        log(f"f5-tts 不可用：{e}")
        return False

    # Windows 上 torchaudio 2.11 的 backend 参数被忽略，永远走 TorchCodec，
    # 而本机缺 torchcodec 的预编译 DLL，torchaudio.load 必崩。
    # 替掉 torchaudio.load，用 soundfile 直接读成张量，彻底绕开 torchcodec。
    try:
        import torchaudio as _ta
        import soundfile as _sf

        def _torchaudio_load_sf(path, *a, **k):
            import torch
            data, sr = _sf.read(str(path), dtype="float32", always_2d=False)
            if data.ndim == 1:
                data = data[None, :]
            else:
                data = data.T
            return torch.from_numpy(data.copy()), int(sr)

        _ta.load = _torchaudio_load_sf
        log("已用 soundfile 替身绕开 torchcodec。")
    except Exception as e:
        log(f"音频后端替换失败：{e}")

    # pydub（F5-TTS 预处理读音频用）默认找 PATH 里的 ffmpeg，显式指定绝对路径更稳
    try:
        from pydub import AudioSegment
        AudioSegment.converter = ff
        AudioSegment.ffprobe = os.path.join(os.path.dirname(ff), "ffprobe.exe")
    except Exception:
        pass

    try:
        log("加载克隆模型（首次运行需要下载模型约 1.3GB，请保持网络畅通）…")
        tts = F5TTS(model="F5TTS_v1_Base", device="cpu")
    except Exception as e:
        log(f"f5-tts 模型加载失败：{e}")
        return False

    # ref_text 必须和参考音频内容一致；转写失败时用一句中性中文兜底（仍尽量贴近人声）
    if not ref_text:
        ref_text = "你好，这是我用来做声音克隆的参考音频。"
        log("未拿到参考音频转写，使用兜底参考文本（音色可能略偏）。")

    for i, entry in enumerate(lines, 1):
        text = speak_text(entry)
        if not text:
            continue
        dst = outdir / f"s{i:02d}.wav"
        if dst.exists() and wav_duration(dst) > 0.4:
            continue
        raw = outdir / f"_raw_{i:02d}.wav"
        try:
            tts.infer(ref_file=str(ref), ref_text=ref_text, gen_text=text,
                      file_wave=str(raw), speed=1.0, remove_silence=False)
        except Exception as e:
            log(f"第 {i} 句合成失败：{e}")
            if raw.exists():
                raw.unlink()
            return False
        to_wav_48k(ff, raw, dst)
        if raw.exists():
            raw.unlink()
        log(f"  第 {i}/{len(lines)} 句完成")
    return True


# ---------- 方案 C：系统内置音色（保底） ----------

def try_edge_tts(lines, outdir, ff, log, voice="zh-CN-XiaoxiaoNeural", rate="+10%"):
    """用 edge-tts 生成旁白。一定会成，作为保底。"""
    try:
        import edge_tts
    except Exception as e:
        log(f"edge-tts 不可用：{e}")
        return False

    import tempfile

    async def one(text, dst):
        comm = edge_tts.Communicate(text, voice, rate=rate)
        with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as tf:
            tmp = tf.name
        await comm.save(tmp)
        to_wav_48k(ff, tmp, dst)
        try:
            os.unlink(tmp)
        except Exception:
            pass

    try:
        for i, entry in enumerate(lines, 1):
            text = speak_text(entry)
            if not text:
                continue
            dst = outdir / f"s{i:02d}.wav"
            if dst.exists() and wav_duration(dst) > 0.4:
                continue
            asyncio.run(one(text, dst))
            log(f"  第 {i}/{len(lines)} 句完成")
        return True
    except Exception as e:
        log(f"edge-tts 生成失败：{e}")
        return False


# ---------- 主流程 ----------

def main():
    args = sys.argv[1:]
    # 模型都已缓存，强制离线，避免本机代理对 huggingface 返回 502
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    if not args:
        print("用法: python clone_voice.py <项目目录> [--ref <参考音频>] [--ref-text <参考文本>]")
        return 1
    P = Path(args[0]).resolve()
    ref = None
    ref_text = None
    for i, a in enumerate(args):
        if a == "--ref" and i + 1 < len(args):
            ref = Path(args[i + 1]).resolve()
        elif a == "--ref-text" and i + 1 < len(args):
            ref_text = args[i + 1].strip()
    if ref is None:
        ref = P / "ref.wav"

    def log(s):
        print(s, flush=True)

    lines_path = P / "lines.json"
    if not lines_path.exists():
        log(f"[失败] 找不到 {lines_path}")
        return 1
    raw = json.loads(lines_path.read_text(encoding="utf-8"))
    lines = raw if isinstance(raw, list) else [raw]
    if not lines:
        log("[失败] lines.json 是空的。")
        return 1

    outdir = P / "voice"
    outdir.mkdir(parents=True, exist_ok=True)
    ff = find_ffmpeg()

    # 默认保留已生成的句子（支持断点续跑，避免后台任务被回收后前功尽弃）；
    # 只有显式加 --clean 才清空重来
    if "--clean" in args:
        for old in outdir.glob("s*.wav"):
            try:
                old.unlink()
            except Exception:
                pass
        log("已清空旧配音，重新从头生成。")
    else:
        log("保留已生成的配音，未完成的句子会继续补生成。")

    used = "系统内置音色"

    # A. 本地克隆
    if ref.exists():
        log(f"找到参考音频：{ref.name}")
        # 没有显式给参考文本时，自动转写参考音频（保证 ref_text 与内容一致）
        if not ref_text:
            ref_text = transcribe_ref(ref, log)
        ok = False
        try:
            ok = try_f5tts(lines, ref, outdir, ff, log, ref_text)
        except Exception as e:
            log(f"克隆失败：{e}")
            ok = False
        if ok:
            used = "本地克隆音色"
            log("克隆配音完成。")
        else:
            log("本地克隆不可用，改用系统内置音色。")
    else:
        log("没有参考音频，直接用系统内置音色。")

    # C. 保底
    if used != "本地克隆音色":
        if not try_edge_tts(lines, outdir, ff, log):
            log("[失败] 两种配音方式都没成功，请检查环境。")
            return 1
        log("系统内置音色配音完成。")

    total = sum(wav_duration(p) for p in sorted(outdir.glob("s*.wav")))
    log(f"配音完成：{len(list(outdir.glob('s*.wav')))} 句，共 {total:.1f} 秒")
    log(f"VOICE_SOURCE={used}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:
        print(f"[失败] {e}")
        sys.exit(1)
