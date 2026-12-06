//! File-backed custom prompt library.
//!
//! Each prompt lives as `<分类>/<名称>.txt`, with an optional sibling image
//! `<分类>/<名称>.jpg|png|webp` used as its cover. `_index.json` only maps a
//! stable id to a relative file path so ids survive external renames.

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Manager};

const INDEX_NAME: &str = "_index.json";
const INDEX_FORMAT: &str = "ai-director-custom-prompts-files";
const INDEX_VERSION: u32 = 1;
const MAX_TEXT_BYTES: usize = 480_000;
const MAX_COVER_BYTES: usize = 20 * 1024 * 1024;
const UNCATEGORIZED: &str = "未分类";
const COVER_EXTENSIONS: &[(&str, &str)] = &[("png", "image/png"), ("webp", "image/webp"), ("jpg", "image/jpeg"), ("jpeg", "image/jpeg")];

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomPromptFileInput {
    id: String,
    name: String,
    category: String,
    file: String,
    content: String,
    cover: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomPromptFileRecord {
    id: String,
    name: String,
    category: String,
    file: String,
    content: String,
    cover: String,
    hash: String,
    modified: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomPromptFileLibrary {
    root: String,
    prompts: Vec<CustomPromptFileRecord>,
    categories: Vec<String>,
    initialized: bool,
    missing: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IndexEntry {
    id: String,
    file: String,
}

#[derive(Debug, Deserialize, Serialize)]
struct PromptIndex {
    format: String,
    version: u32,
    prompts: Vec<IndexEntry>,
}

impl Default for PromptIndex {
    fn default() -> Self {
        Self { format: INDEX_FORMAT.into(), version: INDEX_VERSION, prompts: Vec::new() }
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
        Ok(development_root("自定义提示词"))
    }
    #[cfg(not(all(debug_assertions, not(feature = "custom-protocol"))))]
    {
        let directory = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("无法定位应用数据目录：{error}"))?
            .join("自定义提示词");
        fs::create_dir_all(&directory).map_err(|error| format!("无法创建提示词目录：{error}"))?;
        Ok(directory)
    }
}

fn valid_category_folder(folder: &str) -> bool {
    let name = folder.trim();
    !name.is_empty()
        && name.len() <= 30
        && name != "全部"
        && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
}

fn folder_from_category(category: &str) -> String {
    if category.trim().is_empty() { UNCATEGORIZED.into() } else { category.trim().into() }
}

fn category_from_folder(folder: &str) -> String {
    if folder == UNCATEGORIZED { String::new() } else { folder.into() }
}

fn safe_file(value: &str) -> Result<&str, String> {
    if value.is_empty() || value.len() > 300 || !value.to_ascii_lowercase().ends_with(".txt") {
        return Err("提示词文件路径无效。".into());
    }
    let path = Path::new(value);
    if path.is_absolute() || path.components().any(|part| !matches!(part, Component::Normal(_))) || path.components().count() != 2 {
        return Err("提示词文件必须位于「分类/名称.txt」。".into());
    }
    let folder = path.components().next().and_then(|part| part.as_os_str().to_str()).unwrap_or("");
    if !valid_category_folder(folder) {
        return Err("分类目录名称无效。".into());
    }
    Ok(value)
}

fn clean_header_value(value: &str) -> String {
    value.replace(|c: char| matches!(c, '\r' | '\n' | '\u{2028}' | '\u{2029}'), " ").trim().to_string()
}

// Legacy front matter is stripped on read and rewritten as plain text.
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

fn format_file(input: &CustomPromptFileInput) -> String {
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

fn remove_cover_files(text_path: &Path) {
    if let Some(stem) = text_path.file_stem() {
        for (extension, _) in COVER_EXTENSIONS {
            let path = text_path.with_file_name(format!("{}.{}", stem.to_string_lossy(), extension));
            if path.exists() {
                let _ = fs::remove_file(path);
            }
        }
    }
}

fn read_cover(text_path: &Path) -> String {
    let Some(stem) = text_path.file_stem() else { return String::new() };
    for (extension, mime) in COVER_EXTENSIONS {
        let path = text_path.with_file_name(format!("{}.{}", stem.to_string_lossy(), extension));
        if !path.is_file() { continue; }
        if let Ok(bytes) = fs::read(&path) {
            if bytes.len() <= MAX_COVER_BYTES {
                return format!("data:{mime};base64,{}", STANDARD.encode(bytes));
            }
        }
    }
    String::new()
}

fn write_cover(text_path: &Path, cover: &str) -> Result<(), String> {
    if cover.trim().is_empty() {
        remove_cover_files(text_path);
        return Ok(());
    }
    let body = cover
        .strip_prefix("data:image/")
        .and_then(|value| value.split_once(',').map(|(_, body)| body))
        .ok_or("封面图片格式无效。")?;
    let header = cover
        .strip_prefix("data:image/")
        .and_then(|value| value.split_once(';').map(|(mime, _)| mime))
        .unwrap_or("");
    let extension = match header {
        "png" => "png",
        "webp" => "webp",
        "jpeg" => "jpg",
        other => return Err(format!("不支持的封面图片格式：{other}")),
    };
    let bytes = STANDARD.decode(body).map_err(|_| "封面图片编码无效。".to_string())?;
    if bytes.len() > MAX_COVER_BYTES {
        return Err("封面图片不能超过 20 MB。".into());
    }
    remove_cover_files(text_path);
    let path = text_path.with_file_name(format!(
        "{}.{}",
        text_path.file_stem().unwrap_or_default().to_string_lossy(),
        extension
    ));
    atomic_write(&path, &bytes)
}

fn read_index(root: &Path) -> Result<PromptIndex, String> {
    let path = root.join(INDEX_NAME);
    if !path.exists() {
        return Ok(PromptIndex::default());
    }
    let text = fs::read_to_string(&path).map_err(|error| format!("无法读取提示词索引：{error}"))?;
    if text.len() > 5 * 1024 * 1024 {
        return Err("提示词索引文件不能超过 5 MB。".into());
    }
    let index: PromptIndex =
        serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|error| format!("提示词索引格式错误：{error}"))?;
    if index.format != INDEX_FORMAT || index.version != INDEX_VERSION {
        return Err("不支持此提示词索引版本。".into());
    }
    for item in &index.prompts {
        safe_file(&item.file)?;
        if item.id.trim().is_empty() {
            return Err("提示词索引包含无效编号。".into());
        }
    }
    Ok(index)
}

fn write_index(root: &Path, index: &PromptIndex) -> Result<(), String> {
    let text = serde_json::to_string_pretty(index).map_err(|error| error.to_string())? + "\n";
    atomic_write(&root.join(INDEX_NAME), text.as_bytes())
}

fn short_hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes())).chars().take(10).collect()
}

