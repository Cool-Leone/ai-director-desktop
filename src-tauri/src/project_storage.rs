use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

static NEXT_FILE: AtomicU64 = AtomicU64::new(0);

pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let temp = path.with_extension(format!(
        "tmp-{}-{}",
        std::process::id(),
        NEXT_FILE.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|e| format!("无法创建保存临时文件 {}：{e}", temp.display()))?;
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|e| format!("无法写入保存临时文件 {}：{e}", temp.display()))?;
        drop(file);
        replace_file(&temp, path)
            .map_err(|e| format!("无法替换项目文件 {}：{e}", path.display()))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

#[cfg(windows)]
fn replace_file(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
    }
    let from: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 1 | 8) } == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}
#[cfg(not(windows))]
fn replace_file(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::rename(from, to)
}

pub(crate) fn atomic_replace(from: &Path, to: &Path) -> Result<(), String> {
    replace_file(from, to).map_err(|error| error.to_string())
}

// Exact value/key replacements preserve asset links, deleted IDs and version-name
// dictionaries. Prose and prompts are never searched or rewritten.
fn replace_references(value: &mut Value, replacements: &HashMap<String, String>) {
    match value {
        Value::String(text) => {
            if let Some(replacement) = replacements.get(text) {
                *text = replacement.clone();
            }
        }
        Value::Array(items) => {
            for item in items {
                replace_references(item, replacements);
            }
        }
        Value::Object(object) => {
            let old = std::mem::take(object);
            for (key, mut item) in old {
                replace_references(&mut item, replacements);
                object.insert(replacements.get(&key).cloned().unwrap_or(key), item);
            }
        }
        _ => {}
    }
}

fn collect_images(value: &Value, found: &mut HashMap<String, Option<PathBuf>>) {
    match value {
        Value::String(text) if text.starts_with("data:image/") => {
            found.entry(text.clone()).or_default();
        }
        Value::Array(items) => {
            for item in items {
                collect_images(item, found);
            }
        }
        Value::Object(object) => {
            for item in object.values() {
                collect_images(item, found);
            }
            if let Some(url) = object
                .get("originUrl")
                .and_then(Value::as_str)
                .filter(|s| s.starts_with("data:image/"))
            {
                if let Some(path) = object
                    .get("originalPath")
                    .or_else(|| object.get("localPath"))
                    .and_then(Value::as_str)
                {
                    found.insert(url.to_owned(), Some(path.into()));
                }
            }
        }
        _ => {}
    }
}

pub(crate) fn externalize_images(directory: &Path, value: &mut Value) -> Result<bool, String> {
    let mut images = HashMap::new();
    collect_images(value, &mut images);
    if images.is_empty() {
        return Ok(false);
    }
    let image_directory = directory.join("assets/images");
    fs::create_dir_all(&image_directory).map_err(|e| e.to_string())?;
    let mut replacements = HashMap::new();
    for (url, existing) in images {
        let (mime, bytes) = crate::decode_image_data_url(&url)?;
        // Validate before discarding embedded bytes, including when a cached path exists.
        image::load_from_memory(&bytes)
            .map_err(|e| format!("内嵌图片无法解码，保留原项目：{e}"))?;
        let extension = crate::generated_image_extension(&mime, &bytes)?;
        let existing =
            existing.filter(|p| p.starts_with(directory) && fs::read(p).is_ok_and(|b| b == bytes));
        let path = if let Some(path) = existing {
            path
        } else {
            let path = image_directory.join(format!(
                "migrated-{}-{}-{}.{}",
                chrono::Utc::now().timestamp_millis(),
                std::process::id(),
                NEXT_FILE.fetch_add(1, Ordering::Relaxed),
                extension
            ));
            atomic_write(&path, &bytes)?;
            path
        };
        let path = path.to_string_lossy().into_owned();
        replacements.insert(format!("image-{url}"), format!("image-{path}"));
        replacements.insert(url, path);
    }
    replace_references(value, &replacements);
    if let Some(assets) = value
        .pointer_mut("/mediaLibrary/assets")
        .and_then(Value::as_array_mut)
    {
        for asset in assets {
            if asset.get("kind").and_then(Value::as_str) != Some("image") {
                continue;
            }
            if asset.get("originalPath").is_some() || asset.get("localPath").is_some() {
                continue;
            }
            if let Some(path) = asset
                .get("url")
                .and_then(Value::as_str)
                .filter(|p| Path::new(p).is_absolute() && Path::new(p).is_file())
                .map(str::to_owned)
            {
                asset["originalPath"] = Value::String(path.clone());
                asset["localPath"] = Value::String(path);
            }
        }
    }
    Ok(true)
}

