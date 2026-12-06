//! Folder-backed asset library for `AI生成/资产/<角色|场景|道具>`.
//!
//! The directory is the source of truth for image assets: one `<主体>.txt`
//! sidecar holds the subject description, and image files named `<主体>.png`
//! or `<主体>-<变体>.png` are the variants. On load/reload the folder is
//! scanned and merged into `mediaLibrary.assets` / `mediaLibrary.visualAssets`.
//! Files removed from the folder are removed from the asset list as well.

use chrono::Utc;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::UNIX_EPOCH,
};

const ASSET_ROOT: &str = "AI生成/资产";
const CATEGORY_DIRS: [(&str, &str); 3] = [("角色", "character"), ("场景", "scene"), ("道具", "prop")];
const IMAGE_EXTENSIONS: [&str; 6] = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];

static BASELINES: OnceLock<Mutex<HashMap<PathBuf, String>>> = OnceLock::new();
fn baselines() -> &'static Mutex<HashMap<PathBuf, String>> {
    BASELINES.get_or_init(Default::default)
}

fn asset_root(project: &Path) -> PathBuf {
    project.join(ASSET_ROOT)
}

fn normalize(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

fn digest(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}

fn safe_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|character| {
            if "\\/:*?\"<>|\r\n\t".contains(character) {
                '_'
            } else {
                character
            }
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "未命名主体".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn category_cn(category: &str) -> Option<&'static str> {
    CATEGORY_DIRS
        .iter()
        .find(|(_, english)| *english == category)
        .map(|(chinese, _)| *chinese)
}

fn is_image(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| IMAGE_EXTENSIONS.iter().any(|item| item.eq_ignore_ascii_case(extension)))
        .unwrap_or(false)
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

/// Signature of every sidecar and image file under the asset directory.
pub fn folder_signature(project: &Path) -> String {
    let root = asset_root(project);
    let mut entries = Vec::new();
    for (chinese, _) in CATEGORY_DIRS {
        let directory = root.join(chinese);
        let Ok(read_dir) = fs::read_dir(directory) else {
            continue;
        };
        for entry in read_dir.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let is_sidecar = path.extension().and_then(|item| item.to_str()) == Some("txt");
            if is_sidecar || is_image(&path) {
                entries.push(file_version(&path));
            }
        }
    }
    entries.sort();
    digest(&entries.join("\n"))
}

/// Remember the current folder state. Called on load and after every sync.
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

/// True when files in the asset directory changed since the last sync.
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

fn description_of(value: &Value, key: &str) -> String {
    match value.get(key) {
        Some(Value::String(text)) => text.clone(),
        _ => String::new(),
    }
}

#[derive(Default)]
struct Subject {
    description: String,
    variants: Vec<(String, PathBuf)>,
}

fn read_sidecars(root: &Path, category: &str, existing_descriptions: &BTreeMap<String, String>) -> BTreeMap<String, Subject> {
    let mut subjects: BTreeMap<String, Subject> = BTreeMap::new();
    let directory = root.join(category);
    if let Ok(read_dir) = fs::read_dir(&directory) {
        for entry in read_dir.flatten() {
            let path = entry.path();
            if path.extension().and_then(|item| item.to_str()) != Some("txt") || !path.is_file() {
                continue;
            }
            let Some(name) = path.file_stem().and_then(|item| item.to_str()) else {
                continue;
            };
            let name = safe_name(name);
            let description = fs::read_to_string(&path)
                .map(|text| normalize(&text))
                .unwrap_or_default();
            let description = if description.trim().is_empty() {
                existing_descriptions.get(&name).cloned().unwrap_or_default()
            } else {
                description
            };
            subjects.insert(name, Subject { description, variants: Vec::new() });
        }
    }
    subjects
}

fn existing_visual_descriptions(content: &Value) -> BTreeMap<String, String> {
    let mut result = BTreeMap::new();
    if let Some(visuals) = content
        .get("mediaLibrary")
        .and_then(|library| library.get("visualAssets"))
        .and_then(Value::as_array)
    {
        for visual in visuals {
            let category = text_field(visual, "category");
            if category_cn(&category).is_none() {
                continue;
            }
            let name = safe_name(&text_field(visual, "name"));
            if !name.is_empty() {
                result.insert(name, description_of(visual, "description"));
            }
        }
    }
    result
}