fn modified_seconds(path: &Path) -> u64 {
    fs::metadata(path)
        .ok()
        .and_then(|meta| meta.modified().ok())
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn discover_unindexed(root: &Path, index: &PromptIndex) -> Result<Vec<CustomPromptFileRecord>, String> {
    let indexed: BTreeSet<&str> = index.prompts.iter().map(|item| item.file.as_str()).collect();
    let mut used_ids: BTreeSet<String> = index.prompts.iter().map(|item| item.id.clone()).collect();
    let mut discovered = Vec::new();
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(_) => return Ok(discovered),
    };
    for entry in entries.flatten() {
        if !entry.path().is_dir() { continue; }
        let folder = entry.file_name().to_string_lossy().into_owned();
        if !valid_category_folder(&folder) { continue; }
        let category = category_from_folder(&folder);
        let files = match fs::read_dir(entry.path()) {
            Ok(files) => files,
            Err(_) => continue,
        };
        for file in files.flatten() {
            let path = file.path();
            if !path.is_file() || !path.to_string_lossy().to_ascii_lowercase().ends_with(".txt") { continue; }
            let relative = path.strip_prefix(root).map_err(|_| "提示词文件不在库目录中。".to_string())?
                .to_string_lossy().replace('\\', "/");
            if indexed.contains(relative.as_str()) { continue; }
            let text = match fs::read_to_string(&path) {
                Ok(text) if text.len() <= MAX_TEXT_BYTES => text,
                _ => continue,
            };
            let (header, body) = parse_legacy_header(&text);
            if !header.is_empty() { let _ = atomic_write(&path, body.as_bytes()); }
            let name = header.get("name").map(|value| clean_header_value(value))
                .filter(|value| !value.is_empty() && value.len() <= 60)
                .unwrap_or_else(|| path.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_else(|| "新建提示词".into()));
            let base_id = header.get("id").map(|value| clean_header_value(value))
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| format!("file-{}", short_hash(&relative)));
            let id = if used_ids.contains(&base_id) { format!("{}-{}", base_id, short_hash(&relative)) } else { base_id };
            used_ids.insert(id.clone());
            discovered.push(CustomPromptFileRecord {
                id,
                name,
                category: category.clone(),
                file: relative,
                content: body.to_string(),
                cover: read_cover(&path),
                hash: format!("{:x}", Sha256::digest(body.as_bytes())),
                modified: modified_seconds(&path),
            });
        }
    }
    Ok(discovered)
}

