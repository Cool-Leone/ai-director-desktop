use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
};

#[derive(Clone, PartialEq, Eq)]
struct FileVersion {
    size: u64,
    modified: std::time::SystemTime,
    created: Option<std::time::SystemTime>,
}
static VALIDATED_IMAGES: std::sync::OnceLock<std::sync::Mutex<HashMap<PathBuf, FileVersion>>> =
    std::sync::OnceLock::new();
fn validations() -> &'static std::sync::Mutex<HashMap<PathBuf, FileVersion>> {
    VALIDATED_IMAGES.get_or_init(Default::default)
}
fn file_version(path: &Path) -> Result<FileVersion, String> {
    let metadata = fs::metadata(path).map_err(|e| e.to_string())?;
    Ok(FileVersion {
        size: metadata.len(),
        modified: metadata.modified().map_err(|e| e.to_string())?,
        created: metadata.created().ok(),
    })
}
fn record_validation(path: &Path) -> Result<(), String> {
    let path = fs::canonicalize(path).map_err(|e| e.to_string())?;
    let version = file_version(&path)?;
    validations()
        .lock()
        .map_err(|e| e.to_string())?
        .insert(path, version);
    Ok(())
}
fn record_version(path: &Path, version: FileVersion) -> Result<(), String> {
    validations()
        .lock()
        .map_err(|e| e.to_string())?
        .insert(path.to_path_buf(), version);
    Ok(())
}
fn is_validated(path: &Path, version: &FileVersion) -> bool {
    validations()
        .lock()
        .map(|cache| cache.get(path) == Some(version))
        .unwrap_or(false)
}