fn scan_subjects(project: &Path, content: &Value) -> BTreeMap<(String, String), Subject> {
    let root = asset_root(project);
    let existing_descriptions = existing_visual_descriptions(content);
    let mut all = BTreeMap::new();
    for (chinese, english) in CATEGORY_DIRS {
        let mut subjects = read_sidecars(&root, chinese, &existing_descriptions);
        let directory = root.join(chinese);
        let mut images = Vec::new();
        if let Ok(read_dir) = fs::read_dir(&directory) {
            for entry in read_dir.flatten() {
                let path = entry.path();
                if path.is_file() && is_image(&path) {
                    images.push(path);
                }
            }
        }
        images.sort();
        for path in images {
            let stem = path
                .file_stem()
                .and_then(|item| item.to_str())
                .unwrap_or_default()
                .to_owned();
            let mut matched = None;
            if subjects.contains_key(&stem) {
                matched = Some((stem.clone(), String::new()));
            } else {
                let mut candidates: Vec<&String> = subjects
                    .keys()
                    .filter(|name| stem.starts_with(&format!("{name}-")))
                    .collect();
                candidates.sort_by_key(|name| std::cmp::Reverse(name.len()));
                if let Some(name) = candidates.first() {
                    let variant = stem
                        .strip_prefix(&format!("{name}-"))
                        .unwrap_or_default()
                        .to_owned();
                    matched = Some(((*name).clone(), variant));
                }
            }
            let (subject, variant) = matched.unwrap_or_else(|| {
                let name = safe_name(&stem);
                if !subjects.contains_key(&name) {
                    let description = existing_descriptions.get(&name).cloned().unwrap_or_default();
                    subjects.insert(name.clone(), Subject { description, variants: Vec::new() });
                }
                (name, String::new())
            });
            subjects.get_mut(&subject).unwrap().variants.push((variant, path));
        }
        for (name, subject) in subjects {
            if !subject.variants.is_empty() {
                all.insert((english.to_owned(), name), subject);
            }
        }
    }
    all
}

fn asset_id_map(content: &Value) -> HashMap<String, String> {
    let mut result = HashMap::new();
    if let Some(assets) = content
        .get("mediaLibrary")
        .and_then(|library| library.get("assets"))
        .and_then(Value::as_array)
    {
        for asset in assets {
            let id = text_field(asset, "id");
            if id.is_empty() {
                continue;
            }
            for key in ["originalPath", "localPath", "url", "path"] {
                let value = text_field(asset, key);
                if value.is_empty() {
                    continue;
                }
                let file = value.rsplit(['/', '\\']).next().unwrap_or("").to_ascii_lowercase();
                if !file.is_empty() {
                    result.entry(file).or_insert_with(|| id.clone());
                }
            }
        }
    }
    result
}

fn remove_pruned_ids(value: &mut Value, removed: &HashSet<String>) {
    match value {
        Value::Array(items) => {
            items.retain(|item| !matches!(item, Value::String(text) if removed.contains(text)));
            for item in items.iter_mut() {
                remove_pruned_ids(item, removed);
            }
        }
        Value::Object(object) => {
            let keys: Vec<String> = object.keys().cloned().collect();
            for key in keys {
                let prune = object
                    .get(&key)
                    .and_then(Value::as_str)
                    .map(|text| removed.contains(text))
                    .unwrap_or(false);
                if prune {
                    object.remove(&key);
                } else if let Some(child) = object.get_mut(&key) {
                    remove_pruned_ids(child, removed);
                }
            }
        }
        _ => {}
    }
}

/// Write one `<主体>.txt` sidecar per image visual asset.
pub fn sync_sidecars(project: &Path, content: &Value) -> Result<(), String> {
    let root = asset_root(project);
    let Some(visuals) = content
        .get("mediaLibrary")
        .and_then(|library| library.get("visualAssets"))
        .and_then(Value::as_array)
    else {
        mark_synced(project);
        return Ok(());
    };
    for visual in visuals {
        let category = text_field(visual, "category");
        let Some(chinese) = category_cn(&category) else {
            continue;
        };
        let name = safe_name(&text_field(visual, "name"));
        if name.is_empty() {
            continue;
        }
        let directory = root.join(chinese);
        fs::create_dir_all(&directory).map_err(|error| format!("无法创建资产目录：{error}"))?;
        let path = directory.join(format!("{name}.txt"));
        let description = normalize(&description_of(visual, "description"));
        // Never overwrite a sidecar the user edited but that has not been reloaded yet.
        if path.is_file() && description.trim().is_empty() {
            continue;
        }
        let mut data = description;
        if !data.is_empty() && !data.ends_with('\n') {
            data.push('\n');
        }
        fs::write(&path, data.as_bytes()).map_err(|error| format!("无法写入资产说明：{error}"))?;
    }
    mark_synced(project);
    Ok(())
}