fn scan_at(root: &Path) -> Result<CustomPromptFileLibrary, String> {
    let index = read_index(root)?;
    let initialized = root.join(INDEX_NAME).exists();
    let mut prompts = Vec::new();
    let mut missing = Vec::new();
    let mut categories = BTreeSet::new();
    for item in &index.prompts {
        let path = root.join(safe_file(&item.file)?);
        let text = match fs::read_to_string(&path) {
            Ok(text) if text.len() <= MAX_TEXT_BYTES => text,
            _ => {
                missing.push(item.id.clone());
                continue;
            }
        };
        let (header, body) = parse_legacy_header(&text);
        if !header.is_empty() { let _ = atomic_write(&path, body.as_bytes()); }
        let name = header.get("name").map(|value| clean_header_value(value))
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| {
                path.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_else(|| item.id.clone())
            });
        let category = category_from_folder(
            Path::new(&item.file).components().next().and_then(|part| part.as_os_str().to_str()).unwrap_or(UNCATEGORIZED),
        );
        if !category.is_empty() { categories.insert(category.clone()); }
        prompts.push(CustomPromptFileRecord {
            id: item.id.clone(),
            name,
            category,
            file: item.file.clone(),
            content: body.to_string(),
            cover: read_cover(&path),
            hash: format!("{:x}", Sha256::digest(body.as_bytes())),
            modified: modified_seconds(&path),
        });
    }
    prompts.extend(discover_unindexed(root, &index)?);
    for entry in fs::read_dir(root).into_iter().flatten().flatten() {
        if !entry.path().is_dir() { continue; }
        let folder = entry.file_name().to_string_lossy().into_owned();
        if valid_category_folder(&folder) {
            let category = category_from_folder(&folder);
            if !category.is_empty() { categories.insert(category); }
        }
    }
    prompts.sort_by(|a, b| a.category.cmp(&b.category).then(a.name.cmp(&b.name)).then(a.file.cmp(&b.file)));
    Ok(CustomPromptFileLibrary {
        root: root.to_string_lossy().into_owned(),
        prompts,
        categories: categories.into_iter().collect(),
        initialized,
        missing,
    })
}

fn validate_input(input: &CustomPromptFileInput) -> Result<(), String> {
    if input.id.trim().is_empty() || input.id.len() > 160 || input.name.trim().is_empty() || input.name.len() > 60 {
        return Err("提示词编号或名称无效。".into());
    }
    if !valid_category_folder(&folder_from_category(&input.category)) {
        return Err("分类名称无效。".into());
    }
    let file = safe_file(&input.file)?;
    let folder = Path::new(file).components().next().and_then(|part| part.as_os_str().to_str()).unwrap_or("");
    if folder != folder_from_category(&input.category) {
        return Err("提示词文件路径与分类不一致。".into());
    }
    if input.content.len() > MAX_TEXT_BYTES {
        return Err("单个提示词正文不能超过 120000 个字符。".into());
    }
    Ok(())
}

