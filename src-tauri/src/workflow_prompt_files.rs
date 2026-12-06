//! File-backed workflow prompt library.
//!
//! The txt files own the prompt body. A small `_index.json` owns the metadata
//! that cannot be represented in plain text (stable id, category, scope,
//! enabled state and output rules). All writes are atomic, and the scanner
//! tolerates hand-edited files without front matter.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Manager};

const INDEX_NAME: &str = "_index.json";
const INDEX_FORMAT: &str = "ai-director-workflow-prompts";
// v2 keys entries by file path (ids are only unique inside one category) and
// seeds every category, including the ones that used to be blank.
const INDEX_VERSION: u32 = 2;
const MAX_FILE_BYTES: usize = 1024 * 1024;
const MAX_INDEX_BYTES: usize = 5 * 1024 * 1024;
// 工作流提示词只覆盖有完整流程的创作类型；无限画布没有工作流提示词。
const CATEGORIES: &[&str] = &["故事表达", "仿古创新"];
const CATEGORY_FOLDERS: &[&str] = &["小说与影视", "学习与复刻"];
// 学习与复刻（仿古创新）没有章节细纲环节：旧的索引项和手写 txt 都要过滤，
// 否则删除后会被扫描重新发现，界面上又冒出来。
const DISALLOWED_SCOPES: &[(&str, &str)] = &[("仿古创新", "detail-outline")];

