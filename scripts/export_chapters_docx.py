#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把项目的各章 txt 分别汇总成两份 docx，各自放在对应目录下。

纯本地工具：只读 txt，不依赖 AIDY 应用，不写 project-content.json。
依赖：仅 Python 标准库（zipfile + xml 手写 OOXML），无需 pip install。

用法：
    python export_chapters_docx.py "<项目根目录>"                 # 生成一次
    python export_chapters_docx.py "<项目根目录>" --watch         # 常驻，txt 变化自动重生成
    python export_chapters_docx.py "<项目根目录>" --watch --interval 1.0

目录约定：
    <项目>/剧本/正文/第XX章 - 标题/正文.txt
    <项目>/剧本/脚本/第XX章 - 标题/脚本.txt
    <项目>/project.json           -> 读取 name 作为文档标题
输出：
    <项目>/剧本/正文/正文.docx
    <项目>/剧本/脚本/脚本.docx
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from xml.sax.saxutils import escape as xml_escape

CHAPTER_RE = re.compile(r"第\s*(\d+)\s*章")


def chapter_index(folder_name: str) -> int:
    m = CHAPTER_RE.search(folder_name)
    return int(m.group(1)) if m else 10**9


def chapter_title(folder_name: str) -> str:
    """从 '第01章 - 雨水里的第一件失物' 得到 '第1章 雨水里的第一件失物'。"""
    m = CHAPTER_RE.search(folder_name)
    if not m:
        return folder_name
    num = int(m.group(1))
    rest = folder_name[m.end():].lstrip(" -－—:：-")
    return f"第{num}章 {rest}".strip()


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


def collect_chapters(project: Path) -> list[dict]:
    """扫描正文/脚本目录，按章节号排序合并。"""
    chapters: dict[int, dict] = {}

    for stage, filename in (("正文", "正文.txt"), ("脚本", "脚本.txt")):
        root = project / "剧本" / stage
        if not root.is_dir():
            continue
        for folder in sorted(root.iterdir()):
            if not folder.is_dir():
                continue
            idx = chapter_index(folder.name)
            if idx >= 10**9:
                continue
            entry = chapters.setdefault(idx, {
                "index": idx,
                "title": chapter_title(folder.name),
                "folders": {},
            })
            entry["folders"][stage] = folder / filename
            # 标题优先取带文字的目录名
            if len(folder.name) > len(entry.get("_src", "")):
                entry["title"] = chapter_title(folder.name)
                entry["_src"] = folder.name

    result = []
    for idx in sorted(chapters):
        entry = chapters[idx]
        entry.pop("_src", None)
        entry["正文"] = read_text(entry["folders"].get("正文", Path()))
        entry["脚本"] = read_text(entry["folders"].get("脚本", Path()))
        result.append(entry)
    return result


# ---------------- OOXML 生成 ----------------

def para(text: str = "", style: str | None = None, bold: bool = False,
         italic: bool = False, indent: bool = False, center: bool = False,
         size: int | None = None) -> str:
    """生成一个 w:p 段落。text 中的 \n 会拆成多个段落由调用方处理。"""
    ppr = []
    if style:
        ppr.append(f'<w:pStyle w:val="{style}"/>')
    if center:
        ppr.append('<w:jc w:val="center"/>')
    if indent:
        ppr.append('<w:ind w:firstLineChars="200"/>')
    ppr_xml = f"<w:pPr>{''.join(ppr)}</w:pPr>" if ppr else ""

    runs = ""
    if text:
        rpr = []
        if bold:
            rpr.append("<w:b/>")
        if italic:
            rpr.append("<w:i/>")
        if size:
            rpr.append(f'<w:sz w:val="{size}"/><w:szCs w:val="{size}"/>')
        rpr_xml = f"<w:rPr>{''.join(rpr)}</w:rPr>" if rpr else ""
        runs = f'<w:r>{rpr_xml}<w:t xml:space="preserve">{xml_escape(text)}</w:t></w:r>'
    return f"<w:p>{ppr_xml}{runs}</w:p>"