fn write_at(root: &Path, input: CustomPromptFileInput) -> Result<CustomPromptFileLibrary, String> {
    validate_input(&input)?;
    let mut index = read_index(root)?;
    let relative = safe_file(&input.file)?.to_string();
    let path = root.join(&relative);
    atomic_write(&path, format_file(&input).as_bytes())?;
    write_cover(&path, &input.cover)?;
    index.prompts.retain(|item| item.file != relative && item.id != input.id);
    index.prompts.push(IndexEntry { id: input.id.clone(), file: relative });
    write_index(root, &index)?;
    scan_at(root)
}

fn delete_at(root: &Path, file: &str) -> Result<CustomPromptFileLibrary, String> {
    let relative = safe_file(file)?.to_string();
    let mut index = read_index(root)?;
    index.prompts.retain(|item| item.file != relative);
    write_index(root, &index)?;
    let path = root.join(&relative);
    if path.exists() {
        fs::remove_file(&path).map_err(|error| format!("无法删除提示词文件：{error}"))?;
    }
    remove_cover_files(&path);
    scan_at(root)
}

fn prune_category(root: &Path, category: &str) -> Result<CustomPromptFileLibrary, String> {
    let folder = folder_from_category(category);
    if folder != UNCATEGORIZED && valid_category_folder(&folder) {
        let path = root.join(&folder);
        if path.is_dir() {
            let has_text = fs::read_dir(&path)
                .map(|entries| entries.flatten().any(|entry| entry.path().extension().and_then(|ext| ext.to_str()) == Some("txt")))
                .unwrap_or(false);
            if !has_text {
                let _ = fs::remove_dir_all(path);
            }
        }
    }
    scan_at(root)
}

// An empty category exists only as a folder on disk. Without this the UI would
// save the name in settings and lose it on the next file scan.
fn create_category_at(root: &Path, category: &str) -> Result<CustomPromptFileLibrary, String> {
    let folder = folder_from_category(category);
    if !valid_category_folder(&folder) {
        return Err("分类名称无效。".into());
    }
    fs::create_dir_all(root.join(&folder)).map_err(|error| format!("无法创建分类文件夹：{error}"))?;
    scan_at(root)
}