fn scope_allowed(category: &str, scope_id: &str) -> bool {
    !DISALLOWED_SCOPES.iter().any(|(c, s)| *c == category && *s == scope_id)
}
const SCOPES: &[&str] = &[
    "chat",
    "framework",
    "outline",
    "outline-single",
    "detail-outline",
    "chapter-content",
    "chapter-script",
    "visual-assets",
    "storyboard",
    "storyboard-h3",
    "storyboard-s3",
    "storyboard-30s",
];

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowPromptInput {
    id: String,
    category: String,
    scope_id: String,
    file: String,
    name: String,
    #[serde(default)]
    description: String,
    content: String,
    #[serde(default)]
    default_content: String,
    enabled: bool,
    built_in: bool,
    #[serde(default)]
    content_separator: Option<String>,
    #[serde(default)]
    record_separator: Option<String>,
    #[serde(default)]
    output_start: Option<String>,
    #[serde(default)]
    output_end: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowPromptRecord {
    id: String,
    category: String,
    scope_id: String,
    file: String,
    name: String,
    description: String,
    content: String,
    default_content: String,
    enabled: bool,
    built_in: bool,
    content_separator: Option<String>,
    record_separator: Option<String>,
    output_start: Option<String>,
    output_end: Option<String>,
    hash: String,
    modified: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowPromptLibrary {
    root: String,
    templates: Vec<WorkflowPromptRecord>,
    missing: Vec<String>,
    // True once the library has been initialized (index file exists). A fresh
    // install is seeded from the packaged defaults; after that the files win.
    initialized: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IndexTemplate {
    id: String,
    category: String,
    scope_id: String,
    file: String,
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    default_content: String,
    enabled: bool,
    built_in: bool,
    #[serde(default)]
    content_separator: Option<String>,
    #[serde(default)]
    record_separator: Option<String>,
    #[serde(default)]
    output_start: Option<String>,
    #[serde(default)]
    output_end: Option<String>,
}

impl From<&WorkflowPromptInput> for IndexTemplate {
    fn from(input: &WorkflowPromptInput) -> Self {
        Self {
            id: input.id.clone(),
            category: input.category.clone(),
            scope_id: input.scope_id.clone(),
            file: input.file.clone(),
            name: input.name.clone(),
            description: input.description.clone(),
            default_content: input.default_content.clone(),
            enabled: input.enabled,
            built_in: input.built_in,
            content_separator: input.content_separator.clone(),
            record_separator: input.record_separator.clone(),
            output_start: input.output_start.clone(),
            output_end: input.output_end.clone(),
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
struct PromptIndex {
    format: String,
    version: u32,
    templates: Vec<IndexTemplate>,
}

impl Default for PromptIndex {
    fn default() -> Self {
        Self { format: INDEX_FORMAT.into(), version: INDEX_VERSION, templates: Vec::new() }
    }
}

#[allow(dead_code)]
fn development_root(folder: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("data")
        .join(folder)
}

// Explorer does not reliably resolve paths that still contain "..", so hand it
// a canonical Windows path without the \\?\ prefix.
fn explorer_path(path: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(canonical) = fs::canonicalize(path) {
            let text = canonical.to_string_lossy().into_owned();
            if let Some(rest) = text.strip_prefix(r"\\?\") {
                return PathBuf::from(rest);
            }
            return canonical;
        }
    }
    path.to_path_buf()
}

fn root_path(app: &AppHandle) -> Result<PathBuf, String> {
    #[cfg(all(debug_assertions, not(feature = "custom-protocol")))]
    {
        let _ = app;
        Ok(development_root("工作流提示词"))
    }
    #[cfg(not(all(debug_assertions, not(feature = "custom-protocol"))))]
    {
        let directory = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("无法定位应用数据目录：{error}"))?
            .join("工作流提示词");
        fs::create_dir_all(&directory).map_err(|error| format!("无法创建提示词目录：{error}"))?;
        Ok(directory)
    }
}

fn validate_input(input: &WorkflowPromptInput) -> Result<(), String> {
    if input.id.trim().is_empty() || input.id.len() > 160 || input.name.trim().is_empty() {
        return Err("模板编号或名称无效。".into());
    }
    if !CATEGORIES.contains(&input.category.as_str()) || !SCOPES.contains(&input.scope_id.as_str()) {
        return Err("创作类型或提示词用途无效。".into());
    }
    if !scope_allowed(&input.category, &input.scope_id) {
        return Err("此创作类型没有该提示词用途。".into());
    }
    safe_file(&input.file)?;
    if input.content.len() > MAX_FILE_BYTES || input.default_content.len() > MAX_FILE_BYTES {
        return Err("单个提示词文件不能超过 1 MB。".into());
    }
    Ok(())
}

fn safe_file(value: &str) -> Result<&str, String> {
    if value.is_empty() || value.len() > 300 || !value.to_ascii_lowercase().ends_with(".txt") {
        return Err("提示词文件路径无效。".into());
    }
    let path = Path::new(value);
    if path.is_absolute() || path.components().any(|part| !matches!(part, Component::Normal(_))) {
        return Err("提示词文件路径无效。".into());
    }
    let first = path.components().next().and_then(|part| part.as_os_str().to_str()).unwrap_or("");
    if !CATEGORY_FOLDERS.contains(&first) {
        return Err("提示词文件必须放在创作类型目录中。".into());
    }
    Ok(value)
}

fn clean_header_value(value: &str) -> String {
    value
        .replace(|c: char| matches!(c, '\r' | '\n' | '\u{2028}' | '\u{2029}'), " ")
        .trim()
        .to_string()
}

// Legacy files used a `---` front matter block for metadata. Metadata now
// lives entirely in _index.json, so txt files are plain prompt text. We still
// recognize and strip that old block when reading, then rewrite the file so
// the headers disappear from disk too.
fn parse_legacy_header(content: &str) -> (BTreeMap<String, String>, &str) {
    let normalized = content.strip_prefix('\u{feff}').unwrap_or(content);
    let Some(after) = normalized.strip_prefix("---\n").or_else(|| normalized.strip_prefix("---\r\n")) else {
        return (BTreeMap::new(), content);
    };
    let mut header = BTreeMap::new();
    let mut consumed = 0usize;
    let mut closed = false;
    for line in after.split_inclusive('\n').take(12) {
        consumed += line.len();
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed == "---" {
            closed = true;
            break;
        }
        if let Some((key, value)) = trimmed.split_once(':') {
            header.insert(key.trim().to_string(), value.trim().to_string());
        }
    }
    if !closed || !(header.contains_key("id") || header.contains_key("name")) {
        return (BTreeMap::new(), content);
    }
    (header, &after[consumed..])
}

fn format_file(input: &WorkflowPromptInput) -> String {
    input.content.clone()
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("无法创建目录：{error}"))?;
    }
    let temporary = path.with_extension(format!(
        "{}.tmp",
        path.extension().and_then(|ext| ext.to_str()).unwrap_or("txt")
    ));
    let result = (|| {
        let mut file = fs::File::create(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, path)
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temporary);
        return Err(format!("无法写入提示词文件：{error}"));
    }
    Ok(())
}

fn read_index(root: &Path) -> Result<PromptIndex, String> {
    let path = root.join(INDEX_NAME);
    if !path.exists() {
        return Ok(PromptIndex::default());
    }
    let text = fs::read_to_string(&path).map_err(|error| format!("无法读取提示词索引：{error}"))?;
    if text.len() > MAX_INDEX_BYTES {
        return Err("提示词索引文件不能超过 5 MB。".into());
    }
    let mut index: PromptIndex =
        serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|error| format!("提示词索引格式错误：{error}"))?;
    if index.format != INDEX_FORMAT || !(1..=INDEX_VERSION).contains(&index.version) {
        return Err("不支持此提示词索引版本。".into());
    }
    // Drop entries for categories that no longer have workflow prompts (e.g.
    // 无限画布) so older libraries keep opening after an upgrade.
    index.templates.retain(|item| {
        CATEGORIES.contains(&item.category.as_str()) && scope_allowed(&item.category, &item.scope_id)
    });
    for item in &index.templates {
        safe_file(&item.file)?;
        if !SCOPES.contains(&item.scope_id.as_str()) {
            return Err("提示词索引包含无效的用途。".into());
        }
    }
    Ok(index)
}

fn write_index(root: &Path, index: &PromptIndex) -> Result<(), String> {
    let current = PromptIndex { format: index.format.clone(), version: INDEX_VERSION, templates: index.templates.clone() };
    let text = serde_json::to_string_pretty(&current).map_err(|error| error.to_string())? + "\n";
    if text.len() > MAX_INDEX_BYTES {
        return Err("提示词索引文件不能超过 5 MB。".into());
    }
    atomic_write(&root.join(INDEX_NAME), text.as_bytes())
}

fn scope_from_folder(folder: &str) -> Option<&'static str> {
    match folder {
        "对话" => Some("chat"),
        "故事框架" => Some("framework"),
        "章节大纲" => Some("outline"),
        "章节细纲" => Some("detail-outline"),
        "正文" => Some("chapter-content"),
        "脚本" => Some("chapter-script"),
        "视觉资产" => Some("visual-assets"),
        "原分镜" => Some("storyboard"),
        "新分镜" => Some("storyboard-h3"),
        "新分镜（旧）" => Some("storyboard-s3"),
        _ => None,
    }
}

