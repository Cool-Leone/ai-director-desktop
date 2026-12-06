//! Text-file mirror of the story content stored in `project-content.json`.
//!
//! The JSON file remains the runtime storage, while `剧本/` is a readable
//! per-stage mirror. On load, text files listed in `剧本/_索引.json` take
//! precedence over the JSON fields; missing files simply fall back to JSON.
//! On save, the mirror (and its index) is regenerated from the saved content.

use chrono::Utc;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

const INDEX_REL: &str = "剧本/_索引.json";
const NOTES: [&str; 2] = [
    "文本镜像由应用自动维护；可直接编辑 txt，下次打开项目时优先读取。",
    "未在索引中映射的媒体库、聊天记录等仍保存在 project-content.json。",
];

const CHAPTER_TEXT_FIELDS: [&str; 7] = [
    "description",
    "detailOutline",
    "detailOutlineSource",
    "content",
    "summary",
    "script",
    "visualPrompt",
];

fn sha256(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    format!("{:x}", hasher.finalize())
}

fn normalize(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

fn text_field(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or("").to_owned()
}

fn nested_text_field(value: &Value, parent: &str, key: &str) -> String {
    value
        .get(parent)
        .and_then(Value::as_object)
        .and_then(|object| object.get(key))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned()
}

fn file_entry(rel: &str, data: &[u8]) -> Value {
    json!({
        "path": rel,
        "sha256": sha256(data),
        "bytes": data.len(),
    })
}

fn write_text(root: &Path, rel: &str, text: &str) -> Result<Value, String> {
    let full = root.join(rel);
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("无法创建目录 {}：{error}", parent.display()))?;
    }
    let data = normalize(text).into_bytes();
    fs::write(&full, &data).map_err(|error| format!("无法写入 {}：{error}", full.display()))?;
    Ok(file_entry(rel, &data))
}

fn write_json(root: &Path, rel: &str, value: &Value) -> Result<Value, String> {
    let full = root.join(rel);
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("无法创建目录 {}：{error}", parent.display()))?;
    }
    let data = serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?;
    fs::write(&full, &data).map_err(|error| format!("无法写入 {}：{error}", full.display()))?;
    Ok(file_entry(rel, &data))
}

fn safe_chapter_folder(title: &str, index: usize) -> String {
    let cleaned: String = title
        .chars()
        .map(|character| {
            if "\\/:*?\"<>|\r\n\t".contains(character) {
                '_'
            } else {
                character
            }
        })
        .collect();
    let chars: Vec<char> = cleaned.trim().chars().collect();
    let mut number = index + 1;

    if chars.first() == Some(&'第') {
        let mut i = 1usize;
        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }
        let digits_start = i;
        while i < chars.len() && chars[i].is_ascii_digit() {
            i += 1;
        }
        if i > digits_start {
            let digits: String = chars[digits_start..i].iter().collect();
            number = digits.parse().unwrap_or(index + 1);
            while i < chars.len() && chars[i].is_whitespace() {
                i += 1;
            }
            if i < chars.len() && chars[i] == '章' {
                i += 1;
                while i < chars.len()
                    && (chars[i].is_whitespace() || matches!(chars[i], '-' | '—' | ':' | '：'))
                {
                    i += 1;
                }
                let rest: String = chars[i..].iter().collect();
                let rest = rest.trim();
                let base = if rest.is_empty() {
                    format!("第{number:02}章")
                } else {
                    format!("第{number:02}章 - {rest}")
                };
                return base.chars().take(120).collect();
            }
        }
    }

    let base: String = chars.iter().collect();
    format!("第{number:02}章 - {}", base.chars().take(110).collect::<String>())
}