#[tauri::command]
pub fn custom_prompt_root(app: AppHandle) -> Result<String, String> {
    Ok(root_path(&app)?.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn scan_custom_prompt_files(app: AppHandle) -> Result<CustomPromptFileLibrary, String> {
    scan_at(&root_path(&app)?)
}

#[tauri::command]
pub fn write_custom_prompt_file(app: AppHandle, prompt: CustomPromptFileInput) -> Result<CustomPromptFileLibrary, String> {
    write_at(&root_path(&app)?, prompt)
}

#[tauri::command]
pub fn delete_custom_prompt_file(app: AppHandle, file: String) -> Result<CustomPromptFileLibrary, String> {
    delete_at(&root_path(&app)?, &file)
}

#[tauri::command]
pub fn seed_custom_prompt_files(app: AppHandle, prompts: Vec<CustomPromptFileInput>) -> Result<CustomPromptFileLibrary, String> {
    let root = root_path(&app)?;
    if root.join(INDEX_NAME).exists() {
        return scan_at(&root);
    }
    for prompt in prompts {
        write_at(&root, prompt)?;
    }
    if !root.join(INDEX_NAME).exists() {
        write_index(&root, &PromptIndex::default())?;
    }
    scan_at(&root)
}

#[tauri::command]
pub fn remove_custom_prompt_category_folder(app: AppHandle, category: String) -> Result<CustomPromptFileLibrary, String> {
    prune_category(&root_path(&app)?, &category)
}

#[tauri::command]
pub fn create_custom_prompt_category_folder(app: AppHandle, category: String) -> Result<CustomPromptFileLibrary, String> {
    create_category_at(&root_path(&app)?, &category)
}

#[tauri::command]
pub fn open_custom_prompt_folder(app: AppHandle) -> Result<(), String> {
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

    fn input(id: &str, file: &str, category: &str, content: &str, cover: &str) -> CustomPromptFileInput {
        CustomPromptFileInput {
            id: id.into(), name: "测试提示词".into(), category: category.into(), file: file.into(),
            content: content.into(), cover: cover.into(),
        }
    }

    #[test]
    fn prompt_file_is_plain_text_and_legacy_header_is_stripped() {
        let item = input("p1", "风格/测试提示词.txt", "风格", "第一行\n第二行", "");
        assert_eq!(format_file(&item), "第一行\n第二行");
        let legacy = "---\nid: p1\nname: 测试提示词\n---\n第一行\n第二行";
        let (header, body) = parse_legacy_header(legacy);
        assert_eq!(header.get("id").unwrap(), "p1");
        assert_eq!(body, "第一行\n第二行");
        let (empty, hand) = parse_legacy_header("直接写的正文");
        assert!(empty.is_empty());
        assert_eq!(hand, "直接写的正文");
    }

    #[test]
    fn rejects_unsafe_paths_and_categories() {
        assert!(safe_file("风格/提示词.txt").is_ok());
        assert!(safe_file("未分类/提示词.txt").is_ok());
        assert!(safe_file("../secret.txt").is_err());
        assert!(safe_file("提示词.txt").is_err());
        assert!(safe_file("风格/子目录/提示词.txt").is_err());
        assert!(safe_file("全部/提示词.txt").is_err());
        let mut bad = input("p1", "风格/提示词.txt", "其他", "正文", "");
        assert!(validate_input(&bad).is_err());
        bad.category = "风格".into();
        assert!(validate_input(&bad).is_ok());
    }

    #[test]
    fn write_scan_cover_delete_round_trip() {
        let root = std::env::temp_dir().join(format!("aidy-custom-prompts-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let cover = format!("data:image/png;base64,{}", STANDARD.encode(b"cover"));
        let library = write_at(&root, input("p1", "风格/测试提示词.txt", "风格", "旧正文", &cover)).unwrap();
        assert_eq!(library.prompts.len(), 1);
        assert_eq!(library.prompts[0].content, "旧正文");
        assert_eq!(library.prompts[0].cover, cover);
        assert!(root.join("风格/测试提示词.png").is_file());
        write_at(&root, input("p1", "风格/测试提示词.txt", "风格", "新正文", "")).unwrap();
        let library = scan_at(&root).unwrap();
        assert_eq!(library.prompts[0].content, "新正文");
        assert!(!root.join("风格/测试提示词.png").exists());
        delete_at(&root, "风格/测试提示词.txt").unwrap();
        let library = scan_at(&root).unwrap();
        assert!(library.prompts.is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn empty_category_folder_survives_rescan() {
        let root = std::env::temp_dir().join(format!("aidy-custom-prompts-category-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        write_index(&root, &PromptIndex::default()).unwrap();
        let library = create_category_at(&root, "风格").unwrap();
        assert_eq!(library.categories, vec!["风格".to_string()]);
        assert!(root.join("风格").is_dir());
        let rescanned = scan_at(&root).unwrap();
        assert_eq!(rescanned.categories, vec!["风格".to_string()]);
        assert!(create_category_at(&root, "../escape").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn discovers_external_txt_and_maps_uncategorized() {
        let root = std::env::temp_dir().join(format!("aidy-custom-prompts-discover-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("未分类")).unwrap();
        fs::write(root.join("未分类/外部提示词.txt"), "外部正文").unwrap();
        let library = scan_at(&root).unwrap();
        assert!(!library.initialized);
        assert_eq!(library.prompts.len(), 1);
        let record = &library.prompts[0];
        assert_eq!(record.category, "");
        assert_eq!(record.name, "外部提示词");
        assert_eq!(record.content, "外部正文");
        assert!(record.id.starts_with("file-"));
        let _ = fs::remove_dir_all(&root);
    }
}
