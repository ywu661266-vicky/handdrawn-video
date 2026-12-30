# -*- coding: utf-8 -*-
"""回声残留修复：F5-TTS 克隆的已知问题（每句前面多一段无关声音）。

现象：
    每句旁白开头会冒出一小段与正文无关的声音，学员听到的是
    「剪辑视频需要消耗素材大」「AI短视频」这类莫名其妙的短语，每句都出现。

根因（见 f5_tts/infer/utils_infer.py 的 infer_process）：
    模型内部把「参考文本 + 正文」拼成一条一起生成，再按参考音频的帧数
    把前面那截切掉（generated[:, ref_audio_len:, :]）。
    只要参考文本的内容/长度和参考音频对不齐，模型就会照着参考文本念出
    本该属于参考音频的部分，切点又切不准，于是这些字漏到正文前面。
    参考文本越长、错得越多，残留越明显。

两种处理，本文件负责第二种（第一种在 clone_voice.py 里保证参考文本准确）：
    1. clone_voice.py：参考文本一律用 faster-whisper 自动转写，不手填。
    2. 本文件：把生成结果和本句正文做整句对齐，凡是不属于正文的片段
       （无论出现在开头还是句中）全部切除。

用法：
    python fix_echo.py <项目目录> [--dry]

注意：
    - 不要 print emoji 或特殊符号，Windows 控制台是 GBK，会直接崩。
    - 需要 faster-whisper；没有就安静跳过（不影响出片）。
"""
import difflib
import glob
import json
import os
import re
import subprocess
import sys
import wave
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

# torch / transformers 在导入时要求 PYTHONHASHSEED 是 "random" 或整数，
# 没设会在初始化阶段直接崩（Fatal Python error: config_init_hash_seed）。
os.environ.setdefault("PYTHONHASHSEED", "0")

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent


def log(msg):
    print(msg, flush=True)


def speak_text(entry):
    """取旁白文字（与 clone_voice.py 保持一致）。"""
    s = entry.get("say") if isinstance(entry, dict) else entry
    s = str(s or "")
    s = re.sub(r"\{([^|}]*)\|[^}]*\}", r"\1", s)
    s = s.replace("|", "")
    return s.strip()


def norm(s):
    """归一化：只留汉字字母数字，去掉标点空白，用于比对。"""
    return re.sub(r"[^0-9A-Za-z\u4e00-\u9fff]", "", s or "")


def wav_duration(path):
    try:
        with wave.open(str(path), "rb") as w:
            return w.getnframes() / float(w.getframerate())
    except Exception:
        return 0.0


def read_wav(path):
    import numpy as np
    with wave.open(str(path), "rb") as w:
        n, ch, sr = w.getnframes(), w.getnchannels(), w.getframerate()
        raw = w.readframes(n)
    d = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if ch > 1:
        d = d.reshape(-1, ch).mean(axis=1)
    return d, sr


def write_wav(path, data, sr):
    import numpy as np
    x = np.clip(data, -1.0, 1.0)
    pcm = (x * 32767.0).astype(np.int16)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sr))
        w.writeframes(pcm.tobytes())


def load_model():
    try:
        from faster_whisper import WhisperModel
    except Exception as e:
        log(f"转写依赖不可用（faster_whisper）：{e}，跳过回声修复")
        return None
    try:
        return WhisperModel("small", device="cpu", compute_type="int8")
    except Exception as e:
        log(f"转写模型加载失败：{e}，跳过回声修复")
        return None


def collect_words(model, path):
    """转写并返回词级时间戳列表。"""
    segs, _ = model.transcribe(str(path), language="zh", beam_size=4, word_timestamps=True)
    words = []
    for s in segs:
        for w in s.words:
            if w.start is None or w.end is None:
                continue
            words.append({"word": w.word, "start": float(w.start), "end": float(w.end)})
    return words