fn event_outline(mind_map: &Value) -> String {
    let nodes: Vec<&Value> = mind_map
        .get("nodes")
        .and_then(Value::as_array)
        .map(|array| array.iter().collect())
        .unwrap_or_default();
    let mut lines = vec!["# 事件脉络".to_owned(), String::new()];
    for stage in nodes.iter().filter(|node| {
        node.get("parentId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .is_empty()
    }) {
        let stage_id = text_field(stage, "id");
        lines.push(format!("## {}", text_field(stage, "text")));
        let children: Vec<&Value> = nodes
            .iter()
            .copied()
            .filter(|node| {
                node.get("parentId")
                    .and_then(Value::as_str)
                    .is_some_and(|parent| parent == stage_id)
            })
            .collect();
        if children.is_empty() {
            lines.push("- （暂未添加事件）".to_owned());
        } else {
            for child in children {
                lines.push(format!("- {}", text_field(child, "text")));
            }
        }
        lines.push(String::new());
    }
    let mut result = lines.join("\n").trim_end().to_owned();
    result.push('\n');
    normalize(&result)
}

/// Regenerate the `剧本/` mirror from the content that was just saved.
pub fn sync_to_texts(project_dir: &Path, content: &Value, saved_json: &[u8]) -> Result<(), String> {
    let script_root = project_dir.join("剧本");
    fs::create_dir_all(&script_root)
        .map_err(|error| format!("无法创建剧本目录：{error}"))?;

    let mut index = json!({
        "version": 1,
        "generatedAt": Utc::now().to_rfc3339(),
        "source": {
            "file": "project-content.json",
            "sha256": sha256(saved_json),
            "backup": Value::Null,
        },
        "notes": NOTES,
        "fields": {},
        "chapters": [],
        "duplicates": {},
    });

    let core_idea = {
        let nested = nested_text_field(content, "storyTheme", "coreIdea");
        if nested.is_empty() {
            text_field(content, "theme")
        } else {
            nested
        }
    };
    if !core_idea.is_empty() && core_idea == text_field(content, "theme") {
        index["duplicates"]["theme"] =
            json!("theme 与 storyTheme.coreIdea 内容相同，主题.txt 取 coreIdea");
    }

    let fields = index["fields"].as_object_mut().unwrap();
    fields.insert(
        "theme".to_owned(),
        write_text(project_dir, "剧本/主题/主题.txt", &core_idea)?,
    );
    fields.insert(
        "storyTheme.guide".to_owned(),
        write_text(
            project_dir,
            "剧本/主题/创作指导.txt",
            &nested_text_field(content, "storyTheme", "guide"),
        )?,
    );
    let mind_map = content.get("themeMindMap").cloned().unwrap_or_else(|| json!({}));
    fields.insert(
        "themeMindMap.events".to_owned(),
        write_text(project_dir, "剧本/主题/事件脉络.txt", &event_outline(&mind_map))?,
    );
    fields.insert(
        "themeMindMap".to_owned(),
        write_json(project_dir, "剧本/主题/主题思维导图.json", &mind_map)?,
    );
    let params = format!(
        "# 创作参数\n\n类型：{}\n章节数：{}\n每章字数：{} ~ {}\n",
        nested_text_field(content, "storyTheme", "genre"),
        content
            .get("storyTheme")
            .and_then(|theme| theme.get("chapterCount"))
            .and_then(Value::as_u64)
            .unwrap_or(0),
        content
            .get("storyTheme")
            .and_then(|theme| theme.get("minChapterContentWordCount"))
            .and_then(Value::as_u64)
            .unwrap_or(0),
        content
            .get("storyTheme")
            .and_then(|theme| theme.get("maxChapterContentWordCount"))
            .and_then(Value::as_u64)
            .unwrap_or(0),
    );
    fields.insert(
        "storyTheme.params".to_owned(),
        write_text(project_dir, "剧本/主题/创作参数.txt", &params)?,
    );

    fields.insert(
        "framework".to_owned(),
        write_text(project_dir, "剧本/框架/框架.txt", &text_field(content, "framework"))?,
    );
    for (key, filename) in [
        ("characterSystem", "人物设定.txt"),
        ("worldview", "世界观.txt"),
        ("plotStructure", "情节结构.txt"),
        ("coreSeed", "核心种子.txt"),
        ("characterArc", "人物弧线.txt"),
    ] {
        let value = nested_text_field(content, "frameworkSections", key);
        fields.insert(
            format!("frameworkSections.{key}"),
            write_text(project_dir, &format!("剧本/框架/{filename}"), &value)?,
        );
    }
    fields.insert(
        "chapterOutline".to_owned(),
        write_text(
            project_dir,
            "剧本/大纲/章节大纲总述.txt",
            &text_field(content, "chapterOutline"),
        )?,
    );

    let mut chapters = Vec::new();
    if let Some(outline) = content.get("outline").and_then(Value::as_array) {
        for (index, chapter) in outline.iter().enumerate() {
            let folder = safe_chapter_folder(&text_field(chapter, "title"), index);
            let mut chapter_entry = json!({
                "id": text_field(chapter, "id"),
                "title": text_field(chapter, "title"),
                "folder": folder,
                "fields": {},
            });
            let chapter_fields = chapter_entry["fields"].as_object_mut().unwrap();
            for (field, directory, filename) in [
                ("description", "剧本/大纲", "大纲.txt"),
                ("detailOutline", "剧本/细纲", "细纲.txt"),
                ("detailOutlineSource", "剧本/细纲", "细纲来源.txt"),
                ("content", "剧本/正文", "正文.txt"),
                ("summary", "剧本/正文", "章节摘要.txt"),
                ("script", "剧本/脚本", "脚本.txt"),
                // 分镜提示词是 AI 生成产物，唯一源放在 AI生成/分镜/ 下。
                ("visualPrompt", "AI生成/分镜", "分镜.txt"),
            ] {
                chapter_fields.insert(
                    field.to_owned(),
                    write_text(
                        project_dir,
                        &format!("{directory}/{folder}/{filename}"),
                        &text_field(chapter, field),
                    )?,
                );
            }
            let meta = [
                ("章节功能", "chapterFunction"),
                ("情节推进", "plotProgress"),
                ("关键词", "keywords"),
            ]
            .iter()
            .filter_map(|(label, key)| {
                let value = text_field(chapter, key);
                if value.is_empty() {
                    None
                } else {
                    Some(format!("{label}：{value}"))
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
            if !meta.is_empty() {
                chapter_fields.insert(
                    "meta".to_owned(),
                    write_text(
                        project_dir,
                        &format!("剧本/大纲/{folder}/章节元信息.txt"),
                        &format!("{meta}\n"),
                    )?,
                );
            }
            chapter_entry["summaryPending"] = chapter.get("summaryPending").cloned().unwrap_or(Value::Null);
            chapter_entry["summaryContentHash"] =
                chapter.get("summaryContentHash").cloned().unwrap_or(json!(""));
            chapters.push(chapter_entry);
        }
    }
    index["chapters"] = json!(chapters);
    write_json(project_dir, INDEX_REL, &index)?;
    Ok(())
}

fn collect_index_entries(index: &Value) -> Vec<(String, String)> {
    let mut entries = Vec::new();
    if let Some(fields) = index.get("fields").and_then(Value::as_object) {
        for entry in fields.values() {
            let rel = entry.get("path").and_then(Value::as_str).unwrap_or("");
            let hash = entry.get("sha256").and_then(Value::as_str).unwrap_or("");
            if !rel.is_empty() {
                entries.push((rel.to_owned(), hash.to_owned()));
            }
        }
    }
    if let Some(chapters) = index.get("chapters").and_then(Value::as_array) {
        for chapter in chapters {
            if let Some(fields) = chapter.get("fields").and_then(Value::as_object) {
                for entry in fields.values() {
                    let rel = entry.get("path").and_then(Value::as_str).unwrap_or("");
                    let hash = entry.get("sha256").and_then(Value::as_str).unwrap_or("");
                    if !rel.is_empty() {
                        entries.push((rel.to_owned(), hash.to_owned()));
                    }
                }
            }
        }
    }
    entries
}

fn read_index(project_dir: &Path) -> Result<Value, String> {
    let path = project_dir.join(INDEX_REL);
    if !path.is_file() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&fs::read(&path).map_err(|error| format!("无法读取文本镜像索引：{error}"))?)
        .map_err(|error| format!("文本镜像索引格式无效：{error}"))
}

fn set_entry_hash(index: &mut Value, rel: &str, hash: &str, bytes: usize) -> bool {
    let mut updated = false;
    if let Some(fields) = index.get_mut("fields").and_then(Value::as_object_mut) {
        for entry in fields.values_mut() {
            if entry.get("path").and_then(Value::as_str) == Some(rel) {
                entry["sha256"] = json!(hash);
                entry["bytes"] = json!(bytes);
                updated = true;
            }
        }
    }
    if let Some(chapters) = index.get_mut("chapters").and_then(Value::as_array_mut) {
        for chapter in chapters {
            if let Some(fields) = chapter.get_mut("fields").and_then(Value::as_object_mut) {
                for entry in fields.values_mut() {
                    if entry.get("path").and_then(Value::as_str) == Some(rel) {
                        entry["sha256"] = json!(hash);
                        entry["bytes"] = json!(bytes);
                        updated = true;
                    }
                }
            }
        }
    }
    updated
}

/// Return the mirror files whose contents differ from the hashes recorded in
/// the index. Deleted files are ignored (loading falls back to JSON for them).
pub fn changed_paths(project_dir: &Path) -> Result<Vec<String>, String> {
    let index = read_index(project_dir)?;
    if index.is_null() {
        return Ok(Vec::new());
    }
    let mut changed = Vec::new();
    for (rel, expected) in collect_index_entries(&index) {
        let path = project_dir.join(&rel);
        if !path.is_file() {
            continue;
        }
        let data = fs::read(&path).map_err(|error| format!("无法读取 {}：{error}", path.display()))?;
        if sha256(&data) != expected {
            changed.push(rel);
        }
    }
    Ok(changed)
}

/// Accept the current text files as the new baseline without rewriting them.
pub fn refresh_index_hashes(project_dir: &Path) -> Result<(), String> {
    let mut index = read_index(project_dir)?;
    if index.is_null() {
        return Ok(());
    }
    let entries = collect_index_entries(&index);
    for (rel, _) in entries {
        let path = project_dir.join(&rel);
        if !path.is_file() {
            continue;
        }
        let data = fs::read(&path).map_err(|error| format!("无法读取 {}：{error}", path.display()))?;
        set_entry_hash(&mut index, &rel, &sha256(&data), data.len());
    }
    write_json(project_dir, INDEX_REL, &index)?;
    Ok(())
}

fn read_entry_text(project_dir: &Path, entry: &Value) -> Result<Option<String>, String> {
    let rel = entry.get("path").and_then(Value::as_str).unwrap_or("");
    if rel.is_empty() {
        return Ok(None);
    }
    let path = project_dir.join(rel);
    if !path.is_file() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&path)
        .map_err(|error| format!("无法读取文本镜像 {}：{error}", path.display()))?;
    Ok(Some(normalize(&raw)))
}

/// Overlay text files onto a freshly loaded JSON value. Missing index or files
/// are ignored so the JSON remains a safe fallback.
pub fn overlay_from_texts(project_dir: &Path, value: &mut Value) -> Result<(), String> {
    let index_path = project_dir.join(INDEX_REL);
    if !index_path.is_file() {
        return Ok(());
    }
    let index: Value = serde_json::from_slice(&fs::read(&index_path)
        .map_err(|error| format!("无法读取文本镜像索引：{error}"))?)
        .map_err(|error| format!("文本镜像索引格式无效：{error}"))?;

    if let Some(fields) = index.get("fields").and_then(Value::as_object) {
        for (key, entry) in fields {
            match key.as_str() {
                "theme" => {
                    if let Some(text) = read_entry_text(project_dir, entry)? {
                        value["theme"] = json!(text);
                        if let Some(theme) = value.get_mut("storyTheme").and_then(Value::as_object_mut) {
                            theme.insert("coreIdea".to_owned(), json!(text));
                        }
                    }
                }
                "storyTheme.guide" => {
                    if let Some(text) = read_entry_text(project_dir, entry)? {
                        if let Some(theme) = value.get_mut("storyTheme").and_then(Value::as_object_mut) {
                            theme.insert("guide".to_owned(), json!(text));
                        }
                    }
                }
                "framework" => {
                    if let Some(text) = read_entry_text(project_dir, entry)? {
                        value["framework"] = json!(text);
                    }
                }
                "chapterOutline" => {
                    if let Some(text) = read_entry_text(project_dir, entry)? {
                        value["chapterOutline"] = json!(text);
                    }
                }
                "themeMindMap" => {
                    let rel = entry.get("path").and_then(Value::as_str).unwrap_or("");
                    if !rel.is_empty() && project_dir.join(rel).is_file() {
                        let map: Value = serde_json::from_slice(
                            &fs::read(project_dir.join(rel))
                                .map_err(|error| format!("无法读取主题思维导图：{error}"))?,
                        )
                        .map_err(|error| format!("主题思维导图格式无效：{error}"))?;
                        value["themeMindMap"] = map;
                    }
                }
                other if other.starts_with("frameworkSections.") => {
                    if let Some(text) = read_entry_text(project_dir, entry)? {
                        let section = other.trim_start_matches("frameworkSections.");
                        if !value.get("frameworkSections").is_some_and(Value::is_object) {
                            value["frameworkSections"] = json!({});
                        }
                        let sections = value.get_mut("frameworkSections").unwrap();
                        if let Some(object) = sections.as_object_mut() {
                            object.insert(section.to_owned(), json!(text));
                        }
                    }
                }
                // Derived files (事件脉络 / 创作参数 / 章节元信息) are regenerated on save.
                _ => {}
            }
        }
    }

    let Some(outline) = value.get_mut("outline").and_then(Value::as_array_mut) else {
        return Ok(());
    };
    let Some(chapters) = index.get("chapters").and_then(Value::as_array) else {
        return Ok(());
    };
    for chapter_entry in chapters {
        let id = text_field(chapter_entry, "id");
        if id.is_empty() {
            continue;
        }
        let Some(node) = outline
            .iter_mut()
            .find(|node| node.get("id").and_then(Value::as_str) == Some(id.as_str()))
        else {
            continue;
        };
        let Some(fields) = chapter_entry.get("fields").and_then(Value::as_object) else {
            continue;
        };
        for (key, entry) in fields {
            if !CHAPTER_TEXT_FIELDS.contains(&key.as_str()) {
                continue;
            }
            if let Some(text) = read_entry_text(project_dir, entry)? {
                node[key.clone()] = json!(text);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "aidy-text-mirror-{}-{name}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample_content() -> Value {
        json!({
            "theme": "主题",
            "framework": "框架",
            "frameworkSections": {"coreSeed": "种子"},
            "chapterOutline": "总述",
            "storyTheme": {
                "coreIdea": "主题",
                "genre": "故事",
                "chapterCount": 1,
                "minChapterContentWordCount": 1000,
                "maxChapterContentWordCount": 2000,
                "guide": ""
            },
            "themeMindMap": {"nodes": [{"id": "stage-opening", "parentId": null, "text": "开端"}], "version": 2},
            "outline": [{
                "id": "chapter-1",
                "title": "第1章 - 开始",
                "description": "大纲",
                "chapterFunction": "",
                "plotProgress": "",
                "keywords": "",
                "content": "正文",
                "summary": "",
                "summaryContentHash": "",
                "summaryPending": false,
                "script": "脚本",
                "visualPrompt": "",
                "detailOutline": "细纲",
                "detailOutlineSource": "来源"
            }],
            "mediaLibrary": {"keep": true}
        })
    }

    #[test]
    fn sync_then_overlay_prefers_edited_text_files() {
        let dir = temp_dir("roundtrip");
        let content = sample_content();
        let saved = serde_json::to_vec(&content).unwrap();
        sync_to_texts(&dir, &content, &saved).unwrap();

        let theme = dir.join("剧本/主题/主题.txt");
        fs::write(&theme, "外部修改后的主题".as_bytes()).unwrap();
        let chapter = dir.join("剧本/正文/第01章 - 开始/正文.txt");
        fs::write(&chapter, "外部修改后的正文".as_bytes()).unwrap();
        let storyboard = dir.join("AI生成/分镜/第01章 - 开始/分镜.txt");
        fs::write(&storyboard, "外部修改后的分镜".as_bytes()).unwrap();

        let mut loaded = sample_content();
        loaded["theme"] = json!("旧主题");
        loaded["storyTheme"]["coreIdea"] = json!("旧主题");
        loaded["outline"][0]["content"] = json!("旧正文");
        overlay_from_texts(&dir, &mut loaded).unwrap();

        assert_eq!(loaded["theme"], json!("外部修改后的主题"));
        assert_eq!(loaded["storyTheme"]["coreIdea"], json!("外部修改后的主题"));
        assert_eq!(loaded["outline"][0]["content"], json!("外部修改后的正文"));
        assert_eq!(
            loaded["outline"][0]["visualPrompt"],
            json!("外部修改后的分镜")
        );
        assert!(!dir.join("剧本/脚本/第01章 - 开始/分镜提示词.txt").exists());
        assert_eq!(loaded["mediaLibrary"], json!({"keep": true}));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn overlay_falls_back_when_index_or_file_is_missing() {
        let dir = temp_dir("fallback");
        let mut loaded = sample_content();
        overlay_from_texts(&dir, &mut loaded).unwrap();
        assert_eq!(loaded["theme"], json!("主题"));

        let content = sample_content();
        let saved = serde_json::to_vec(&content).unwrap();
        sync_to_texts(&dir, &content, &saved).unwrap();
        fs::remove_file(dir.join("剧本/框架/框架.txt")).unwrap();
        loaded["framework"] = json!("旧框架");
        overlay_from_texts(&dir, &mut loaded).unwrap();
        assert_eq!(loaded["framework"], json!("旧框架"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn changed_paths_detects_external_edits_until_hashes_are_refreshed() {
        let dir = temp_dir("changes");
        let content = sample_content();
        let saved = serde_json::to_vec(&content).unwrap();
        sync_to_texts(&dir, &content, &saved).unwrap();
        assert!(changed_paths(&dir).unwrap().is_empty());

        let theme = "剧本/主题/主题.txt";
        fs::write(dir.join(theme), "外部改动".as_bytes()).unwrap();
        let changed = changed_paths(&dir).unwrap();
        assert!(changed.iter().any(|path| path == theme), "{changed:?}");

        refresh_index_hashes(&dir).unwrap();
        assert!(changed_paths(&dir).unwrap().is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn chapter_folder_names_match_existing_convention() {
        assert_eq!(safe_chapter_folder("第1章 - 雨水里的第一件失物", 0), "第01章 - 雨水里的第一件失物");
        assert_eq!(safe_chapter_folder("第2章：被藏起的约定", 1), "第02章 - 被藏起的约定");
        assert_eq!(safe_chapter_folder("没有编号", 4), "第05章 - 没有编号");
    }
}
