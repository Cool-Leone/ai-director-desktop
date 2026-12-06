#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从各章「分镜.txt」按【段落NN】提取台词，生成段落台词 txt 目录。

纯本地工具：只读 AI生成/分镜 与 剧本/脚本，不依赖 AIDY 应用。
依赖：仅 Python 标准库。

目录约定：
    <项目>/AI生成/分镜/第XX章 - 标题/分镜.txt
    <项目>/剧本/脚本/第XX章 - 标题/脚本.txt   （仅用于校准说话人）
输出：
    <项目>/AI生成/资产/段落台词/第XX章 - 标题/段落NN-台词.txt
    每个文件内容为「人物（语气）：台词」逐行，直接对应应用里的 audio 台词卡片 description。

说话人提取策略（按优先级）：
    1. 脚本台词词典（同一句台词在脚本里是「人物（动作）：台词」，最准）
    2. 分镜台词行内、引号前最近的已知角色名
    3. 段落内最近一次出现的角色名
    4. 仍无法确定 -> 「旁白」

用法：
    python export_dialogue_txt.py "<项目根目录>"
    python export_dialogue_txt.py "<项目根目录>" --force
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

CHAPTER_RE = re.compile(r"第\s*(\d+)\s*章")
PARAGRAPH_RE = re.compile(r"【\s*段落\s*([0-9０-９]{1,3})[｜|\]】]")
QUOTE_RE = re.compile(r"“([^”]{2,120})”")
SPEAKER_LINE_RE = re.compile(r"^\s*([^\s：:（(]{2,8})[（(][^）)]{1,40}[）)]\s*[：:]\s*(.+)$")
SPEAKER_PLAIN_RE = re.compile(r"^\s*([^\s：:（(]{2,8})[：:]\s*(.+)$")


def chapter_index(name: str) -> int:
    m = CHAPTER_RE.search(name)
    return int(m.group(1)) if m else 10**9


def read_text(path: Path) -> str:
    if not path.is_file():
        return ""
    data = path.read_bytes()
    for bom in (b"\xef\xbb\xbf", b"\xff\xfe", b"\xfe\xff"):
        if data.startswith(bom):
            data = data[len(bom):]
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        text = data.decode("gbk", errors="replace")
    return text.replace("\r\n", "\n").replace("\r", "\n")


def cn_key(text: str) -> str:
    """取台词里的汉字作为匹配键，忽略标点空格。"""
    return re.sub(r"[^\u4e00-\u9fa5]", "", text)


def build_speaker_dictionary(project: Path) -> dict[str, str]:
    """从脚本台词建立 台词->说话人 词典。"""
    result: dict[str, str] = {}
    root = project / "剧本" / "脚本"
    if not root.is_dir():
        return result
    for folder in root.iterdir():
        script = folder / "脚本.txt" if folder.is_dir() else None
        if not script or not script.is_file():
            continue
        for line in read_text(script).split("\n"):
            m = SPEAKER_LINE_RE.match(line) or SPEAKER_PLAIN_RE.match(line)
            if not m:
                continue
            speaker, content = m.group(1).strip(), m.group(2).strip()
            if speaker in {"出场人物", "旁白", "画外"}:
                continue
            # 脚本一行常含多句台词（「别碰船体。你只能测遥控器。」），逐句登记
            for sentence in re.split(r"[。！？!?]+", content):
                key = cn_key(sentence)[:12]
                if len(key) >= 3:
                    result.setdefault(key, speaker)
    return result


def known_speakers(project: Path) -> list[str]:
    """从脚本台词行收集已知角色名，长名优先。"""
    names: set[str] = set()
    # 常见简称/别称，长名优先匹配
    names.update(["补衣摊阿姨", "阿姨", "林小满", "沈砚"])
    root = project / "剧本" / "脚本"
    if not root.is_dir():
        return []
    for folder in root.iterdir():
        script = folder / "脚本.txt" if folder.is_dir() else None
        if not script or not script.is_file():
            continue
        for line in read_text(script).split("\n"):
            m = SPEAKER_LINE_RE.match(line) or SPEAKER_PLAIN_RE.match(line)
            if m:
                speaker = m.group(1).strip()
                if speaker not in {"出场人物", "旁白", "画外"}:
                    names.add(speaker)
    return sorted(names, key=len, reverse=True)


def lookup_speaker(quote: str, dictionary: dict[str, str]) -> str | None:
    key = cn_key(quote)[:12]
    if len(key) < 3:
        return None
    # 精确命中
    if key in dictionary:
        return dictionary[key]
    # 前缀命中：台词前 8 字一致即可（分镜常把脚本长句截断）
    prefix = key[:8]
    for k, v in dictionary.items():
        if prefix == k[:8]:
            return v
    return None