fn category_from_folder(folder: &str) -> Option<&'static str> {
    CATEGORIES.iter().zip(CATEGORY_FOLDERS).find_map(|(category, name)| (*name == folder).then_some(*category))
}

fn short_hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes())).chars().take(12).collect()
}

// Pick up .txt files that were created outside the app. The folder decides the
// creation category and default scope; front matter (if any) can override the
// scope, name, id and enabled state.
fn discover_unindexed(root: &Path, index: &PromptIndex) -> Result<Vec<WorkflowPromptRecord>, String> {
    let indexed: BTreeSet<&str> = index.templates.iter().map(|item| item.file.as_str()).collect();
    let mut used_ids: BTreeSet<String> = index.templates.iter().map(|item| item.id.clone()).collect();
    let mut discovered = Vec::new();
    for category_folder in CATEGORY_FOLDERS {
        let category_dir = root.join(category_folder);
        let Ok(entries) = fs::read_dir(&category_dir) else { continue };
        for entry in entries.flatten() {
            if !entry.path().is_dir() { continue; }
            let scope_folder = entry.file_name().to_string_lossy().into_owned();
            let Some(folder_scope) = scope_from_folder(&scope_folder) else { continue; };
            let Some(category) = category_from_folder(category_folder) else { continue };
            if !scope_allowed(category, folder_scope) { continue; }
            let Ok(files) = fs::read_dir(entry.path()) else { continue };
            for file in files.flatten() {
                let path = file.path();
                if !path.is_file() || path.extension().and_then(|ext| ext.to_str()) != Some("txt") { continue; }
                let relative = path.strip_prefix(root).map_err(|_| "提示词文件不在库目录中。".to_string())?
                    .to_string_lossy().replace('\\', "/");
                if indexed.contains(relative.as_str()) { continue; }
                let text = match fs::read_to_string(&path) {
                    Ok(text) if text.len() <= MAX_FILE_BYTES => text,
                    _ => continue,
                };
                let (header, body) = parse_legacy_header(&text);
                if !header.is_empty() { let _ = atomic_write(&path, body.as_bytes()); }
                let scope_id = header.get("scopeId")
                    .filter(|value| SCOPES.contains(&value.as_str()))
                    .cloned()
                    .unwrap_or_else(|| folder_scope.to_string());
                let name = header.get("name").map(|value| clean_header_value(value))
                    .filter(|value| !value.is_empty())
                    .unwrap_or_else(|| path.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_else(|| "新建模板".into()));
                let base_id = header.get("id").map(|value| clean_header_value(value))
                    .filter(|value| !value.is_empty())
                    .unwrap_or_else(|| format!("file-{}", short_hash(&relative)));
                let id = if used_ids.contains(&base_id) { format!("{}-{}", base_id, short_hash(&relative)) } else { base_id };
                used_ids.insert(id.clone());
                let enabled = header.get("enabled").map(|value| value == "true").unwrap_or(false);
                let modified = fs::metadata(&path).ok()
                    .and_then(|meta| meta.modified().ok())
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|duration| duration.as_secs())
                    .unwrap_or(0);
                discovered.push(WorkflowPromptRecord {
                    id,
                    category: category.to_string(),
                    scope_id,
                    file: relative,
                    name,
                    description: String::new(),
                    content: body.to_string(),
                    default_content: body.to_string(),
                    enabled,
                    built_in: false,
                    content_separator: None,
                    record_separator: None,
                    output_start: None,
                    output_end: None,
                    hash: format!("{:x}", Sha256::digest(body.as_bytes())),
                    modified,
                });
            }
        }
    }
    Ok(discovered)
}

