#!/usr/bin/env python3
"""One-off migration: copy classified visual assets into AI生成/资产/<分类>.

For every project under the projects root:
- copy each visual asset variant referenced by mediaLibrary.visualAssets from
  assets/素材库/<分类> to AI生成/资产/<分类>/<主体>[-<变体>].<ext>
- write <主体>.txt sidecars holding the visual asset description
- rewrite every JSON path string that pointed at the old file location
- back up project-content.json before modifying it

The original files are kept as a backup; nothing is deleted.
Usage: python migrate_assets_to_generated_folder.py [projects_root] [--dry-run]
"""

import json
import re
import shutil
import sys
from datetime import datetime
from pathlib import Path

DEFAULT_ROOT = Path.cwd() / "projects"
CATEGORIES = {"character": "角色", "scene": "场景", "prop": "道具"}
ILLEGAL = re.compile(r'[\\/:*?"<>|\r\n\t]')


def safe_name(name):
    cleaned = ILLEGAL.sub("_", str(name or "")).strip()
    return cleaned or "未命名主体"


def normalize(value):
    return value.replace("\\", "/").lower().rstrip("/")


def resolve(project_root, value):
    if not isinstance(value, str) or not value:
        return None
    cleaned = value.replace("\\\\?\\", "")
    path = Path(cleaned)
    if not path.is_absolute():
        path = project_root / cleaned
    return path


def variant_name(visual, image_id, index):
    names = visual.get("imageVersionNames") or {}
    custom = names.get(image_id) if isinstance(names, dict) else None
    if isinstance(custom, str) and custom.strip():
        return safe_name(custom.strip())
    return "" if index == 0 else f"版本{index + 1}"


def build_plan(project_root, content):
    library = content.get("mediaLibrary") or {}
    assets = {a.get("id"): a for a in (library.get("assets") or []) if a.get("id")}
    plan = []
    sidecars = {}
    for visual in library.get("visualAssets") or []:
        category = visual.get("category")
        chinese = CATEGORIES.get(category)
        if not chinese:
            continue
        subject = safe_name(visual.get("name"))
        sidecars[(chinese, subject)] = str(visual.get("description") or "")
        ids = []
        primary = visual.get("imageAssetId")
        if primary:
            ids.append(primary)
        for image_id in visual.get("imageVersionIds") or []:
            if image_id not in ids:
                ids.append(image_id)
        for index, image_id in enumerate(ids):
            asset = assets.get(image_id)
            if not asset:
                continue
            source = None
            for key in ("originalPath", "localPath", "url"):
                candidate = resolve(project_root, asset.get(key))
                if candidate and candidate.is_file() and "素材库" in candidate.as_posix():
                    source = candidate
                    break
            if source is None:
                continue
            suffix = source.suffix
            extra = variant_name(visual, image_id, index)
            stem = f"{subject}-{extra}" if extra else subject
            destination = project_root / "AI生成" / "资产" / chinese / f"{stem}{suffix}"
            plan.append((source, destination))
    return plan, sidecars


def deduplicate(plan):
    result = []
    used = set()
    for source, destination in plan:
        candidate = destination
        index = 2
        while normalize(candidate.as_posix()) in used:
            candidate = destination.with_name(
                f"{destination.stem}-{index}{destination.suffix}"
            )
            index += 1
        used.add(normalize(candidate.as_posix()))
        result.append((source, candidate))
    return result


def rewrite(value, mapping):
    if isinstance(value, str):
        path = resolve(Path(), value)
        if path is not None:
            key = normalize(value)
            if key in mapping:
                return mapping[key].as_posix()
        return value
    if isinstance(value, list):
        return [rewrite(item, mapping) for item in value]
    if isinstance(value, dict):
        return {key: rewrite(item, mapping) for key, item in value.items()}
    return value


def migrate(project_root, dry_run):
    content_path = project_root / "project-content.json"
    if not content_path.is_file():
        return None
    content = json.loads(content_path.read_text(encoding="utf-8"))
    plan, sidecars = build_plan(project_root, content)
    plan = deduplicate(plan)
    mapping = {}
    for source, destination in plan:
        mapping[normalize(source.as_posix())] = destination

    if dry_run:
        print(f"[预演] {project_root.name}: {len(plan)} 个变体, {len(sidecars)} 个主体")
        return len(plan)

    if plan or sidecars:
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        backup = project_root / f"project-content.before-assets-{stamp}.json"
        shutil.copy2(content_path, backup)
        for source, destination in plan:
            destination.parent.mkdir(parents=True, exist_ok=True)
            if source.resolve() != destination.resolve():
                shutil.copy2(source, destination)
        for (chinese, subject), description in sidecars.items():
            folder = project_root / "AI生成" / "资产" / chinese
            folder.mkdir(parents=True, exist_ok=True)
            path = folder / f"{subject}.txt"
            if not path.exists() or path.read_text(encoding="utf-8") != description:
                path.write_text(description, encoding="utf-8")
        for chinese in CATEGORIES.values():
            (project_root / "AI生成" / "资产" / chinese).mkdir(parents=True, exist_ok=True)
        updated = rewrite(content, mapping)
        content_path.write_text(
            json.dumps(updated, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(f"{project_root.name}: 迁移 {len(plan)} 个变体, {len(sidecars)} 个主体 -> {backup.name}")
    else:
        for chinese in CATEGORIES.values():
            (project_root / "AI生成" / "资产" / chinese).mkdir(parents=True, exist_ok=True)
        print(f"{project_root.name}: 无资产需要迁移，已建立空目录")
    return len(plan)


def main():
    dry_run = "--dry-run" in sys.argv
    args = [arg for arg in sys.argv[1:] if not arg.startswith("--")]
    root = Path(args[0]).resolve() if args else DEFAULT_ROOT
    total = 0
    for project in sorted(root.iterdir()):
        if not project.is_dir():
            continue
        total += migrate(project, dry_run) or 0
    print(f"合计 {total} 个变体{'（预演）' if dry_run else ''}")


if __name__ == "__main__":
    main()
