use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

static NEXT_COPY: AtomicU64 = AtomicU64::new(0);

// Resolve both source and project roots before checking containment. A project
// may have generated videos without ever having imported a local video.
pub(crate) fn is_project_video(source: &Path, project: &Path) -> bool {
    let Ok(source) = fs::canonicalize(source) else {
        return false;
    };
    let Ok(project) = fs::canonicalize(project) else {
        return false;
    };
    source.is_file()
        && ["local-imports", "videos", "素材库"].iter().any(|name| {
            fs::canonicalize(project.join("assets").join(name))
                .map(|directory| directory.starts_with(&project) && source.starts_with(directory))
                .unwrap_or(false)
        })
}

fn same_file_contents(left: &Path, right: &Path) -> Result<bool, String> {
    if fs::metadata(left).map_err(|e| e.to_string())?.len()
        != fs::metadata(right).map_err(|e| e.to_string())?.len()
    {
        return Ok(false);
    }
    let mut left = fs::File::open(left).map_err(|e| e.to_string())?;
    let mut right = fs::File::open(right).map_err(|e| e.to_string())?;
    let (mut a, mut b) = ([0u8; 65536], [0u8; 65536]);
    loop {
        let count = left.read(&mut a).map_err(|e| e.to_string())?;
        right
            .read_exact(&mut b[..count])
            .map_err(|e| e.to_string())?;
        if a[..count] != b[..count] {
            return Ok(false);
        }
        if count == 0 {
            return Ok(true);
        }
    }
}