def paragraphs_from_text(text: str, style: str | None = None, indent: bool = False,
                         scene_bold: bool = False) -> str:
    """把纯文本按行转成段落；保留空行；脚本场景行加粗。"""
    if not text.strip():
        return para("（暂无内容）", style="Muted", italic=True)
    out = []
    for raw in text.split("\n"):
        line = raw.rstrip()
        if not line.strip():
            out.append(para(""))
            continue
        is_scene = scene_bold and bool(re.match(r"^\s*第\s*\d+\s*章\s*[-－—]", line))
        out.append(para(line, style=style, bold=is_scene, indent=indent and not is_scene))
    return "".join(out)


STYLES_XML = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr>
<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="SimSun"/>
<w:sz w:val="24"/><w:szCs w:val="24"/>
</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>
<w:spacing w:line="360" w:lineRule="auto"/>
</w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/>
<w:pPr><w:jc w:val="center"/><w:spacing w:after="240"/></w:pPr>
<w:rPr><w:rFonts w:eastAsia="SimHei"/><w:b/><w:sz w:val="44"/><w:szCs w:val="44"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/>
<w:pPr><w:jc w:val="center"/><w:spacing w:after="480"/></w:pPr>
<w:rPr><w:sz w:val="21"/><w:color w:val="666666"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>
<w:pPr><w:spacing w:before="320" w:after="160"/><w:outlineLvl w:val="0"/></w:pPr>
<w:rPr><w:rFonts w:eastAsia="SimHei"/><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/>
<w:pPr><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="1"/></w:pPr>
<w:rPr><w:rFonts w:eastAsia="SimHei"/><w:b/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="BodyText"><w:name w:val="Body Text"/><w:basedOn w:val="Normal"/>
<w:pPr><w:ind w:firstLineChars="200"/><w:spacing w:line="360" w:lineRule="auto"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Muted"><w:name w:val="Muted"/><w:basedOn w:val="Normal"/>
<w:rPr><w:i/><w:color w:val="999999"/></w:rPr></w:style>
</w:styles>"""


CONTENT_TYPES = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>"""

RELS_ROOT = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>"""

RELS_DOC = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"""

APP_XML = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
<Application>AIDY Local Exporter</Application></Properties>"""


def core_xml(title: str) -> str:
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return ("""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
 xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"
 xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>""" + xml_escape(title) + """</dc:title><dc:creator>AIDY</dc:creator>
