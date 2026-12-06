//! Folder-backed dialogue cards for `AI生成/资产/段落台词/<章节目录>/段落NN-台词.txt`.
//!
//! Each txt file contains `人物（语气）：台词` lines, directly matching the
//! `description` of an audio visual asset. On load/reload the folder is scanned
//! and merged into `mediaLibrary.visualAssets` as `category: "audio"` cards.
//! Files removed from the folder remove their card as well.

use chrono::Utc;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::UNIX_EPOCH,
};

const DIALOGUE_ROOT: &str = "AI生成/资产/段落台词";

static BASELINES: OnceLock<Mutex<HashMap<PathBuf, String>>> = OnceLock::new();
fn baselines() -> &'static Mutex<HashMap<PathBuf, String>> {
    BASELINES.get_or_init(Default::default)
}

fn dialogue_root(project: &Path) -> PathBuf {
    project.join(DIALOGUE_ROOT)
}

fn normalize(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

fn digest(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn file_version(path: &Path) -> String {
    let meta = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(_) => return String::new(),
    };
    let size = meta.len();
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    format!("{}:{}:{}", path_string(path), size, modified)
}

/// Signature of every dialogue txt file under the dialogue directory.
pub fn folder_signature(project: &Path) -> String {
    let root = dialogue_root(project);
    let mut entries = Vec::new();
    if let Ok(read_dir) = fs::read_dir(&root) {
        for chapter in read_dir.flatten() {
            if !chapter.path().is_dir() {
                continue;
            }
            if let Ok(files) = fs::read_dir(chapter.path()) {
                for entry in files.flatten() {
                    let path = entry.path();
                    if path.extension().and_then(|item| item.to_str()) == Some("txt") && path.is_file() {
                        entries.push(file_version(&path));
                    }
                }
            }
        }
    }
    entries.sort();
    digest(&entries.join("\n"))
}

/// Remember the current folder state. Called on load and after every reload.
pub fn mark_synced(project: &Path) {
    let key = fs::canonicalize(project).unwrap_or_else(|_| project.to_path_buf());
    if let Ok(mut map) = baselines().lock() {
        map.insert(key, folder_signature(project));
    }
}

/// Initialise the baseline without reporting changes (first check after load).
pub fn init_baseline(project: &Path) {
    let key = fs::canonicalize(project).unwrap_or_else(|_| project.to_path_buf());
    if let Ok(mut map) = baselines().lock() {
        map.entry(key).or_insert_with(|| folder_signature(project));
    }
}

/// True when files in the dialogue directory changed since the last sync.
pub fn changed(project: &Path) -> bool {
    let key = fs::canonicalize(project).unwrap_or_else(|_| project.to_path_buf());
    let current = folder_signature(project);
    let mut map = match baselines().lock() {
        Ok(map) => map,
        Err(_) => return false,
    };
    match map.get(&key) {
        Some(baseline) => baseline != &current,
        None => {
            map.insert(key, current);
            false
        }
    }
}

fn text_field(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or("").to_owned()
}

/// Reproduce project_text_mirror::chapter_folder_name so dialogue folders match.
fn chapter_folder_name(title: &str, index: usize) -> String {
    let chars: Vec<char> = title.trim().chars().collect();
    let mut number = index + 1;
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i].is_ascii_digit() {
            let digits_start = i;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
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
        } else {
            i += 1;
        }
    }
    let base: String = chars.iter().collect();
    format!("第{number:02}章 - {}", base.chars().take(110).collect::<String>())
}

/// Map chapter folder name -> chapter id from the outline.
fn chapter_id_map(content: &Value) -> HashMap<String, String> {
    let mut result = HashMap::new();
    if let Some(outline) = content.get("outline").and_then(Value::as_array) {
        for (index, node) in outline.iter().enumerate() {
            let title = text_field(node, "title");
            let id = text_field(node, "id");
            if id.is_empty() {
                continue;
            }
            result.insert(chapter_folder_name(&title, index), id.clone());
            // Also accept the raw title as a folder name.
            result.insert(title, id.clone());
        }
    }
    result
}

struct DialogueCard {
    chapter_folder: String,
    paragraph: String,
    description: String,
}