fn scan_at(root: &Path) -> Result<WorkflowPromptLibrary, String> {
    let index = read_index(root)?;
    let initialized = root.join(INDEX_NAME).exists() && index.version >= INDEX_VERSION;
    let mut templates = Vec::new();
    let mut missing = Vec::new();
    for item in index.templates.clone() {
        let path = root.join(safe_file(&item.file)?);
        let text = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(_) => {
                missing.push(item.id);
                continue;
            }
        };
        if text.len() > MAX_FILE_BYTES {
            missing.push(item.id);
            continue;
        }
        let (header, body) = parse_legacy_header(&text);
        if !header.is_empty() { let _ = atomic_write(&path, body.as_bytes()); }
        let name = header.get("name").map(String::as_str).unwrap_or(&item.name);
        let scope_id = header.get("scopeId").map(String::as_str).unwrap_or(&item.scope_id);
        let enabled = header.get("enabled").map(|value| value == "true").unwrap_or(item.enabled);
        let modified = fs::metadata(&path)
            .ok()
            .and_then(|meta| meta.modified().ok())
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_secs())
            .unwrap_or(0);
        templates.push(WorkflowPromptRecord {
            id: item.id,
            category: item.category,
            scope_id: scope_id.to_string(),
            file: item.file,
            name: clean_header_value(name),
            description: item.description,
            content: body.to_string(),
            default_content: item.default_content,
            enabled,
            built_in: item.built_in,
            content_separator: item.content_separator,
            record_separator: item.record_separator,
            output_start: item.output_start,
            output_end: item.output_end,
            hash: format!("{:x}", Sha256::digest(body.as_bytes())),
            modified,
        });
    }
    templates.extend(discover_unindexed(root, &index)?);
    Ok(WorkflowPromptLibrary {
        root: root.to_string_lossy().into_owned(),
        templates,
        missing,
        initialized,
    })
}

fn write_at(root: &Path, input: WorkflowPromptInput) -> Result<WorkflowPromptLibrary, String> {
    validate_input(&input)?;
    let mut index = read_index(root)?;
    let content = format_file(&input);
    atomic_write(&root.join(safe_file(&input.file)?), content.as_bytes())?;
    let entry = IndexTemplate::from(&input);
    // A template id is only unique inside one creation category. Key the index
    // by file path so the same id can exist in all three categories.
    if let Some(position) = index.templates.iter().position(|item| item.file == entry.file) {
        index.templates[position] = entry;
    } else {
        index.templates.push(entry);
    }
    write_index(root, &index)?;
    scan_at(root)
}

