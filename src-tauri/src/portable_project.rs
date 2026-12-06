use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};
use zip::write::SimpleFileOptions;

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PortableManifest {
    pub version: u32,
    pub paths: Vec<String>,
    pub missing_files: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExportResult {
    pub bundled_files: usize,
    pub missing_files: Vec<String>,
}

fn is_path_field(key: &str) -> bool {
    matches!(
        key,
        "path"
            | "localPath"
            | "originalPath"
            | "thumbnailPath"
            | "referencePath"
            | "audioPath"
            | "downloadedPath"
            | "generatedImages"
            | "url"
            | "originUrl"
    )
}

fn safe_name(path: &Path, index: usize) -> String {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("asset");
    let clean: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!("{index:04}-{clean}")
}

fn normalize(value: &str) -> String {
    value.replace('\\', "/")
}

fn include_task_references(
    directory: &Path,
    root: &Path,
    files: &mut Vec<(PathBuf, String)>,
) -> Result<(), String> {
    if !directory.is_dir() {
        return Ok(());
    }
    for entry in fs::read_dir(directory).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if entry.file_type().map_err(|e| e.to_string())?.is_symlink() {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            include_task_references(&path, root, files)?;
        } else if path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
            matches!(
                e.to_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "webp" | "txt"
            )
        }) {
            let name = normalize(
                &path
                    .strip_prefix(root)
                    .map_err(|e| e.to_string())?
                    .to_string_lossy(),
            );
            if !files.iter().any(|(_, existing)| existing == &name) {
                files.push((path, name));
            }
        }
    }
    Ok(())
}

fn rewrite_paths(value: &mut Value, replacements: &HashMap<String, String>) {
    match value {
        Value::String(text) => {
            if let Some(replacement) = replacements.get(text) {
                *text = replacement.clone();
            }
        }
        Value::Array(items) => items
            .iter_mut()
            .for_each(|item| rewrite_paths(item, replacements)),
        Value::Object(object) => {
            let old = std::mem::take(object);
            for (key, mut item) in old {
                rewrite_paths(&mut item, replacements);
                object.insert(replacements.get(&key).cloned().unwrap_or(key), item);
            }
        }
        _ => {}
    }
}

fn add_id_replacements(replacements: &mut HashMap<String, String>) {
    for (from, to) in replacements.clone() {
        for prefix in ["image-", "video-", "learning-reference:", "learning-clip:", "learning-video:"] {
            replacements.insert(format!("{prefix}{from}"), format!("{prefix}{to}"));
        }
    }
}

