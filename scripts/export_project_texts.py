#!/usr/bin/env python3
"""Export AI Director project content into per-stage text files.

应用已内置自动同步：保存项目时会重写文本镜像，打开项目时 txt 优先。
本脚本仅用于一次性补齐/修复已有项目的文本镜像。

Reads <project>/project-content.json and writes a 剧本/ tree:
  主题/主题.txt, 创作指导.txt, 事件脉络.txt, 主题思维导图.json, 创作参数.txt
  框架/框架.txt and one txt per frameworkSections entry
  大纲/细纲/正文/脚本/ each containing one folder per chapter
  AI生成/分镜/<chapter>/分镜.txt holds the only txt source for visualPrompt

Also writes 剧本/_索引.json with field -> file mapping, chapter id -> folder
mapping and SHA-256 hashes so stale mirrors can be detected.
The source JSON is never modified; a timestamped backup is created first.
"""

import argparse
import hashlib
import json
import re
import shutil
from datetime import datetime
from pathlib import Path

FRAMEWORK_NAMES = {
    "characterSystem": "人物设定.txt",
    "worldview": "世界观.txt",
    "plotStructure": "情节结构.txt",
    "coreSeed": "核心种子.txt",
    "characterArc": "人物弧线.txt",
}

ILLEGAL = re.compile(r'[\\/:*?"<>|\r\n\t]')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def write_text(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    data = str(text or "").replace("\r\n", "\n").replace("\r", "\n").encode("utf-8")
    path.write_bytes(data)
    return {"path": path.as_posix(), "sha256": digest(data), "bytes": len(data)}


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps(value, ensure_ascii=False, indent=2).encode("utf-8")
    path.write_bytes(data)
    return {"path": path.as_posix(), "sha256": digest(data), "bytes": len(data)}


def safe_name(title, index):
    cleaned = ILLEGAL.sub("_", str(title or "")).strip()
    match = re.match(r"第\s*(\d+)\s*章", cleaned)
    number = int(match.group(1)) if match else index + 1
    rest = re.sub(r"^第\s*\d+\s*章\s*[-—:：]?\s*", "", cleaned).strip()
    name = f"第{number:02d}章 - {rest}" if rest else f"第{number:02d}章"
    return name[:120]


def event_outline(mind_map):
    nodes = mind_map.get("nodes", []) if isinstance(mind_map, dict) else []
    by_parent = {}
    for node in nodes:
        by_parent.setdefault(node.get("parentId"), []).append(node)
    lines = ["# 事件脉络", ""]
    for stage in by_parent.get(None, []):
        lines.append(f"## {stage.get('text', '')}")
        children = by_parent.get(stage.get("id"), [])
        if children:
            for child in children:
                lines.append(f"- {child.get('text', '')}")
        else:
            lines.append("- （暂未添加事件）")
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def export(project_dir, force=False):
    project_dir = Path(project_dir).resolve()
    source = project_dir / "project-content.json"
    if not source.is_file():
        raise SystemExit(f"找不到源文件：{source}")

    raw = source.read_bytes()
    content = json.loads(raw.decode("utf-8"))
    script_dir = project_dir / "剧本"
    if script_dir.exists() and any(script_dir.iterdir()) and not force:
        raise SystemExit(
            f"目标目录已有内容：{script_dir}\n如确认要覆盖同名文件，请加 --force"
        )
    script_dir.mkdir(parents=True, exist_ok=True)

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = project_dir / f"project-content.backup-{stamp}.json"
    shutil.copy2(source, backup)

    index = {
        "version": 1,
        "generatedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
        "source": {
            "file": source.name,
            "sha256": digest(raw),
            "backup": backup.name,
        },
        "notes": [
            "JSON 仍是应用运行时的数据源；本目录是当前内容的文本镜像。",
            "应用内修改后需重新运行本脚本，否则文本镜像会过期。",
        ],
        "fields": {},
        "chapters": [],
        "duplicates": {},
    }

    story_theme = content.get("storyTheme") or {}
    core_idea = story_theme.get("coreIdea") or content.get("theme") or ""
    if core_idea and core_idea == content.get("theme"):
        index["duplicates"]["theme"] = "theme 与 storyTheme.coreIdea 内容相同，主题.txt 取 coreIdea"

    index["fields"]["theme"] = write_text(script_dir / "主题" / "主题.txt", core_idea)
    index["fields"]["storyTheme.guide"] = write_text(
        script_dir / "主题" / "创作指导.txt", story_theme.get("guide")
    )
    index["fields"]["themeMindMap.events"] = write_text(
        script_dir / "主题" / "事件脉络.txt", event_outline(content.get("themeMindMap") or {})
    )
    index["fields"]["themeMindMap"] = write_json(
        script_dir / "主题" / "主题思维导图.json", content.get("themeMindMap") or {}
    )
    params = "\n".join(
        [
            "# 创作参数",
            "",
            f"类型：{story_theme.get('genre', '')}",
            f"章节数：{story_theme.get('chapterCount', '')}",
            f"每章字数：{story_theme.get('minChapterContentWordCount', '')} ~ {story_theme.get('maxChapterContentWordCount', '')}",
        ]
    )
    index["fields"]["storyTheme.params"] = write_text(
        script_dir / "主题" / "创作参数.txt", params
    )

    index["fields"]["framework"] = write_text(
        script_dir / "框架" / "框架.txt", content.get("framework")
    )
    for key, filename in FRAMEWORK_NAMES.items():
        index["fields"][f"frameworkSections.{key}"] = write_text(
            script_dir / "框架" / filename, (content.get("frameworkSections") or {}).get(key)
        )

    index["fields"]["chapterOutline"] = write_text(
        script_dir / "大纲" / "章节大纲总述.txt", content.get("chapterOutline")
    )

    for i, chapter in enumerate(content.get("outline") or []):
        folder = safe_name(chapter.get("title"), i)
        entry = {
            "id": chapter.get("id"),
            "title": chapter.get("title"),
            "folder": folder,
            "fields": {},
        }
        mapping = [
            ("description", "剧本/大纲", "大纲.txt"),
            ("detailOutline", "剧本/细纲", "细纲.txt"),
            ("detailOutlineSource", "剧本/细纲", "细纲来源.txt"),
            ("content", "剧本/正文", "正文.txt"),
            ("summary", "剧本/正文", "章节摘要.txt"),
            ("script", "剧本/脚本", "脚本.txt"),
            # 分镜提示词是 AI 生成产物，唯一源放在 AI生成/分镜/ 下。
            ("visualPrompt", "AI生成/分镜", "分镜.txt"),
        ]
        for field, directory, filename in mapping:
            entry["fields"][field] = write_text(
                project_dir / directory / folder / filename, chapter.get(field)
            )
        meta = "\n".join(
            f"{label}：{chapter.get(key, '')}"
            for key, label in (
                ("chapterFunction", "章节功能"),
                ("plotProgress", "情节推进"),
                ("keywords", "关键词"),
            )
            if chapter.get(key)
        )
        if meta:
            entry["fields"]["meta"] = write_text(
                script_dir / "大纲" / folder / "章节元信息.txt", meta + "\n"
            )
        entry["summaryPending"] = chapter.get("summaryPending")
        entry["summaryContentHash"] = chapter.get("summaryContentHash")
        index["chapters"].append(entry)

    write_json(script_dir / "_索引.json", index)
    print(f"已导出到：{script_dir}")
    print(f"章节数：{len(index['chapters'])}")
    print(f"源文件备份：{backup}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project_dir", help="项目目录（包含 project-content.json）")
    parser.add_argument("--force", action="store_true", help="覆盖 剧本/ 下已有的同名文件")
    args = parser.parse_args()
    export(args.project_dir, args.force)