// Keep the cache source until project metadata has been saved; other projects may use it.
pub(crate) fn archive(source: &Path, project: &Path) -> Result<PathBuf, String> {
    let directory = project.join("assets").join("videos");
    fs::create_dir_all(&directory).map_err(|e| format!("无法创建项目视频目录：{e}"))?;
    let name = source.file_name().ok_or("视频文件名无效。")?;
    let mut destination = directory.join(name);
    let mut suffix = 0;
    while destination.exists() {
        if same_file_contents(source, &destination)? {
            return Ok(destination);
        }
        suffix += 1;
        destination = directory.join(format!(
            "{}-{suffix}.{}",
            source.file_stem().unwrap_or_default().to_string_lossy(),
            source.extension().unwrap_or_default().to_string_lossy()
        ));
    }
    let temporary = directory.join(format!(
        ".video-copy-{}-{}.tmp",
        std::process::id(),
        NEXT_COPY.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        let mut input = fs::File::open(source).map_err(|e| e.to_string())?;
        let mut output = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temporary)
            .map_err(|e| e.to_string())?;
        std::io::copy(&mut input, &mut output).map_err(|e| e.to_string())?;
        output
            .flush()
            .and_then(|_| output.sync_all())
            .map_err(|e| e.to_string())?;
        drop(output);
        fs::rename(&temporary, &destination).map_err(|e| e.to_string())?;
        Ok(destination)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result.map_err(|e: String| format!("无法归档视频到项目：{e}"))
}

pub(crate) fn migrate(value: &mut Value, cache: &Path, project: &Path) -> Result<bool, String> {
    if !cache.is_dir() {
        return Ok(false);
    }
    let cache = fs::canonicalize(cache).map_err(|e| e.to_string())?;
    let mut replacements = HashMap::new();
    fn visit(
        value: &Value,
        cache: &Path,
        project: &Path,
        replacements: &mut HashMap<String, String>,
    ) -> Result<(), String> {
        match value {
            Value::String(text) if Path::new(text).is_absolute() => {
                if replacements.contains_key(text) {
                    return Ok(());
                }
                let Ok(path) = fs::canonicalize(text) else {
                    return Ok(());
                };
                let extension = path
                    .extension()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_ascii_lowercase();
                if path.is_file()
                    && path.starts_with(cache)
                    && ["mp4", "webm", "mov", "m4v"].contains(&extension.as_str())
                {
                    replacements.insert(
                        text.clone(),
                        archive(&path, project)?.to_string_lossy().into_owned(),
                    );
                }
            }
            Value::Array(items) => {
                for item in items {
                    visit(item, cache, project, replacements)?;
                }
            }
            Value::Object(fields) => {
                for item in fields.values() {
                    visit(item, cache, project, replacements)?;
                }
            }
            _ => {}
        }
        Ok(())
    }
    visit(value, &cache, project, &mut replacements)?;
    fn replace(value: &mut Value, replacements: &HashMap<String, String>) {
        match value {
            Value::String(text) => {
                if let Some(path) = replacements.get(text) {
                    *text = path.clone();
                }
            }
            Value::Array(items) => {
                for item in items {
                    replace(item, replacements);
                }
            }
            Value::Object(fields) => {
                for item in fields.values_mut() {
                    replace(item, replacements);
                }
            }
            _ => {}
        }
    }
    replace(value, &replacements);
    Ok(!replacements.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn video_compatibility_accepts_generated_and_imported_files_only() {
        let root = std::env::temp_dir().join(format!(
            "video-compatibility-{}-{}",
            std::process::id(),
            NEXT_COPY.fetch_add(1, Ordering::Relaxed)
        ));
        let project = root.join("project");
        let generated = project.join("assets/videos/generated.mp4");
        fs::create_dir_all(generated.parent().unwrap()).unwrap();
        fs::write(&generated, b"video").unwrap();
        // local-imports need not exist for a generated video to be accepted.
        assert!(is_project_video(&generated, &project));
        let imported = project.join("assets/local-imports/imported.mp4");
        fs::create_dir_all(imported.parent().unwrap()).unwrap();
        fs::write(&imported, b"video").unwrap();
        assert!(is_project_video(&imported, &project));
        let other = project.join("assets/videos-other/video.mp4");
        fs::create_dir_all(other.parent().unwrap()).unwrap();
        fs::write(&other, b"video").unwrap();
        assert!(!is_project_video(&other, &project));
        assert!(!is_project_video(&generated, &root.join("another-project")));
        assert!(!is_project_video(generated.parent().unwrap(), &project));
        assert!(!is_project_video(
            &project.join("assets/videos/missing.mp4"),
            &project
        ));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn migrates_chat_history_assets_and_paths_without_changing_asset_ids() {
        let root = std::env::temp_dir().join(format!(
            "video-archive-{}-{}",
            std::process::id(),
            NEXT_COPY.fetch_add(1, Ordering::Relaxed)
        ));
        let cache = root.join("cache");
        let project = root.join("project");
        fs::create_dir_all(&cache).unwrap();
        fs::create_dir_all(&project).unwrap();
        let source = cache.join("test-video.mp4");
        fs::write(&source, b"video bytes").unwrap();
        let path = source.to_string_lossy().into_owned();
        let mut content = serde_json::json!({"assets":[{"id":format!("video-{path}"),"url":path,"localPath":path,"originalPath":path}],"aiChat":{"messages":[{"generatedVideos":[{"localPath":path,"sourceUrl":"http://service/video"}]}],"chatHistory":[{"messages":[{"generatedVideos":[{"localPath":path}]}]}]},"timeline":{"assetId":format!("video-{path}"),"path":path},"prompt":format!("use {path}")});
        assert!(migrate(&mut content, &cache, &project).unwrap());
        let destination = project
            .join("assets")
            .join("videos")
            .join("test-video.mp4")
            .to_string_lossy()
            .into_owned();
        assert_eq!(content["assets"][0]["localPath"], destination);
        assert_eq!(
            content["aiChat"]["chatHistory"][0]["messages"][0]["generatedVideos"][0]["localPath"],
            destination
        );
        assert_eq!(content["timeline"]["path"], destination);
        assert_eq!(content["timeline"]["assetId"], format!("video-{path}"));
        assert_eq!(content["prompt"], format!("use {path}"));
        assert!(source.exists());
        assert!(!migrate(&mut content, &cache, &project).unwrap());
        assert_eq!(
            archive(&source, &project).unwrap(),
            PathBuf::from(&destination)
        );
        fs::write(&source, b"different video").unwrap();
        assert_ne!(
            archive(&source, &project).unwrap(),
            PathBuf::from(destination)
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn leaves_missing_files_and_other_directories_unchanged() {
        let root = std::env::temp_dir().join(format!(
            "video-archive-missing-{}-{}",
            std::process::id(),
            NEXT_COPY.fetch_add(1, Ordering::Relaxed)
        ));
        let cache = root.join("cache");
        let project = root.join("project");
        fs::create_dir_all(&cache).unwrap();
        let external = root.join("external.mp4");
        fs::write(&external, b"external").unwrap();
        let mut content =
            serde_json::json!({"localPath":cache.join("missing.mp4"),"other":external});
        let original = content.clone();
        assert!(!migrate(&mut content, &cache, &project).unwrap());
        assert_eq!(content, original);
        assert!(!project.exists());
        fs::remove_dir_all(root).unwrap();
    }
}