#[tauri::command]
pub fn workflow_prompt_root(app: AppHandle) -> Result<String, String> {
    Ok(root_path(&app)?.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn scan_workflow_prompts(app: AppHandle) -> Result<WorkflowPromptLibrary, String> {
    scan_at(&root_path(&app)?)
}

#[tauri::command]
pub fn write_workflow_prompt_template(app: AppHandle, template: WorkflowPromptInput) -> Result<WorkflowPromptLibrary, String> {
    write_at(&root_path(&app)?, template)
}

#[tauri::command]
pub fn seed_workflow_prompt_files(app: AppHandle, templates: Vec<WorkflowPromptInput>) -> Result<WorkflowPromptLibrary, String> {
    let root = root_path(&app)?;
    for template in templates {
        write_at(&root, template)?;
    }
    scan_at(&root)
}

#[tauri::command]
pub fn delete_workflow_prompt_template(app: AppHandle, file: String) -> Result<WorkflowPromptLibrary, String> {
    let root = root_path(&app)?;
    let relative = safe_file(&file)?;
    let mut index = read_index(&root)?;
    index.templates.retain(|item| item.file != relative);
    write_index(&root, &index)?;
    let path = root.join(relative);
    if path.exists() {
        fs::remove_file(&path).map_err(|error| format!("无法删除提示词文件：{error}"))?;
    }
    scan_at(&root)
}

#[tauri::command]
pub fn open_workflow_prompt_folder(app: AppHandle) -> Result<(), String> {
    let root = root_path(&app)?;
    fs::create_dir_all(&root).map_err(|error| format!("无法创建提示词目录：{error}"))?;
    let path = explorer_path(&root);
    #[cfg(target_os = "windows")]
    Command::new("explorer.exe").arg(&path).spawn().map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    Command::new("open").arg(&path).spawn().map_err(|error| error.to_string())?;
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    Command::new("xdg-open").arg(&path).spawn().map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(id: &str, file: &str, content: &str) -> WorkflowPromptInput {
        serde_json::from_value(serde_json::json!({
            "id": id, "category": "故事表达", "scopeId": "chat", "file": file,
            "name": "测试模板", "description": "说明", "content": content,
            "defaultContent": content, "enabled": true, "builtIn": false
        }))
        .unwrap()
    }

    #[test]
    fn prompt_file_is_plain_text_and_legacy_header_is_stripped() {
        let item = input("chat-test", "小说与影视/对话/测试模板.txt", "第一行\n第二行");
        assert_eq!(format_file(&item), "第一行\n第二行");
        let legacy = "---\nid: chat-test\nname: 测试模板\nscopeId: chat\nenabled: true\n---\n第一行\n第二行";
        let (header, body) = parse_legacy_header(legacy);
        assert_eq!(header.get("id").unwrap(), "chat-test");
        assert_eq!(body, "第一行\n第二行");
        let (empty, hand_written) = parse_legacy_header("直接写的提示词");
        assert!(empty.is_empty());
        assert_eq!(hand_written, "直接写的提示词");
    }

    #[test]
    fn rejects_unsafe_paths_and_scopes() {
        assert!(safe_file("小说与影视/对话/模板.txt").is_ok());
        assert!(safe_file("../secret.txt").is_err());
        assert!(safe_file("C:\\secret.txt").is_err());
        assert!(safe_file("小说与影视/对话/模板.json").is_err());
        let mut bad = input("x", "小说与影视/对话/模板.txt", "内容");
        bad.scope_id = "unknown".into();
        assert!(validate_input(&bad).is_err());
    }

    #[test]
    fn write_scan_round_trip_updates_existing_template() {
        let root = std::env::temp_dir().join(format!("aidy-workflow-prompts-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let library = write_at(&root, input("chat-test", "小说与影视/对话/测试模板.txt", "旧内容")).unwrap();
        assert_eq!(library.templates.len(), 1);
        assert_eq!(library.templates[0].content, "旧内容");
        let mut edited = input("chat-test", "小说与影视/对话/测试模板.txt", "新内容\n---\n不是头部");
        edited.enabled = false;
        let library = write_at(&root, edited).unwrap();
        assert_eq!(library.templates.len(), 1);
        assert_eq!(library.templates[0].content, "新内容\n---\n不是头部");
        assert!(!library.templates[0].enabled);
        let path = root.join("小说与影视/对话/测试模板.txt");
        fs::remove_file(&path).unwrap();
        let library = scan_at(&root).unwrap();
        assert!(library.templates.is_empty());
        assert_eq!(library.missing, vec!["chat-test"]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn same_id_can_live_in_two_categories() {
        let root = std::env::temp_dir().join(format!("aidy-workflow-prompts-categories-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        write_at(&root, input("chat-test", "小说与影视/对话/测试模板.txt", "小说版")).unwrap();
        let mut learning = input("chat-test", "学习与复刻/对话/测试模板.txt", "复刻版");
        learning.category = "仿古创新".into();
        let library = write_at(&root, learning).unwrap();
        assert_eq!(library.templates.len(), 2);
        let library = scan_at(&root).unwrap();
        assert_eq!(library.templates.len(), 2);
        assert!(library.templates.iter().any(|item| item.category == "故事表达" && item.content == "小说版"));
        assert!(library.templates.iter().any(|item| item.category == "仿古创新" && item.content == "复刻版"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn discovers_hand_created_txt_and_marks_uninitialized() {
        let root = std::env::temp_dir().join(format!("aidy-workflow-prompts-discover-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("小说与影视/故事框架")).unwrap();
        let library = scan_at(&root).unwrap();
        assert!(library.templates.is_empty());
        assert!(!library.initialized);
        fs::write(root.join("小说与影视/故事框架/外部模板.txt"), "外部正文").unwrap();
        let library = scan_at(&root).unwrap();
        assert_eq!(library.templates.len(), 1);
        let record = &library.templates[0];
        assert_eq!(record.category, "故事表达");
        assert_eq!(record.scope_id, "framework");
        assert_eq!(record.name, "外部模板");
        assert_eq!(record.content, "外部正文");
        assert!(!record.enabled);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn learning_category_never_has_detail_outline() {
        assert!(scope_allowed("故事表达", "detail-outline"));
        assert!(!scope_allowed("仿古创新", "detail-outline"));
        let root = std::env::temp_dir().join(format!("aidy-workflow-prompts-detail-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        // A hand-written txt in the learning category must not be discovered.
        fs::create_dir_all(root.join("学习与复刻/章节细纲")).unwrap();
        fs::write(root.join("学习与复刻/章节细纲/章节细纲生成.txt"), "手写细纲").unwrap();
        let library = scan_at(&root).unwrap();
        assert!(library.templates.is_empty());
        // The write path must reject it too.
        let mut bad = input("detail", "学习与复刻/章节细纲/章节细纲生成.txt", "细纲");
        bad.category = "仿古创新".into();
        bad.scope_id = "detail-outline".into();
        assert!(validate_input(&bad).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn legacy_index_drops_removed_canvas_category() {
        let root = std::env::temp_dir().join(format!("aidy-workflow-prompts-legacy-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("小说与影视/对话")).unwrap();
        fs::write(root.join("小说与影视/对话/小说版.txt"), "小说正文").unwrap();
        let legacy_template = |id: &str, category: &str, scope: &str, file: &str, name: &str| IndexTemplate {
            id: id.into(), category: category.into(), scope_id: scope.into(), file: file.into(), name: name.into(),
            description: String::new(), default_content: String::new(), enabled: true, built_in: false,
            content_separator: None, record_separator: None, output_start: None, output_end: None,
        };
        let legacy = PromptIndex {
            format: INDEX_FORMAT.into(),
            version: INDEX_VERSION,
            templates: vec![
                legacy_template("canvas", "无限画布", "chat", "AI无限画布/对话/画布.txt", "画布"),
                legacy_template("novel", "故事表达", "chat", "小说与影视/对话/小说版.txt", "小说版"),
            ],
        };
        fs::write(root.join(INDEX_NAME), serde_json::to_string(&legacy).unwrap()).unwrap();
        let library = scan_at(&root).unwrap();
        assert_eq!(library.templates.len(), 1);
        assert_eq!(library.templates[0].category, "故事表达");
        let _ = fs::remove_dir_all(&root);
    }
}