fn scan_cards(project: &Path) -> Vec<DialogueCard> {
    let root = dialogue_root(project);
    let mut cards = Vec::new();
    let Ok(read_dir) = fs::read_dir(&root) else {
        return cards;
    };
    for chapter in read_dir.flatten() {
        if !chapter.path().is_dir() {
            continue;
        }
        let folder_name = chapter.file_name().to_string_lossy().to_string();
        let Ok(files) = fs::read_dir(chapter.path()) else {
            continue;
        };
        for entry in files.flatten() {
            let path = entry.path();
            if path.extension().and_then(|item| item.to_str()) != Some("txt") || !path.is_file() {
                continue;
            }
            let stem = path.file_stem().and_then(|item| item.to_str()).unwrap_or("");
            // Expect 段落NN-台词
            let Some(paragraph) = stem.strip_prefix("段落").and_then(|rest| rest.strip_suffix("-台词")) else {
                continue;
            };
            let description = fs::read_to_string(&path)
                .map(|text| normalize(&text).trim_end().to_owned())
                .unwrap_or_default();
            cards.push(DialogueCard {
                chapter_folder: folder_name.clone(),
                paragraph: paragraph.to_owned(),
                description,
            });
        }
    }
    cards.sort_by(|a, b| {
        a.chapter_folder
            .cmp(&b.chapter_folder)
            .then_with(|| a.paragraph.cmp(&b.paragraph))
    });
    cards
}