// Only the optimized file is referenced by project content; backups stay outside the library.
pub(crate) fn store(
    project: &Path,
    destination: &Path,
    bytes: &[u8],
) -> Result<(PathBuf, u64), String> {
    let reduced = crate::image_compression::reference_copy(bytes)?;
    let (path, output) = if let Some((output, extension)) = reduced {
        let backup_dir = project.join("assets/originals");
        fs::create_dir_all(&backup_dir).map_err(|e| e.to_string())?;
        let mut hash = std::collections::hash_map::DefaultHasher::new();
        bytes.hash(&mut hash);
        let backup = backup_dir.join(format!(
            "{:016x}-{}",
            hash.finish(),
            destination
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
        ));
        if !backup.exists() {
            crate::project_storage::atomic_write(&backup, bytes)
                .map_err(|e| format!("无法备份原图：{e}"))?;
        }
        let stem = destination
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy();
        (
            destination.with_file_name(format!("{stem}-optimized.{extension}")),
            output,
        )
    } else {
        (destination.to_path_buf(), bytes.to_vec())
    };
    crate::project_storage::atomic_write(&path, &output)
        .map_err(|e| format!("无法保存合规图片：{e}"))?;
    record_validation(&path)?;
    Ok((path, output.len() as u64))
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImageJob {
    source: String,
    references: Vec<String>,
}

fn plan(value: &Value, project: &Path) -> Result<Vec<ImageJob>, String> {
    let root = fs::canonicalize(project).map_err(|e| e.to_string())?;
    let mut jobs = HashMap::<PathBuf, ImageJob>::new();
    let mut checked = std::collections::HashSet::new();
    fn collect(
        value: &Value,
        key: &str,
        project: &Path,
        root: &Path,
        jobs: &mut HashMap<PathBuf, ImageJob>,
        checked: &mut std::collections::HashSet<PathBuf>,
    ) -> Result<(), String> {
        match value {
            Value::String(text)
                if matches!(
                    key,
                    "originalPath"
                        | "localPath"
                        | "referencePath"
                        | "url"
                        | "originUrl"
                        | "imageUrl"
                        | "path"
                        | "generatedImages"
                        | "imageVersions"
                ) =>
            {
                let Some(source) = crate::portable_project::local_source(text) else {
                    return Ok(());
                };
                let source = if source.is_absolute() {
                    source
                } else {
                    project.join(source)
                };
                let Ok(source) = fs::canonicalize(source) else {
                    return Ok(());
                };
                let ext = source
                    .extension()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_lowercase();
                if !source.starts_with(root)
                    || !source.is_file()
                    || !["png", "jpg", "jpeg", "webp"].contains(&ext.as_str())
                {
                    return Ok(());
                }
                if checked.insert(source.clone()) {
                    let version = file_version(&source)?;
                    if is_validated(&source, &version) {
                        return Ok(());
                    }
                    let size = fs::metadata(&source).map_err(|e| e.to_string())?.len();
                    let over_pixels = image::image_dimensions(&source)
                        .map(|(w, h)| {
                            u64::from(w) * u64::from(h) > crate::image_compression::MAX_IMAGE_PIXELS
                        })
                        .unwrap_or(true);
                    if size > crate::image_compression::MAX_REFERENCE_BYTES as u64 || over_pixels {
                        jobs.insert(
                            source.clone(),
                            ImageJob {
                                source: source.to_string_lossy().into_owned(),
                                references: Vec::new(),
                            },
                        );
                    } else {
                        if file_version(&source)? == version {
                            record_version(&source, version)?;
                        }
                    }
                }
                if let Some(job) = jobs.get_mut(&source) {
                    if !job.references.contains(text) {
                        job.references.push(text.clone());
                    }
                }
            }
            Value::Array(items) => {
                for item in items {
                    collect(item, key, project, root, jobs, checked)?;
                }
            }
            Value::Object(fields) => {
                for (key, item) in fields {
                    collect(item, key, project, root, jobs, checked)?;
                }
            }
            _ => {}
        }
        Ok(())
    }
    collect(value, "", project, &root, &mut jobs, &mut checked)?;
    let mut result: Vec<_> = jobs.into_values().collect();
    result.sort_by(|a, b| a.source.cmp(&b.source));
    Ok(result)
}

fn optimize(project: &Path, source: &Path) -> Result<(PathBuf, u64), String> {
    let root = fs::canonicalize(project).map_err(|e| e.to_string())?;
    let source = fs::canonicalize(source).map_err(|e| e.to_string())?;
    if !source.starts_with(&root) {
        return Err("图片不在当前项目目录内。".into());
    }
    let directory = project.join("assets/images");
    fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    // Stable cache key allows interrupted work to resume without encoding completed files again.
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    source.hash(&mut hash);
    let stem = format!("migrated-{:016x}", hash.finish());
    for extension in ["jpg", "png"] {
        let cached = directory.join(format!("{stem}-optimized.{extension}"));
        let fresh = fs::metadata(&cached)
            .and_then(|m| m.modified())
            .ok()
            .zip(fs::metadata(&source).and_then(|m| m.modified()).ok())
            .is_some_and(|(output, input)| output >= input);
        if !fresh {
            continue;
        }
        if let Ok(bytes) = fs::read(&cached) {
            if matches!(crate::image_compression::reference_copy(&bytes), Ok(None)) {
                record_validation(&cached)?;
                return Ok((cached, bytes.len() as u64));
            }
        }
    }
    let extension = source.extension().unwrap_or_default().to_string_lossy();
    store(
        project,
        &directory.join(format!("{stem}.{extension}")),
        &fs::read(&source).map_err(|e| e.to_string())?,
    )
}

fn reference_bytes(project: &Path, path: &Path) -> Result<(Vec<u8>, &'static str), String> {
    let path = fs::canonicalize(path).map_err(|e| format!("无法读取参考图片：{e}"))?;
    let before = file_version(&path)?;
    if before.size > 100 * 1024 * 1024 {
        return Err("参考图片不能超过 100MB。".into());
    }
    let root = fs::canonicalize(project.join("assets")).ok();
    let project_image = root
        .as_ref()
        .is_some_and(|root| path.starts_with(root) && !path.starts_with(root.join("originals")));
    let trusted = project_image && is_validated(&path, &before);
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    if file_version(&path)? != before {
        return Err("参考图片读取期间发生变化，请重试。".into());
    }
    let extension = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let mime = match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => return Err("不支持的参考图片格式。".into()),
    };
    if trusted {
        return Ok((bytes, mime));
    }
    match crate::image_compression::reference_copy(&bytes)? {
        Some((output, extension)) => Ok((
            output,
            if extension == "png" {
                "image/png"
            } else {
                "image/jpeg"
            },
        )),
        None => {
            if project_image && file_version(&path)? == before {
                record_version(&path, before)?;
            }
            Ok((bytes, mime))
        }
    }
}