pub(crate) fn migrate_file(path: &Path) -> Result<(Value, Option<PathBuf>), String> {
    let raw = fs::read(path).map_err(|e| e.to_string())?;
    let mut value: Value = serde_json::from_slice(&raw).map_err(|e| e.to_string())?;
    {
        let _: crate::ProjectContent = serde_json::from_value(value.clone())
            .map_err(|e| format!("项目内容格式无效，保留原文件：{e}"))?;
    }
    if !externalize_images(path.parent().ok_or("项目路径无效")?, &mut value)? {
        return Ok((value, None));
    }
    let backup = path.with_file_name(format!(
        "project-content.before-image-migration-{}-{}.json",
        chrono::Utc::now().timestamp_millis(),
        NEXT_FILE.fetch_add(1, Ordering::Relaxed)
    ));
    // Backup the exact bytes before replacing the original project file.
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&backup)
        .map_err(|e| e.to_string())?;
    file.write_all(&raw)
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())?;
    atomic_write(
        path,
        &serde_json::to_vec(&value).map_err(|e| e.to_string())?,
    )?;
    Ok((value, Some(backup)))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture_dir() -> PathBuf {
        let dir = std::env::current_dir().unwrap().join(format!(
            "target/storage-test-{}-{}",
            std::process::id(),
            NEXT_FILE.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }
    #[test]
    fn failed_atomic_write_reports_the_operation_and_destination_directory() {
        let dir = fixture_dir();
        let missing_directory = dir.join("missing");
        let path = missing_directory.join("project-content.json");
        let error = atomic_write(&path, b"new content").unwrap_err();
        assert!(error.contains("无法创建保存临时文件"), "{error}");
        assert!(error.contains(&missing_directory.display().to_string()), "{error}");
        assert!(!path.exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn atomic_write_replaces_existing_content_and_cleans_up_after_failure() {
        let dir = fixture_dir();
        let path = dir.join("project-content.json");
        atomic_write(&path, b"old content").unwrap();
        atomic_write(&path, b"latest content").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"latest content");
        let blocked_path = dir.join("blocked.json");
        fs::create_dir(&blocked_path).unwrap();
        let error = atomic_write(&blocked_path, b"cannot replace directory").unwrap_err();
        assert!(error.contains("无法替换项目文件"), "{error}");
        assert!(error.contains(&blocked_path.display().to_string()), "{error}");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
        assert_eq!(fs::read(&path).unwrap(), b"latest content");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn migration_preserves_links_and_exact_backup_and_is_idempotent() {
        let dir = fixture_dir();
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2, 2)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let url = format!(
            "data:image/png;base64,{}",
            crate::encode_base64(png.get_ref())
        );
        let id = format!("image-{url}");
        let value = serde_json::json!({"outline":[],"aiChat":{"messages":[{"generatedImages":[url]}],"chatHistory":[{"messages":[{"generatedImages":[url]}]}]},"mediaLibrary":{"assets":[{"id":id,"kind":"image","url":url}],"visualAssets":[{"imageAssetId":id,"imageVersionNames":{id.clone():"首版"}}],"deletedAssetIds":[id]}});
        let path = dir.join("project-content.json");
        let raw = serde_json::to_vec_pretty(&value).unwrap();
        fs::write(&path, &raw).unwrap();
        let (migrated, backup) = migrate_file(&path).unwrap();
        assert_eq!(fs::read(backup.unwrap()).unwrap(), raw);
        let asset = &migrated["mediaLibrary"]["assets"][0];
        assert_eq!(
            asset["id"],
            migrated["mediaLibrary"]["visualAssets"][0]["imageAssetId"]
        );
        assert_eq!(asset["id"], migrated["mediaLibrary"]["deletedAssetIds"][0]);
        assert_eq!(
            migrated["mediaLibrary"]["visualAssets"][0]["imageVersionNames"]
                [asset["id"].as_str().unwrap()],
            "首版"
        );
        assert_eq!(
            fs::read(asset["originalPath"].as_str().unwrap()).unwrap(),
            *png.get_ref()
        );
        assert_eq!(
            migrated["aiChat"]["messages"][0]["generatedImages"],
            migrated["aiChat"]["chatHistory"][0]["messages"][0]["generatedImages"]
        );
        assert!(migrate_file(&path).unwrap().1.is_none());
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn bad_image_keeps_original_and_atomic_write_replaces_existing() {
        let dir = fixture_dir();
        let path = dir.join("project-content.json");
        let raw = br#"{"outline":[],"aiChat":{"messages":[{"generatedImages":["data:image/png;base64,AA=="]}]}}"#;
        fs::write(&path, raw).unwrap();
        assert!(migrate_file(&path).is_err());
        assert_eq!(fs::read(&path).unwrap(), raw);
        atomic_write(&path, b"new content").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new content");
        fs::remove_dir_all(dir).unwrap();
    }
}