/// Scan the dialogue folder and override audio cards in mediaLibrary.visualAssets.
pub fn overlay_from_folder(project: &Path, content: &mut Value) -> Result<(), String> {
    let root = dialogue_root(project);
    let chapter_ids = chapter_id_map(content);
    let cards = scan_cards(project);

    let Some(library) = content.get_mut("mediaLibrary") else {
        mark_synced(project);
        return Ok(());
    };
    let old_visuals = library
        .get("visualAssets")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut by_id: BTreeMap<String, Value> = BTreeMap::new();
    let mut new_visuals: Vec<Value> = Vec::new();

    // Keep every non-audio card untouched.
    for visual in &old_visuals {
        if text_field(visual, "category") != "audio" {
            new_visuals.push(visual.clone());
        }
    }

    // Only manage audio cards whose chapter has a dialogue folder.
    let managed_chapters: Vec<String> = if root.is_dir() {
        fs::read_dir(&root)
            .map(|read_dir| {
                read_dir
                    .flatten()
                    .filter(|entry| entry.path().is_dir())
                    .map(|entry| entry.file_name().to_string_lossy().to_string())
                    .collect()
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    for visual in &old_visuals {
        if text_field(visual, "category") != "audio" {
            continue;
        }
        let chapter_ids_of = visual
            .get("chapterIds")
            .and_then(Value::as_array)
            .map(|array| array.iter().filter_map(Value::as_str).map(str::to_owned).collect::<Vec<_>>())
            .unwrap_or_default();
        let is_managed = chapter_ids_of.iter().any(|id| {
            managed_chapters.iter().any(|folder| chapter_ids.get(folder).map(|cid| cid == id).unwrap_or(false))
        });
        if is_managed {
            if let Some(id) = visual.get("id").and_then(Value::as_str) {
                by_id.insert(id.to_owned(), visual.clone());
            }
        } else {
            new_visuals.push(visual.clone());
        }
    }

    for card in cards {
        let Some(chapter_id) = chapter_ids.get(&card.chapter_folder) else {
            continue;
        };
        let name = format!("段落{}", card.paragraph);
        let existing = old_visuals.iter().find(|visual| {
            text_field(visual, "category") == "audio"
                && text_field(visual, "name") == name
                && visual
                    .get("chapterIds")
                    .and_then(Value::as_array)
                    .is_some_and(|array| array.iter().any(|item| item.as_str() == Some(chapter_id.as_str())))
        });
        let id = existing
            .map(|visual| text_field(visual, "id"))
            .filter(|id| !id.is_empty())
            .unwrap_or_else(|| format!("visual-dialogue-{}", &digest(&format!("dialogue|{chapter_id}|{name}"))[..16]));
        let mut visual = by_id
            .remove(&id)
            .or_else(|| existing.cloned())
            .unwrap_or_else(|| json!({}));
        let object = match visual.as_object_mut() {
            Some(object) => object,
            None => continue,
        };
        if !object.contains_key("createdAt") {
            object.insert("createdAt".to_owned(), json!(Utc::now().to_rfc3339()));
        }
        object.insert("id".to_owned(), json!(id));
        object.insert("name".to_owned(), json!(name));
        object.insert("category".to_owned(), json!("audio"));
        object.insert("description".to_owned(), json!(card.description));
        object.insert("chapterIds".to_owned(), json!([chapter_id]));
        object.insert("source".to_owned(), json!("段落台词目录"));
        new_visuals.push(visual);
    }

    if let Some(object) = library.as_object_mut() {
        object.insert("visualAssets".to_owned(), json!(new_visuals));
    }
    mark_synced(project);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn chapter_folder_names_match_export() {
        assert_eq!(chapter_folder_name("第1章 - 雨水里的第一件失物", 0), "第01章 - 雨水里的第一件失物");
        assert_eq!(chapter_folder_name("第02章 - 被藏起的约定", 1), "第02章 - 被藏起的约定");
    }

    #[test]
    fn overlay_creates_audio_cards_and_removes_deleted_files() {
        let dir = std::env::temp_dir().join(format!("aidy-dialogue-test-{}", std::process::id()));
        let chapter_folder = "第01章 - 测试章节";
        let chapter_dir = dir.join(DIALOGUE_ROOT).join(chapter_folder);
        fs::create_dir_all(&chapter_dir).unwrap();
        fs::write(chapter_dir.join("段落01-台词.txt"), "林小满：别碰船体。").unwrap();

        let mut content = json!({
            "outline": [{ "id": "chapter-1", "title": "第1章 - 测试章节" }],
            "mediaLibrary": { "visualAssets": [] }
        });
        overlay_from_folder(&dir, &mut content).unwrap();
        let visuals = content["mediaLibrary"]["visualAssets"].as_array().unwrap();
        assert_eq!(visuals.len(), 1);
        assert_eq!(visuals[0]["category"], json!("audio"));
        assert_eq!(visuals[0]["name"], json!("段落01"));
        assert_eq!(visuals[0]["description"], json!("林小满：别碰船体。"));
        assert_eq!(visuals[0]["chapterIds"][0], json!("chapter-1"));

        // Remove the file; overlay should remove the card.
        fs::remove_file(chapter_dir.join("段落01-台词.txt")).unwrap();
        overlay_from_folder(&dir, &mut content).unwrap();
        let visuals = content["mediaLibrary"]["visualAssets"].as_array().unwrap();
        assert_eq!(visuals.len(), 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn overlay_keeps_non_audio_cards() {
        let dir = std::env::temp_dir().join(format!("aidy-dialogue-keep-{}", std::process::id()));
        let mut content = json!({
            "outline": [],
            "mediaLibrary": { "visualAssets": [
                { "id": "v1", "name": "苏木晴", "category": "character", "description": "x" }
            ] }
        });
        overlay_from_folder(&dir, &mut content).unwrap();
        let visuals = content["mediaLibrary"]["visualAssets"].as_array().unwrap();
        assert_eq!(visuals.len(), 1);
        assert_eq!(visuals[0]["name"], json!("苏木晴"));
        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod signal_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn changed_detects_external_file_edits() {
        let dir = std::env::temp_dir().join(format!("aidy-dialogue-change-{}", std::process::id()));
        let chapter_dir = dir.join(DIALOGUE_ROOT).join("第01章 - 测试");
        fs::create_dir_all(&chapter_dir).unwrap();
        let file = chapter_dir.join("段落01-台词.txt");
        fs::write(&file, "甲：第一句").unwrap();

        init_baseline(&dir);
        assert!(!changed(&dir), "初始化后不应立即报告变更");
        fs::write(&file, "甲：改过的第二句").unwrap();
        assert!(changed(&dir), "外部修改文件后应检测到变更");
        let mut content = json!({
            "outline": [{"id":"c1","title":"第1章 - 测试"}],
            "mediaLibrary": {"visualAssets": []}
        });
        overlay_from_folder(&dir, &mut content).unwrap();
        assert!(!changed(&dir), "重载后基线应刷新，不应重复报告");
        let _ = fs::remove_dir_all(&dir);
    }
}