#[tauri::command]
pub(crate) async fn read_reference_image(
    app: tauri::AppHandle,
    project_id: String,
    path: String,
) -> Result<crate::ImageAttachment, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let projects = crate::read_project_index(&app)?;
        let project = projects
            .iter()
            .find(|p| p.id == project_id)
            .ok_or("未找到项目。")?;
        let source =
            crate::portable_project::local_source(&path).ok_or("参考图片不是本地文件。")?;
        let (bytes, mime) = reference_bytes(Path::new(&project.path), &source)?;
        Ok(crate::ImageAttachment {
            byte_size: bytes.len() as u64,
            data_url: format!("data:{mime};base64,{}", crate::encode_base64(&bytes)),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn plan_project_images(
    app: tauri::AppHandle,
    project_id: String,
    content: Value,
) -> Result<Vec<ImageJob>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let projects = crate::read_project_index(&app)?;
        let project = projects
            .iter()
            .find(|p| p.id == project_id)
            .ok_or("未找到项目。")?;
        plan(&content, Path::new(&project.path))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OptimizedImage {
    path: String,
    byte_size: u64,
}

#[tauri::command]
pub(crate) async fn optimize_project_image(
    app: tauri::AppHandle,
    project_id: String,
    source: String,
) -> Result<OptimizedImage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let project = {
            let _guard = crate::PROJECT_STORAGE_LOCK
                .lock()
                .map_err(|e| e.to_string())?;
            let projects = crate::read_project_index(&app)?;
            let project = projects
                .into_iter()
                .find(|p| p.id == project_id)
                .ok_or("未找到项目。")?;
            let backup = Path::new(&project.path).join("project-content.before-image-limits.json");
            if !backup.exists() {
                fs::copy(crate::project_content_path(&project), backup)
                    .map_err(|e| format!("无法备份项目内容：{e}"))?;
            }
            project
        };
        // No project storage lock is held during image encoding.
        let (path, byte_size) = optimize(Path::new(&project.path), Path::new(&source))?;
        use tauri::Manager;
        app.asset_protocol_scope()
            .allow_file(&path)
            .map_err(|e| e.to_string())?;
        Ok(OptimizedImage {
            path: path.to_string_lossy().into_owned(),
            byte_size,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validated_references_keep_exact_bytes_and_file_changes_invalidate_the_record() {
        let project =
            std::env::temp_dir().join(format!("project-reference-version-{}", std::process::id()));
        let directory = project.join("assets/images");
        fs::create_dir_all(&directory).unwrap();
        let source = directory.join("image.png");
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(32, 16)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        store(&project, &source, bytes.get_ref()).unwrap();
        let source = fs::canonicalize(source).unwrap();
        let old_version = file_version(&source).unwrap();
        assert!(is_validated(&source, &old_version));
        assert_eq!(
            reference_bytes(&project, &source).unwrap().0,
            *bytes.get_ref()
        );
        // Same file size, different modification time must also invalidate validation.
        fs::File::options()
            .write(true)
            .open(&source)
            .unwrap()
            .set_modified(old_version.modified + std::time::Duration::from_secs(2))
            .unwrap();
        assert!(!is_validated(&source, &file_version(&source).unwrap()));
        reference_bytes(&project, &source).unwrap();
        assert!(is_validated(&source, &file_version(&source).unwrap()));
        // An external replacement that exceeds the pixel limit is processed as an unverified copy.
        let mut replacement = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(4200, 2100)
            .write_to(&mut replacement, image::ImageFormat::Png)
            .unwrap();
        fs::write(&source, replacement.get_ref()).unwrap();
        let (sent, _) = reference_bytes(&project, &source).unwrap();
        let decoded = image::load_from_memory(&sent).unwrap();
        assert!(
            u64::from(decoded.width()) * u64::from(decoded.height())
                <= crate::image_compression::MAX_IMAGE_PIXELS
        );
        assert!(sent.len() <= crate::image_compression::MAX_REFERENCE_BYTES);
        assert_eq!(fs::read(&source).unwrap(), *replacement.get_ref());
        assert!(!is_validated(&source, &file_version(&source).unwrap()));
        fs::remove_dir_all(project).unwrap();
    }
    #[test]
    fn scan_is_read_only_and_completed_encoding_is_reused_on_resume() {
        let project =
            std::env::temp_dir().join(format!("project-image-checkpoints-{}", std::process::id()));
        let directory = project.join("assets/images");
        fs::create_dir_all(&directory).unwrap();
        let source = directory.join("large.png");
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(4200, 2100)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        fs::write(&source, bytes.get_ref()).unwrap();
        let value = serde_json::json!({"mediaLibrary":{"assets":[{"id":"retained-id", "kind":"image", "originalPath":source, "byteSize":99}], "storyboards":{"shot":{"originalPath":source}}}});
        let jobs = plan(&value, &project).unwrap();
        assert_eq!(jobs.len(), 1);
        assert!(!project.join("assets/originals").exists());
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 1);
        let (output, size) = optimize(&project, Path::new(&jobs[0].source)).unwrap();
        let modified = fs::metadata(&output).unwrap().modified().unwrap();
        let decoded = image::open(&output).unwrap();
        assert!(
            u64::from(decoded.width()) * u64::from(decoded.height())
                <= crate::image_compression::MAX_IMAGE_PIXELS
        );
        assert!(size <= crate::image_compression::MAX_REFERENCE_BYTES as u64);
        let resumed = optimize(&project, Path::new(&jobs[0].source)).unwrap();
        assert_eq!(resumed, (output.clone(), size));
        assert_eq!(fs::metadata(&output).unwrap().modified().unwrap(), modified);
        let backup = fs::read_dir(project.join("assets/originals"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert_eq!(fs::read(backup).unwrap(), *bytes.get_ref());
        let updated = serde_json::json!({"mediaLibrary":{"assets":[{"id":"retained-id", "originalPath":output}]}});
        assert!(plan(&updated, &project).unwrap().is_empty());
        // The planner never changes the content that was used to show the library.
        assert_eq!(
            value["mediaLibrary"]["assets"][0]["originalPath"],
            source.to_string_lossy().as_ref()
        );
        fs::remove_dir_all(project).unwrap();
    }

    #[test]
    fn corrupt_image_is_a_job_and_does_not_hide_other_assets() {
        let project =
            std::env::temp_dir().join(format!("project-image-corrupt-{}", std::process::id()));
        fs::create_dir_all(&project).unwrap();
        let source = project.join("broken.png");
        fs::write(&source, b"not an image").unwrap();
        let value =
            serde_json::json!({"mediaLibrary":{"assets":[{"id":"keep", "originalPath":source}]}});
        let jobs = plan(&value, &project).unwrap();
        assert_eq!(jobs.len(), 1);
        assert!(optimize(&project, Path::new(&jobs[0].source)).is_err());
        assert_eq!(value["mediaLibrary"]["assets"][0]["id"], "keep");
        fs::remove_dir_all(project).unwrap();
    }
}