def is_label_quote(quote: str, line: str) -> bool:
    """判断引号内容是否为标注词而非台词（如「南沟暗渠」虚线、「船不响应」的异常）。"""
    # 台词一般以句末标点或语气结尾；纯名词短语且无标点多为标注
    if not re.search(r"[。！？!?，,；;：:…]", quote):
        # 引号后紧跟「虚线/标注/字样/异常/声/画面」等名词 -> 标注
        after = line[line.find(quote) + len(quote) + 2:]
        if re.match(r"^\s*(虚线|标注|字样|异常|的异常|声|画面|线索|地图|标识)", after):
            return True
        if len(cn_key(quote)) <= 4:
            return True
    return False


def resolve_speaker(line: str, quote: str, dictionary: dict[str, str],
                    known: list[str], paragraph_last: str) -> str:
    before = line[:line.find(quote)] if quote in line else line
    hit = lookup_speaker(quote, dictionary)

    # 1) 脚本词典命中即采用。脚本台词行是「人物（动作）：台词」，说话人最可靠；
    #    分镜行里常有「沈砚的手」这类宾语，按行内位置取会误判。
    if hit:
        return hit

    # 2) 词典未命中：优先取「角色 + 状态描写 + ：」结构中紧邻冒号的角色。
    #    例如「沈砚指着纸船内侧的字迹，阿姨红着眼看向黑字：'…'」应取阿姨。
    tail = before.rstrip()
    state_speaker = re.search(
        r"([^\s，,；;。]{2,8})(?:红着眼|抬眼|点头|抬头|看向|盯着|望着|笑了|叹气|低声|冷声|轻声|沉声|看向|望向)[^：:]{0,12}[：:]\s*$",
        tail,
    )
    if state_speaker:
        name = state_speaker.group(1).strip()
        for known_name in known:
            if known_name == name or name in known_name or known_name in name:
                return known_name

    # 3) 词典未命中：取引号前最近的角色名。
    candidates = [name for name in known if name in before]
    if candidates:
        return candidates[-1]

    # 3) 段落内最近说话人 / 旁白
    if paragraph_last:
        return paragraph_last
    return "旁白"


def split_paragraphs(storyboard: str) -> list[tuple[str, str]]:
    """返回 [(段落号, 段落文本)]。"""
    matches = list(PARAGRAPH_RE.finditer(storyboard))
    if not matches:
        return []
    result = []
    for i, m in enumerate(matches):
        end = matches[i + 1].start() if i + 1 < len(matches) else len(storyboard)
        number = m.group(1).translate(str.maketrans("０１２３４５６７８９", "0123456789")).zfill(2)
        result.append((number, storyboard[m.start():end]))
    return result


def extract_paragraph_dialogue(paragraph_text: str, dictionary: dict[str, str],
                               known: list[str]) -> list[str]:
    lines: list[str] = []
    seen: set[str] = set()
    paragraph_last = ""
    for raw in paragraph_text.split("\n"):
        line = raw.strip()
        if not line:
            continue
        for m in QUOTE_RE.finditer(line):
            quote = m.group(1).strip()
            key = cn_key(quote)
            if len(key) < 2 or key in seen:
                continue
            if is_label_quote(quote, line):
                continue
            speaker = resolve_speaker(line, quote, dictionary, known, paragraph_last)
            if speaker != "旁白":
                paragraph_last = speaker
            seen.add(key)
            lines.append(f"{speaker}：{quote}")
    return lines


def main() -> int:
    ap = argparse.ArgumentParser(description="从分镜.txt 提取段落台词到 AI生成/资产/段落台词")
    ap.add_argument("project", help="项目根目录")
    ap.add_argument("--force", action="store_true", help="覆盖已存在的台词 txt")
    args = ap.parse_args()

    project = Path(args.project).expanduser().resolve()
    if not project.is_dir():
        print(f"目录不存在：{project}")
        return 1

    storyboard_root = project / "AI生成" / "分镜"
    if not storyboard_root.is_dir():
        print("未找到 AI生成/分镜 目录")
        return 1

    dictionary = build_speaker_dictionary(project)
    known = known_speakers(project)
    out_root = project / "AI生成" / "资产" / "段落台词"
    total_chapters = total_files = total_lines = 0

    for folder in sorted(storyboard_root.iterdir(), key=lambda p: chapter_index(p.name)):
        if not folder.is_dir() or chapter_index(folder.name) >= 10**9:
            continue
        storyboard = folder / "分镜.txt"
        if not storyboard.is_file():
            continue
        total_chapters += 1
        out_folder = out_root / folder.name
        paragraphs = split_paragraphs(read_text(storyboard))
        for number, text in paragraphs:
            out = out_folder / f"段落{number}-台词.txt"
            if out.exists() and not args.force:
                continue
            lines = extract_paragraph_dialogue(text, dictionary, known)
            out_folder.mkdir(parents=True, exist_ok=True)
            out.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
            total_files += 1
            total_lines += len(lines)

    print(f"完成：{total_chapters} 章，写入 {total_files} 个台词文件，共 {total_lines} 行台词")
    print(f"输出目录：{out_root}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