/// Merge the asset folder into a loaded project content value.
pub fn overlay_from_folder(project: &Path, content: &mut Value) -> Result<(), String> {
    let subjects = scan_subjects(project, content);
    let id_map = asset_id_map(content);
    let Some(library) = content.get_mut("mediaLibrary") else {
        mark_synced(project);
        return Ok(());
    };
    let old_assets = library
        .get("assets")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let old_visuals = library
        .get("visualAssets")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut kept_assets: BTreeMap<String, Value> = BTreeMap::new();
    for asset in &old_assets {
        let id = text_field(asset, "id");
        if !id.is_empty() {
            kept_assets.insert(id, asset.clone());
        }
    }
    let mut new_visuals: Vec<Value> = Vec::new();
    let mut new_ids = BTreeSet::new();

    // Audio and unknown visual categories are kept untouched.
    for visual in &old_visuals {
        let category = text_field(visual, "category");
        if category_cn(&category).is_none() {
            new_visuals.push(visual.clone());
        }
    }

    for ((english, name), subject) in subjects {
        let chinese = category_cn(&english).unwrap_or("其他");
        let visual_id = old_visuals
            .iter()
            .find(|visual| text_field(visual, "category") == english && safe_name(&text_field(visual, "name")) == name)
            .map(|visual| text_field(visual, "id"))
            .filter(|id| !id.is_empty())
            .unwrap_or_else(|| format!("visual-asset-{}", &digest(&format!("visual|{english}|{name}"))[..16]));

        let mut ids = Vec::new();
        let mut version_names = Map::new();
        let mut primary: Option<String> = None;
        let mut variants: Vec<(String, PathBuf)> = subject.variants;
        variants.sort_by(|a, b| a.0.cmp(&b.0));
        for (variant, path) in variants {
            let file_name = path
                .file_name()
                .and_then(|item| item.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            let id = id_map
                .get(&file_name)
                .cloned()
                .unwrap_or_else(|| {
                    format!("image-asset-{}", &digest(&format!("asset|{english}|{name}|{variant}|{file_name}"))[..16])
                });
            if !new_ids.insert(id.clone()) {
                continue;
            }
            let display = if variant.is_empty() {
                name.clone()
            } else {
                format!("{name}({variant})")
            };
            let path_text = path_string(&path);
            let mut asset = kept_assets.remove(&id).unwrap_or_else(|| json!({}));
            let asset_object = match asset.as_object_mut() {
                Some(object) => object,
                None => continue,
            };
            let thumbnail = asset_object
                .get("url")
                .and_then(Value::as_str)
                .filter(|text| text.contains("缩略图"))
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| path_text.clone());
            asset_object.insert("id".to_owned(), json!(id));
            asset_object.insert("kind".to_owned(), json!("image"));
            asset_object.insert("name".to_owned(), json!(display));
            asset_object.insert("originalPath".to_owned(), json!(path_text));
            asset_object.insert("url".to_owned(), json!(thumbnail));
            asset_object.insert("source".to_owned(), json!("AI 生成资产目录"));
            if asset_object.get("prompt").and_then(Value::as_str).unwrap_or("").is_empty() {
                asset_object.insert("prompt".to_owned(), json!(subject.description));
            }
            kept_assets.insert(id.clone(), asset);
            if primary.is_none() && variant.is_empty() {
                primary = Some(id.clone());
            }
            if !variant.is_empty() {
                version_names.insert(id.clone(), json!(variant));
            }
            ids.push(id);
        }
        if ids.is_empty() {
            continue;
        }
        let primary_id = primary.unwrap_or_else(|| ids[0].clone());
        let old_visual = old_visuals
            .iter()
            .find(|visual| text_field(visual, "id") == visual_id);
        let mut visual = old_visual.cloned().unwrap_or_else(|| json!({}));
        let visual_object = match visual.as_object_mut() {
            Some(object) => object,
            None => continue,
        };
        if !visual_object.contains_key("createdAt") {
            visual_object.insert("createdAt".to_owned(), json!(Utc::now().to_rfc3339()));
        }
        let description = if subject.description.trim().is_empty() {
            old_visual.map(|item| description_of(item, "description")).unwrap_or_default()
        } else {
            subject.description.clone()
        };
        visual_object.insert("id".to_owned(), json!(visual_id));
        visual_object.insert("category".to_owned(), json!(english));
        visual_object.insert("name".to_owned(), json!(name));
        visual_object.insert("description".to_owned(), json!(description));
        visual_object.insert("imageAssetId".to_owned(), json!(primary_id));
        visual_object.insert("imageVersionIds".to_owned(), json!(ids));
        visual_object.insert("imageVersionNames".to_owned(), Value::Object(version_names));
        let _ = chinese;
        new_visuals.push(visual);
    }

    let mut removed = HashSet::new();
    for visual in &old_visuals {
        let category = text_field(visual, "category");
        if category_cn(&category).is_none() {
            continue;
        }
        for id in [
            text_field(visual, "imageAssetId"),
        ]
        .into_iter()
        .chain(
            visual
                .get("imageVersionIds")
                .and_then(Value::as_array)
                .into_iter()
                .flat_map(|items| items.iter().filter_map(Value::as_str).map(ToOwned::to_owned)),
        ) {
            if !id.is_empty() && !new_ids.contains(&id) {
                removed.insert(id);
            }
        }
    }
    for id in &removed {
        kept_assets.remove(id);
    }
    remove_pruned_ids(library, &removed);

    let assets: Vec<Value> = kept_assets.into_values().collect();
    if let Some(object) = library.as_object_mut() {
        object.insert("assets".to_owned(), json!(assets));
        object.insert("visualAssets".to_owned(), json!(new_visuals));
    }
    mark_synced(project);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("aidy-asset-library-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample_content() -> Value {
        json!({
            "mediaLibrary": {
                "assets": [],
                "visualAssets": []
            }
        })
    }

    #[test]
    fn scans_subjects_variants_and_sidecars() {
        let dir = temp_dir("scan");
        let folder = dir.join(ASSET_ROOT).join("角色");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("苏木晴.txt"), "描述一").unwrap();
        fs::write(folder.join("苏木晴.png"), b"image").unwrap();
        fs::write(folder.join("苏木晴-版本2.png"), b"image2").unwrap();
        let mut content = sample_content();
        overlay_from_folder(&dir, &mut content).unwrap();
        let visuals = content["mediaLibrary"]["visualAssets"].as_array().unwrap();
        assert_eq!(visuals.len(), 1);
        assert_eq!(visuals[0]["name"], json!("苏木晴"));
        assert_eq!(visuals[0]["category"], json!("character"));
        assert_eq!(visuals[0]["description"], json!("描述一"));
        assert_eq!(visuals[0]["imageVersionIds"].as_array().unwrap().len(), 2);
        assert_eq!(content["mediaLibrary"]["assets"].as_array().unwrap().len(), 2);
        assert_eq!(folder.join("苏木晴.txt").read_text(), "描述一");
        fs::remove_dir_all(&dir).unwrap();
    }

    trait ReadText {
        fn read_text(&self) -> String;
    }
    impl ReadText for PathBuf {
        fn read_text(&self) -> String {
            fs::read_to_string(self).unwrap()
        }
    }

    #[test]
    fn removed_files_are_pruned_from_library() {
        let dir = temp_dir("prune");
        let folder = dir.join(ASSET_ROOT).join("道具");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("竹剪.txt"), "").unwrap();
        fs::write(folder.join("竹剪.png"), b"image").unwrap();
        fs::write(folder.join("竹剪-版本2.png"), b"image2").unwrap();
        let mut content = sample_content();
        overlay_from_folder(&dir, &mut content).unwrap();
        assert_eq!(content["mediaLibrary"]["assets"].as_array().unwrap().len(), 2);
        fs::remove_file(folder.join("竹剪-版本2.png")).unwrap();
        overlay_from_folder(&dir, &mut content).unwrap();
        assert_eq!(content["mediaLibrary"]["assets"].as_array().unwrap().len(), 1);
        let visuals = content["mediaLibrary"]["visualAssets"].as_array().unwrap();
        assert_eq!(visuals[0]["imageVersionIds"].as_array().unwrap().len(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn signature_tracks_folder_changes() {
        let dir = temp_dir("signature");
        init_baseline(&dir);
        assert!(!changed(&dir));
        let folder = dir.join(ASSET_ROOT).join("场景");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("百草药圃.png"), b"image").unwrap();
        assert!(changed(&dir));
        mark_synced(&dir);
        assert!(!changed(&dir));
        fs::remove_dir_all(&dir).unwrap();
    }
}