def find_echo_spans(words, body):
    """把识别结果和正文做整句对齐，找出所有「不属于正文」的片段。

    返回 [(起始秒, 结束秒), ...]
    """
    body_norm = norm(body)
    if not body_norm or not words:
        return []

    # 每个词在「识别文本」里的字符区间，用来把字符位置映射回时间
    spans = []          # (char_start, char_end, t_start, t_end)
    rec = ""
    for w in words:
        n = norm(w["word"])
        if not n:
            continue
        spans.append((len(rec), len(rec) + len(n), w["start"], w["end"]))
        rec += n
    if not rec:
        return []

    sm = difflib.SequenceMatcher(None, rec, body_norm, autojunk=False)
    ops = sm.get_opcodes()

    # 正文字符在识别文本中的位置 -> 用来判断哪些识别片段是多余的
    echo_char_ranges = []   # (rec_start, rec_end)
    for tag, i1, i2, j1, j2 in ops:
        if tag == "equal":
            continue
        # 非 equal 段里，属于 body 但不在 rec 的部分（tag == delete）是漏识别，保留
        if tag == "insert":
            # rec 里多出来的内容（body 没有）-> 回声
            echo_char_ranges.append((i1, i2))
        elif tag == "replace":
            # 一段错位：rec 里有 body 没有的字 -> 回声；body 里有 rec 没有的字 -> 漏识别
            # 取两者交集部分当作回声：这里保守地只切 rec 侧多出来的部分
            # 简化：整段都切（回声段通常是整块多出来的）
            if i2 > i1:
                echo_char_ranges.append((i1, i2))

    # 过滤掉太短太碎的误判（< 2 个字），单个字往往是识别噪声
    echo_char_ranges = [(a, b) for a, b in echo_char_ranges if (b - a) >= 2]
    if not echo_char_ranges:
        return []

    # 字符区间 -> 时间区间
    out = []
    for a, b in echo_char_ranges:
        t0 = t1 = None
        for cs, ce, ts, te in spans:
            if ce <= a or cs >= b:
                continue
            if t0 is None:
                t0 = ts
            t1 = te
        if t0 is None or t1 is None:
            continue
        if t1 - t0 < 0.2:      # 短于 0.2 秒的，多半是识别噪声，不动
            continue
        out.append((t0, t1))
    return out


def fix_one(model, path, body, dry=False):
    """对单条音频做回声修复。返回 (是否改动, 说明)。"""
    words = collect_words(model, path)
    if not words:
        return False, "没有识别到词"
    spans = find_echo_spans(words, body)
    if not spans:
        return False, "与正文完全吻合，无回声"

    dur = wav_duration(path)
    try:
        import numpy as np
        data, sr = read_wav(path)
    except Exception as e:
        return False, f"读取失败：{e}"

    # 合并重叠区间
    spans.sort()
    merged = []
    for a, b in spans:
        if merged and a <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b))
        else:
            merged.append((a, b))

    # 切掉 [每段起点, 段终点]，各留 30ms 缓冲，避免切掉正字头
    cuts = []
    for a, b in merged:
        s = max(0.0, a - 0.03)
        e = min(dur, b + 0.03)
        if e - s < 0.2:
            continue
        cuts.append((s, e))
    if not cuts:
        return False, "残留过短，判定为识别噪声，不处理"

    if dry:
        txt = "、".join(f"{a:.2f}-{b:.2f}s" for a, b in cuts)
        return False, f"（试运行）应切除 {txt}"

    # 从后往前切，避免前面的切除影响后面的时间位置
    total_removed = 0.0
    for a, b in sorted(cuts, key=lambda x: -x[0]):
        i0, i1 = int(a * sr), int(b * sr)
        if i0 >= len(data):
            continue
        total_removed += (i1 - i0) / sr
        data = np.concatenate([data[:i0], data[i1:]])

    # 首尾各加 5ms 静音，避免波形不连续产生爆音
    pad = np.zeros(int(0.005 * sr), dtype=np.float32)
    data = np.concatenate([pad, data, pad])

    try:
        write_wav(path, data, sr)
    except Exception as e:
        return False, f"写入失败：{e}"
    txt = "、".join(f"{a:.2f}-{b:.2f}s" for a, b in cuts)
    return True, f"切除 {txt}（共 {total_removed:.2f}s）"


def main():
    argv = sys.argv[1:]
    if not argv or argv[0].startswith("--"):
        log("用法：python fix_echo.py <项目目录> [--dry]")
        return 0
    proj = Path(argv[0]).resolve()
    dry = "--dry" in argv

    lines_file = proj / "lines.json"
    if not lines_file.exists():
        log(f"找不到 {lines_file}")
        return 0
    try:
        lines = json.loads(lines_file.read_text(encoding="utf-8"))
    except Exception as e:
        log(f"lines.json 解析失败：{e}")
        return 0

    wavs = sorted(glob.glob(str(proj / "voice" / "s*.wav")))
    if not wavs:
        log("voice 目录里没有配音文件，跳过")
        return 0

    model = load_model()
    if model is None:
        return 0

    fixed = 0
    for i, w in enumerate(wavs):
        idx = i + 1
        body = speak_text(lines[idx - 1]) if idx - 1 < len(lines) else ""
        changed, msg = fix_one(model, w, body, dry=dry)
        if changed:
            fixed += 1
            log(f"  s{idx:02d}: 已修复 — {msg}")
        else:
            log(f"  s{idx:02d}: {msg}")
    log(f"回声修复完成，共处理 {len(wavs)} 段，修复 {fixed} 段。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