<dcterms:created xsi:type="dcterms:W3CDTF">""" + now + """</dcterms:created>
<dcterms:modified xsi:type="dcterms:W3CDTF">""" + now + """</dcterms:modified>
</cp:coreProperties>""")


def build_document_xml(project_name: str, chapters: list[dict], stage: str) -> str:
    """stage = '正文' 或 '脚本'，各自生成独立文档。"""
    body = []
    body.append(para(f"{project_name} {stage}", style="Title"))
    body.append(para(f"自动生成于 {datetime.now().strftime('%Y-%m-%d %H:%M')} · 来源：剧本/{stage}",
                     style="Subtitle"))

    # 目录
    body.append(para("目录", style="Heading1"))
    for ch in chapters:
        body.append(para(ch["title"]))
    body.append(para(""))

    # 正文文档：首行缩进段落；脚本文档：场景行加粗
    for ch in chapters:
        body.append(para(ch["title"], style="Heading2"))
        if stage == "正文":
            body.append(paragraphs_from_text(ch["正文"], style="BodyText", indent=True))
        else:
            body.append(paragraphs_from_text(ch["脚本"], scene_bold=True))
        body.append(para(""))

    sect = ('<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
            '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" '
            'w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>')

    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:body>' + "".join(body) + sect + '</w:body></w:document>')


def write_docx(path: Path, project_name: str, chapters: list[dict], stage: str) -> None:
    """先写临时文件再原子替换；占用失败抛异常，调用方处理。"""
    tmp = path.with_name(path.stem + ".tmp.docx")
    doc_xml = build_document_xml(project_name, chapters, stage)
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", CONTENT_TYPES)
        z.writestr("_rels/.rels", RELS_ROOT)
        z.writestr("word/document.xml", doc_xml)
        z.writestr("word/styles.xml", STYLES_XML)
        z.writestr("word/_rels/document.xml.rels", RELS_DOC)
        z.writestr("docProps/core.xml", core_xml(f"{project_name} {stage}"))
        z.writestr("docProps/app.xml", APP_XML)
    os.replace(tmp, path)


def project_name_of(project: Path) -> str:
    meta = project / "project.json"
    if meta.is_file():
        try:
            data = json.loads(meta.read_text(encoding="utf-8"))
            if data.get("name"):
                return str(data["name"])
        except Exception:
            pass
    return project.name


def snapshot(project: Path) -> tuple:
    """记录正文/脚本 txt 的 (路径, mtime_ns, size)，用于变化检测。"""
    state = []
    for stage in ("正文", "脚本"):
        root = project / "剧本" / stage
        if not root.is_dir():
            continue
        for f in root.rglob("*.txt"):
            try:
                st = f.stat()
                state.append((str(f), st.st_mtime_ns, st.st_size))
            except OSError:
                pass
    return tuple(sorted(state))


def generate(project: Path) -> list[Path]:
    """生成两份独立文档，各自放在对应目录下。"""
    chapters = collect_chapters(project)
    name = project_name_of(project)
    outputs = []
    for stage, filename in (("正文", "正文.docx"), ("脚本", "脚本.docx")):
        folder = project / "剧本" / stage
        if not folder.is_dir():
            continue
        out = folder / filename
        write_docx(out, name, chapters, stage)
        outputs.append(out)
    return outputs


def main() -> int:
    ap = argparse.ArgumentParser(description="把项目各章正文/脚本 txt 汇总为 docx（纯本地，零依赖）")
    ap.add_argument("project", help="项目根目录")
    ap.add_argument("--watch", action="store_true", help="常驻监听 txt 变化自动重生成")
    ap.add_argument("--interval", type=float, default=1.0, help="轮询间隔秒（默认 1.0）")
    args = ap.parse_args()

    project = Path(args.project).expanduser().resolve()
    if not project.is_dir():
        print(f"目录不存在：{project}")
        return 1

    try:
        outs = generate(project)
        chapters = collect_chapters(project)
        for out in outs:
            print(f"已生成：{out}  （{len(chapters)} 章）")
    except PermissionError:
        print("生成失败：docx 正被占用（可能已在 Word 中打开），请关闭后重试。")
        return 1
    except Exception as e:
        print(f"生成失败：{e}")
        return 1

    if not args.watch:
        return 0

    print("进入监听模式，Ctrl+C 退出。")
    last = snapshot(project)
    last_gen = time.monotonic()
    pending_since: float | None = None
    try:
        while True:
            time.sleep(max(0.1, args.interval))
            current = snapshot(project)
            if current != last:
                last = current
                pending_since = time.monotonic()
                continue
            if pending_since is not None and time.monotonic() - pending_since >= 1.5:
                if time.monotonic() - last_gen < 1.5:
                    continue
                try:
                    outs = generate(project)
                    last_gen = time.monotonic()
                    print(f"[{datetime.now().strftime('%H:%M:%S')}] 检测到 txt 变化，已更新："
                          + "、".join(o.name for o in outs))
                except PermissionError:
                    print(f"[{datetime.now().strftime('%H:%M:%S')}] docx 被占用，本次跳过，稍后重试。")
                except Exception as e:
                    print(f"[{datetime.now().strftime('%H:%M:%S')}] 更新失败：{e}")
                pending_since = None
    except KeyboardInterrupt:
        print("\n已退出监听。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