// Update project-owned paths and path-derived identifiers when the folder moves.
fn moved_path(text: &str, old: &str, new: &str) -> Option<String> {
    let (id, path) = ["learning-reference:", "learning-clip:", "learning-video:", "image-", "video-", ""]
        .into_iter().find_map(|prefix| text.strip_prefix(prefix).map(|path| (prefix, path)))?;
    let (extended, plain) = if let Some(path) = path.strip_prefix(r"\\?\") { (r"\\?\", path) } else { ("", path) };
    let normalized = plain.replace('\\', "/");
    let old_normalized = old.trim_end_matches(['/', '\\']).replace('\\', "/");
    // ASCII case folding preserves byte offsets in UTF-8 paths.
    if normalized.len() < old_normalized.len() || !normalized.is_char_boundary(old_normalized.len())
        || !normalized[..old_normalized.len()].eq_ignore_ascii_case(&old_normalized)
        || (normalized.len() > old_normalized.len() && normalized.as_bytes()[old_normalized.len()] != b'/') {
        return None;
    }
    let new_path = if plain.contains('/') && !plain.contains('\\') { new.replace('\\', "/") } else { new.to_owned() };
    Some(format!("{id}{extended}{new_path}{}", &plain[old_normalized.len()..]))
}

pub(crate) fn relocate_project_paths(value: &mut Value, old: &str, new: &str) -> Result<(), String> {
    match value {
        Value::String(text) => if let Some(replacement) = moved_path(text, old, new) { *text = replacement; },
        Value::Array(items) => for item in items { relocate_project_paths(item, old, new)?; },
        Value::Object(object) => {
            let mut updated = serde_json::Map::new();
            for (key, mut item) in std::mem::take(object) {
                relocate_project_paths(&mut item, old, new)?;
                let key = moved_path(&key, old, new).unwrap_or(key);
                if updated.insert(key, item).is_some() { return Err("项目路径迁移产生重复键，无法重命名。".into()); }
            }
            *object = updated;
        }
        _ => {}
    }
    Ok(())
}

pub(crate) fn relocate_path(text: &str, old: &str, new: &str) -> Option<String> {
    moved_path(text, old, new)
}

pub(crate) fn project_cover_path(content: &Value) -> Option<String> {
    content
        .pointer("/mediaLibrary/projectCover")
        .and_then(|cover| {
            cover
                .get("thumbnailPath")
                .or_else(|| cover.get("originalPath"))
        })
        .and_then(Value::as_str)
        .map(str::to_owned)
}

pub(crate) fn local_source(text: &str) -> Option<PathBuf> {
    let encoded = [
        "http://asset.localhost/",
        "https://asset.localhost/",
        "asset://localhost/",
        "asset://",
    ]
    .into_iter()
    .find_map(|prefix| text.strip_prefix(prefix));
    if let Some(encoded) = encoded {
        let mut bytes = Vec::new();
        let raw = encoded.as_bytes();
        let mut i = 0;
        while i < raw.len() {
            if raw[i] == b'%' && i + 2 < raw.len() {
                if let Ok(byte) = u8::from_str_radix(&encoded[i + 1..i + 3], 16) {
                    bytes.push(byte);
                    i += 3;
                    continue;
                }
            }
            bytes.push(raw[i]);
            i += 1;
        }
        return String::from_utf8(bytes).ok().map(PathBuf::from);
    }
    if text.starts_with("data:") || text.contains("://") {
        None
    } else {
        Some(PathBuf::from(text))
    }
}

fn collect(
    value: &Value,
    key: Option<&str>,
    root: &Path,
    replacements: &mut HashMap<String, String>,
    files: &mut Vec<(PathBuf, String)>,
    missing: &mut Vec<String>,
) {
    match value {
        Value::String(text) if key.is_some_and(is_path_field) => {
            if text.is_empty() || text.starts_with("data:") {
                return;
            }
            if replacements.contains_key(text) || missing.contains(text) {
                return;
            }
            let Some(original) = local_source(text) else {
                return;
            };
            if matches!(key, Some("url" | "originUrl"))
                && !original.is_absolute()
                && !text.starts_with("assets/")
                && !text.starts_with("assets\\")
            {
                return;
            }
            let source = if original.is_absolute() {
                original.clone()
            } else {
                root.join(&original)
            };
            if !source.is_file() {
                let placeholder =
                    format!("assets/missing/{}", safe_name(&source, missing.len() + 1));
                missing.push(text.clone());
                replacements.insert(text.clone(), placeholder);
                return;
            }
            let canonical = fs::canonicalize(&source).unwrap_or_else(|_| source.clone());
            if let Some((_, relative)) = files
                .iter()
                .find(|(p, _)| fs::canonicalize(p).is_ok_and(|p| p == canonical))
            {
                replacements.insert(text.clone(), relative.clone());
                return;
            }
            let canonical_root = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
            let candidate = canonical
                .strip_prefix(&canonical_root)
                .ok()
                .map(|p| normalize(&p.to_string_lossy()));
            let relative = if let Some(relative) = candidate.filter(|p| safe_archive_path(p)) {
                relative
            } else {
                format!("assets/portable/{}", safe_name(&source, files.len() + 1))
            };
            files.push((source.clone(), relative.clone()));
            replacements.insert(text.clone(), relative);
        }
        Value::Array(items) => items
            .iter()
            .for_each(|item| collect(item, key, root, replacements, files, missing)),
        Value::Object(object) => object.iter().for_each(|(child_key, child)| {
            collect(child, Some(child_key), root, replacements, files, missing)
        }),
        _ => {}
    }
}

pub(crate) fn prepare_export(
    content: &mut Value,
    root: &Path,
) -> (PortableManifest, Vec<(PathBuf, String)>) {
    let mut replacements = HashMap::new();
    let mut files = Vec::new();
    let mut missing_files = Vec::new();
    collect(
        content,
        None,
        root,
        &mut replacements,
        &mut files,
        &mut missing_files,
    );
    // Archived URLs in old chats can point to the same file; use that durable
    // reference instead of requiring the original CDN URL on the new computer.
    if let Some(assets) = content
        .pointer("/mediaLibrary/assets")
        .and_then(Value::as_array)
    {
        for asset in assets {
            let archived = asset
                .get("originalPath")
                .or_else(|| asset.get("localPath"))
                .and_then(Value::as_str)
                .and_then(|p| replacements.get(p))
                .cloned();
            if let Some(archived) = archived {
                for key in ["originUrl", "url"] {
                    if let Some(url) = asset.get(key).and_then(Value::as_str).filter(|s| {
                        s.starts_with("http://")
                            || s.starts_with("https://")
                            || s.starts_with("data:")
                    }) {
                        replacements.insert(url.into(), archived.clone());
                    }
                }
            } else if asset
                .get("url")
                .and_then(Value::as_str)
                .is_some_and(|s| s.starts_with("http"))
            {
                missing_files.push(format!(
                    "仅在线素材：{}",
                    asset
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("未命名素材")
                ));
            }
        }
    }
    let mut paths: Vec<String> = replacements.values().cloned().collect();
    paths.sort();
    paths.dedup();
    add_id_replacements(&mut replacements);
    rewrite_paths(content, &replacements);
    let files: Vec<_> = files
        .into_iter()
        .map(|(source, target)| (target, source))
        .collect::<BTreeMap<_, _>>()
        .into_iter()
        .map(|(target, source)| (source, target))
        .collect();
    (
        PortableManifest {
            version: 1,
            paths,
            missing_files,
        },
        files,
    )
}

pub(crate) fn restore_import(
    content: &mut Value,
    destination: &Path,
    manifest: &PortableManifest,
) -> Result<(), String> {
    let mut replacements = HashMap::new();
    for relative in &manifest.paths {
        let path = Path::new(relative);
        if !safe_archive_path(relative) {
            return Err("项目素材清单包含不安全的路径。".to_owned());
        }
        if !destination.join(path).is_file() && !relative.starts_with("assets/missing/") {
            return Err(format!("项目包缺少素材文件：{relative}"));
        }
        replacements.insert(
            relative.clone(),
            destination.join(path).to_string_lossy().into_owned(),
        );
    }
    add_id_replacements(&mut replacements);
    rewrite_paths(content, &replacements);
    Ok(())
}

pub(crate) fn write_package(
    root: &Path,
    metadata: &Value,
    content: &Value,
    output: &Path,
) -> Result<ExportResult, String> {
    let root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let mut content = content.clone();
    if project_cover_path(&content).is_none() {
        if let Some(cover_path) = metadata.get("coverPath").and_then(Value::as_str) {
            content
                .as_object_mut()
                .ok_or("Project content is not a JSON object.")?
                .entry("mediaLibrary")
                .or_insert_with(|| Value::Object(serde_json::Map::new()))
                .as_object_mut()
                .ok_or("Project media library is not a JSON object.")?
                .insert(
                    "projectCover".into(),
                    serde_json::json!({"originalPath": cover_path}),
                );
        }
    }
    let (manifest, mut files) = prepare_export(&mut content, &root);
    if let Some(tasks) = content
        .pointer("/mediaLibrary/webVideoTasks")
        .and_then(Value::as_array)
    {
        for task in tasks {
            if let Some(id) = task
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| !id.contains(['/', '\\', ':']) && *id != "..")
            {
                include_task_references(
                    &root.join("assets/web-video-tasks").join(id),
                    &root,
                    &mut files,
                )?;
            }
        }
    }
    if files.iter().any(|(path, _)| {
        fs::canonicalize(path).ok() == fs::canonicalize(output).ok() && output.exists()
    }) {
        return Err("导出位置不能覆盖项目正在使用的素材文件。".into());
    }
    let mut metadata = metadata.clone();
    metadata["path"] = Value::String(".".into());
    // Keep the project index cover portable; it is stored separately from the
    // content and otherwise retains the old machine's absolute path.
    metadata["coverPath"] = project_cover_path(&content)
        .map(Value::String)
        .unwrap_or(Value::Null);
    let temp = output.with_extension(format!("aidy.tmp-{}", std::process::id()));
    let result = (|| {
        let mut archive = zip::ZipWriter::new(fs::File::create(&temp).map_err(|e| e.to_string())?);
        for (name, value) in [
            ("project.json", metadata),
            ("project-content.json", content),
            (
                "portable-manifest.json",
                serde_json::to_value(&manifest).map_err(|e| e.to_string())?,
            ),
        ] {
            archive
                .start_file(name, SimpleFileOptions::default())
                .map_err(|e| e.to_string())?;
            archive
                .write_all(&serde_json::to_vec(&value).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
        }
        for (source, name) in &files {
            archive
                .start_file(name, SimpleFileOptions::default())
                .map_err(|e| e.to_string())?;
            let mut file = fs::File::open(source)
                .map_err(|e| format!("无法读取素材 {}：{e}", source.display()))?;
            std::io::copy(&mut file, &mut archive).map_err(|e| e.to_string())?;
        }
        let file = archive.finish().map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        crate::project_storage::atomic_replace(&temp, output)?;
        Ok(ExportResult {
            bundled_files: files.len(),
            missing_files: manifest.missing_files,
        })
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

pub(crate) fn extract_package(input: &Path, destination: &Path) -> Result<Vec<String>, String> {
    let mut archive = zip::ZipArchive::new(fs::File::open(input).map_err(|e| e.to_string())?)
        .map_err(|e| format!("项目包格式无效：{e}"))?;
    let mut names = HashSet::new();
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = normalize(entry.name());
        if !safe_archive_path(&name)
            || !names.insert(name.to_lowercase())
            || entry
                .unix_mode()
                .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err("项目包包含不安全或重复的文件路径。".into());
        }
    }
    if destination.exists() {
        return Err("导入目标目录已存在，请选择新的目录。".into());
    }
    fs::create_dir(destination).map_err(|e| e.to_string())?;
    let result = (|| {
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
            let target = destination.join(normalize(entry.name()));
            if entry.is_dir() {
                fs::create_dir_all(target).map_err(|e| e.to_string())?;
            } else {
                fs::create_dir_all(target.parent().ok_or("无效的项目路径")?)
                    .map_err(|e| e.to_string())?;
                let mut file = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)
                    .map_err(|e| e.to_string())?;
                std::io::copy(&mut entry, &mut file).map_err(|e| e.to_string())?;
            }
        }
        let manifest_path = destination.join("portable-manifest.json");
        let content_path = destination.join("project-content.json");
        let original_content: Value =
            serde_json::from_slice(&fs::read(&content_path).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
        let _: crate::ProjectContent = serde_json::from_value(original_content.clone())
            .map_err(|e| format!("项目内容格式无效：{e}"))?;
        if manifest_path.is_file() {
            let manifest = read_manifest(&manifest_path)?;
            let mut content = original_content;
            restore_import(&mut content, destination, &manifest)?;
            crate::project_storage::atomic_write(
                &content_path,
                &serde_json::to_vec(&content).map_err(|e| e.to_string())?,
            )?;
            fs::remove_file(manifest_path).map_err(|e| e.to_string())?;
            Ok(manifest.missing_files)
        } else {
            let metadata: Value = serde_json::from_slice(
                &fs::read(destination.join("project.json")).map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            let mut content = original_content;
            let missing = relocate_legacy(
                &mut content,
                metadata.get("path").and_then(Value::as_str).unwrap_or(""),
                destination,
            );
            crate::project_storage::atomic_write(
                &content_path,
                &serde_json::to_vec(&content).map_err(|e| e.to_string())?,
            )?;
            Ok(missing)
        }
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(destination);
    }
    result
}

fn relocate_legacy(content: &mut Value, old_root: &str, destination: &Path) -> Vec<String> {
    fn collect_legacy(
        value: &Value,
        key: Option<&str>,
        old_root: &str,
        destination: &Path,
        replacements: &mut HashMap<String, String>,
        missing: &mut Vec<String>,
    ) {
        match value {
            Value::String(text) if key.is_some_and(is_path_field) => {
                let Some(source) = local_source(text) else {
                    return;
                };
                let normalized = normalize(&source.to_string_lossy());
                let old_root = format!("{}/", normalize(old_root).trim_end_matches('/'));
                let relative = normalized.strip_prefix(&old_root).or_else(|| {
                    normalized
                        .starts_with("assets/")
                        .then_some(normalized.as_str())
                });
                if let Some(relative) = relative.filter(|p| safe_archive_path(p)) {
                    let target = destination.join(relative);
                    if target.is_file() {
                        replacements.insert(text.clone(), target.to_string_lossy().into_owned());
                    } else if !missing.contains(text) {
                        missing.push(text.clone());
                    }
                } else if source.is_absolute() && !missing.contains(text) {
                    missing.push(text.clone());
                }
            }
            Value::Array(items) => {
                for item in items {
                    collect_legacy(item, key, old_root, destination, replacements, missing);
                }
            }
            Value::Object(object) => {
                for (key, item) in object {
                    collect_legacy(
                        item,
                        Some(key),
                        old_root,
                        destination,
                        replacements,
                        missing,
                    );
                }
            }
            _ => {}
        }
    }
    let mut replacements = HashMap::new();
    let mut missing = Vec::new();
    collect_legacy(
        content,
        None,
        old_root,
        destination,
        &mut replacements,
        &mut missing,
    );
    add_id_replacements(&mut replacements);
    rewrite_paths(content, &replacements);
    missing
}

pub(crate) fn safe_archive_path(value: &str) -> bool {
    let normalized = value.replace('\\', "/");
    !normalized.is_empty()
        && !normalized.contains(':')
        && !normalized.starts_with('/')
        && !Path::new(&normalized).components().any(|c| {
            matches!(
                c,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
}

pub(crate) fn read_manifest(path: &Path) -> Result<PortableManifest, String> {
    let manifest: PortableManifest =
        serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
            .map_err(|e| format!("项目素材清单无效：{e}"))?;
    if manifest.version != 1 {
        return Err("不支持此版本的项目素材清单。".to_owned());
    }
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    fn temp() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "portable-project-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn external_and_internal_media_paths_round_trip_without_original_drive() {
        let root = temp();
        let outside = temp();
        fs::create_dir_all(root.join("assets/images")).unwrap();
        fs::write(root.join("assets/images/image.png"), b"project image").unwrap();
        fs::write(outside.join("voice.wav"), b"external audio").unwrap();
        let external = outside.join("voice.wav").to_string_lossy().into_owned();
        let mut content = serde_json::json!({"mediaLibrary":{"assets":[{"originalPath":root.join("assets/images/image.png"),"localPath":external}],"visualAssets":[{"audioPath":external}]},"aiChat":{"messages":[{"attachments":[{"path":external}]}]}});
        let (manifest, files) = prepare_export(&mut content, &root);
        assert_eq!(manifest.missing_files.len(), 0);
        assert_eq!(files.len(), 2);
        assert_eq!(
            content["mediaLibrary"]["assets"][0]["originalPath"],
            "assets/images/image.png"
        );
        let packaged = files
            .iter()
            .find(|(source, _)| source == &PathBuf::from(&external))
            .unwrap()
            .1
            .clone();
        assert_eq!(content["mediaLibrary"]["assets"][0]["localPath"], packaged);
        assert_eq!(
            content["mediaLibrary"]["visualAssets"][0]["audioPath"],
            packaged
        );
        let destination = temp();
        for (source, relative) in &files {
            let target = destination.join(relative);
            fs::create_dir_all(target.parent().unwrap()).unwrap();
            fs::copy(source, target).unwrap();
        }
        restore_import(&mut content, &destination, &manifest).unwrap();
        assert_eq!(
            content["mediaLibrary"]["assets"][0]["originalPath"],
            destination
                .join("assets/images/image.png")
                .to_string_lossy()
                .as_ref()
        );
        assert_eq!(
            content["mediaLibrary"]["assets"][0]["localPath"],
            destination.join(&packaged).to_string_lossy().as_ref()
        );
        assert_eq!(
            content["mediaLibrary"]["visualAssets"][0]["audioPath"],
            destination.join(&packaged).to_string_lossy().as_ref()
        );
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(outside);
        let _ = fs::remove_dir_all(destination);
    }

    #[test]
    fn missing_assets_are_reported_and_hostile_manifest_paths_are_rejected() {
        let root = temp();
        let missing = root.join("gone.mp4").to_string_lossy().into_owned();
        let mut content = serde_json::json!({"mediaLibrary":{"assets":[{"localPath":missing}]}});
        let (manifest, files) = prepare_export(&mut content, &root);
        assert_eq!(files.len(), 0);
        assert_eq!(manifest.missing_files, vec![missing]);
        let hostile = PortableManifest {
            version: 1,
            paths: vec!["../outside".into()],
            missing_files: vec![],
        };
        assert!(restore_import(&mut content, &root, &hostile).is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn generated_image_ids_and_image_asset_ids_are_relocated_together() {
        let root = temp();
        let local = root.join("assets/images/card.png");
        fs::create_dir_all(local.parent().unwrap()).unwrap();
        fs::write(&local, b"img").unwrap();
        let old = local.to_string_lossy().into_owned();
        let mut content = json!({"aiChat":{"messages":[{"generatedImages":[old.clone()]}]},"mediaLibrary":{"assets":[{"id":format!("image-{old}"),"kind":"image","originalPath":old}],"visualAssets":[{"imageAssetId":format!("image-{old}")}]}});
        let (manifest, _) = prepare_export(&mut content, &root);
        let rel = "assets/images/card.png";
        assert_eq!(content["aiChat"]["messages"][0]["generatedImages"][0], rel);
        assert_eq!(
            content["mediaLibrary"]["assets"][0]["id"],
            format!("image-{rel}")
        );
        let destination = temp();
        fs::create_dir_all(destination.join("assets/images")).unwrap();
        fs::copy(&local, destination.join(rel)).unwrap();
        restore_import(&mut content, &destination, &manifest).unwrap();
        let new = destination.join(rel).to_string_lossy().into_owned();
        assert_eq!(content["aiChat"]["messages"][0]["generatedImages"][0], new);
        assert_eq!(
            content["mediaLibrary"]["assets"][0]["id"],
            format!("image-{new}")
        );
        assert_eq!(
            content["mediaLibrary"]["visualAssets"][0]["imageAssetId"],
            format!("image-{new}")
        );
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(destination);
    }

    #[test]
    fn project_package_round_trip_extracts_copied_media_and_rewrites_locations() {
        let root = temp();
        let outside = temp();
        let media = outside.join("voice.wav");
        fs::write(&media, b"voice bytes").unwrap();
        let media_path = media.to_string_lossy().into_owned();
        let content = json!({"outline":[],"mediaLibrary":{"assets":[{"id":"voice","kind":"audio","localPath":media_path,"source":"本地导入"}]}});
        let output = root.with_extension("aidy");
        let result = write_package(
            &root,
            &json!({"id":"project-old","name":"Test","path":"ignored"}),
            &content,
            &output,
        )
        .unwrap();
        assert_eq!(result.bundled_files, 1);
        assert!(result.missing_files.is_empty());
        let destination = root.join("imported");
        let missing = extract_package(&output, &destination).unwrap();
        assert!(missing.is_empty());
        let restored: Value =
            serde_json::from_slice(&fs::read(destination.join("project-content.json")).unwrap())
                .unwrap();
        let restored_path = PathBuf::from(
            restored["mediaLibrary"]["assets"][0]["localPath"]
                .as_str()
                .unwrap(),
        );
        assert_eq!(fs::read(restored_path).unwrap(), b"voice bytes");
        let metadata: Value =
            serde_json::from_slice(&fs::read(destination.join("project.json")).unwrap()).unwrap();
        assert_eq!(metadata["path"], ".");
        let _ = fs::remove_file(output);
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(outside);
        let _ = fs::remove_dir_all(destination);
    }

    #[test]
    fn image_video_audio_and_reference_files_survive_original_sources_being_removed() {
        let root = temp();
        let outside = temp();
        fs::create_dir_all(root.join("assets/images")).unwrap();
        let image = root.join("assets/images/人物.png");
        let video = outside.join("film.mp4");
        let audio = outside.join("voice.wav");
        let reference = outside.join("notes.txt");
        for (p, bytes) in [
            (&image, b"image bytes".as_slice()),
            (&video, b"video bytes"),
            (&audio, b"audio bytes"),
            (&reference, b"reference text"),
        ] {
            fs::write(p, bytes).unwrap();
        }
        let content = json!({"outline":[],"mediaLibrary":{"assets":[{"id":"img","kind":"image","url":image,"originalPath":image},{"id":"vid","kind":"video","localPath":video},{"id":"aud","kind":"audio","localPath":audio}],"visualAssets":[{"id":"character","imageAssetId":"img","imageVersionNames":{"img":"首版"},"audioPath":audio}],"storyboards":{"chapter":{"shots":[{"referenceAssetIds":["img"],"videoAssetId":"vid"}]}},"editTimelines":[{"assetIds":["img","vid"],"audioAssetIds":["aud"]}]},"aiChat":{"messages":[{"generatedImages":[image],"generatedVideos":[{"localPath":video}],"attachments":[{"path":reference}]}]}});
        let output = root.join("transfer.aidy");
        let result = write_package(
            &root,
            &json!({"path":root,"name":"transfer"}),
            &content,
            &output,
        )
        .unwrap();
        assert_eq!(result.bundled_files, 4);
        // Replacing an existing export should also work on Windows.
        write_package(
            &root,
            &json!({"path":root,"name":"transfer"}),
            &content,
            &output,
        )
        .unwrap();
        let mut archive = zip::ZipArchive::new(fs::File::open(&output).unwrap()).unwrap();
        assert_eq!(archive.len(), 7);
        let mut packed = String::new();
        std::io::Read::read_to_string(
            &mut archive.by_name("project-content.json").unwrap(),
            &mut packed,
        )
        .unwrap();
        assert!(!packed.contains(&root.to_string_lossy().replace('\\', "\\\\")));
        drop(archive);
        fs::remove_dir_all(&outside).unwrap();
        fs::remove_file(&image).unwrap();
        let destination = root.join("other-computer");
        extract_package(&output, &destination).unwrap();
        let restored: Value =
            serde_json::from_slice(&fs::read(destination.join("project-content.json")).unwrap())
                .unwrap();
        for (index, key, bytes) in [
            (0, "originalPath", b"image bytes".as_slice()),
            (1, "localPath", b"video bytes"),
            (2, "localPath", b"audio bytes"),
        ] {
            let p = PathBuf::from(
                restored["mediaLibrary"]["assets"][index][key]
                    .as_str()
                    .unwrap(),
            );
            assert!(p.starts_with(&destination));
            assert_eq!(fs::read(p).unwrap(), bytes);
        }
        assert_eq!(
            restored["mediaLibrary"]["visualAssets"][0]["imageAssetId"],
            "img"
        );
        assert_eq!(
            restored["mediaLibrary"]["storyboards"],
            content["mediaLibrary"]["storyboards"]
        );
        assert_eq!(
            restored["mediaLibrary"]["editTimelines"],
            content["mediaLibrary"]["editTimelines"]
        );
        assert_eq!(
            fs::read(
                restored["aiChat"]["messages"][0]["attachments"][0]["path"]
                    .as_str()
                    .unwrap()
            )
            .unwrap(),
            b"reference text"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn relocating_project_paths_updates_owned_paths_ids_and_keys_only() {
        let old = r"C:\Users\test\Learning";
        let new = r"C:\Users\test\Renamed";
        let mut content = json!({
            "path": format!(r"{old}\assets\one.mp4"),
            "outline": [{"id": format!(r"learning-video:{old}\assets\one.mp4")}],
            "mediaLibrary": {
                "learningVideoScripts": {format!(r"{old}\assets\one.mp4"): "script"},
                "assets": [{"id": format!(r"learning-reference:{old}\assets\one.mp4"), "localPath": format!(r"\\?\{old}\assets\one.mp4")}],
                "clips": [{"id": format!(r"learning-clip:{old}\assets\clip.mp4")}],
                "imageId": format!("image-{old}\\assets\\image.png"),
                "videoId": format!("video-{old}\\assets\\video.mp4"),
                "external": r"E:\\external\\video.mp4",
                "text": format!("note about {old} project, not a path")
            }
        });
        relocate_project_paths(&mut content, old, new).unwrap();
        assert_eq!(content["path"], format!(r"{new}\assets\one.mp4"));
        assert_eq!(content["outline"][0]["id"], format!(r"learning-video:{new}\assets\one.mp4"));
        assert_eq!(content["mediaLibrary"]["assets"][0]["id"], format!(r"learning-reference:{new}\assets\one.mp4"));
        assert_eq!(content["mediaLibrary"]["assets"][0]["localPath"], format!(r"\\?\{new}\assets\one.mp4"));
        assert_eq!(content["mediaLibrary"]["clips"][0]["id"], format!(r"learning-clip:{new}\assets\clip.mp4"));
        assert_eq!(content["mediaLibrary"]["learningVideoScripts"][format!(r"{new}\assets\one.mp4")], "script");
        assert_eq!(content["mediaLibrary"]["imageId"], format!("image-{new}\\assets\\image.png"));
        assert_eq!(content["mediaLibrary"]["videoId"], format!("video-{new}\\assets\\video.mp4"));
        assert_eq!(content["mediaLibrary"]["external"], r"E:\\external\\video.mp4");
        assert_eq!(content["mediaLibrary"]["text"], format!("note about {old} project, not a path"));
        assert_eq!(relocate_path(&format!(r"{old}Suffix\assets\one.mp4"), old, new), None);
    }

    #[test]
    fn project_cover_path_is_portable_and_restores_to_imported_content() {
        let root = temp();
        let cover = root.join("assets/images/cover.png");
        fs::create_dir_all(cover.parent().unwrap()).unwrap();
        fs::write(&cover, b"cover bytes").unwrap();
        let cover_path = cover.to_string_lossy().into_owned();
        let content = json!({
            "outline": [],
            "mediaLibrary": {
                "projectCover": {
                    "originalPath": cover_path,
                    "thumbnailPath": cover_path
                }
            }
        });
        let output = root.with_extension("cover.aidy");
        write_package(
            &root,
            &json!({"id":"project-cover","name":"Cover","path":root,"coverPath":cover}),
            &content,
            &output,
        )
        .unwrap();

        let mut archive = zip::ZipArchive::new(fs::File::open(&output).unwrap()).unwrap();
        let metadata: Value =
            serde_json::from_reader(archive.by_name("project.json").unwrap()).unwrap();
        assert_eq!(metadata["coverPath"], "assets/images/cover.png");
        drop(archive);

        let destination = root.join("imported-cover");
        extract_package(&output, &destination).unwrap();
        let imported: Value =
            serde_json::from_slice(&fs::read(destination.join("project-content.json")).unwrap())
                .unwrap();
        let restored_cover = project_cover_path(&imported).unwrap();
        assert_eq!(
            restored_cover,
            destination
                .join("assets/images/cover.png")
                .to_string_lossy()
        );
        assert_eq!(fs::read(restored_cover).unwrap(), b"cover bytes");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn legacy_project_cover_path_is_added_to_portable_content() {
        let root = temp();
        let cover = root.join("assets/images/legacy-cover.png");
        fs::create_dir_all(cover.parent().unwrap()).unwrap();
        fs::write(&cover, b"legacy cover bytes").unwrap();
        let output = root.with_extension("legacy-cover.aidy");
        write_package(
            &root,
            &json!({
                "id": "legacy-cover",
                "name": "Legacy cover",
                "path": root,
                "coverPath": cover
            }),
            &json!({"outline": [], "mediaLibrary": {"assets": []}}),
            &output,
        )
        .unwrap();

        let destination = root.join("legacy-import");
        extract_package(&output, &destination).unwrap();
        let imported: Value =
            serde_json::from_slice(&fs::read(destination.join("project-content.json")).unwrap())
                .unwrap();
        let imported_cover = project_cover_path(&imported).unwrap();
        assert_eq!(
            imported_cover,
            destination
                .join("assets/images/legacy-cover.png")
                .to_string_lossy()
        );
        assert_eq!(fs::read(imported_cover).unwrap(), b"legacy cover bytes");

        let mut archive = zip::ZipArchive::new(fs::File::open(&output).unwrap()).unwrap();
        let metadata: Value =
            serde_json::from_reader(archive.by_name("project.json").unwrap()).unwrap();
        assert_eq!(metadata["coverPath"], "assets/images/legacy-cover.png");
        fs::remove_dir_all(root).unwrap();
    }
}
