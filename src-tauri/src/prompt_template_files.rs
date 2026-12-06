use std::fs;
use std::path::{Component, Path, PathBuf};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const MAX_BYTES: usize = 5 * 1024 * 1024;
const MAX_PACKAGE_BYTES: usize = 20 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageFileInput {
    path: String,
    content: String,
    cover: Option<String>,
    preview_path: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PackageFileOutput {
    path: String,
    content: String,
    cover: Option<String>,
}

fn safe_relative_path(value: &str) -> Result<PathBuf, String> {
    let path = Path::new(value);
    if value.is_empty() || value.len() > 500 || path.is_absolute() || path.components().any(|part| !matches!(part, Component::Normal(_))) {
        return Err("资产包包含不安全的文件路径。".into());
    }
    Ok(path.to_path_buf())
}

fn expected_hash(value: &str) -> Option<&str> {
    if value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()) { Some(value) } else { None }
}

fn verify_custom_package(manifest: &serde_json::Value) -> Result<(), String> {
    if manifest["format"] != "ai-director-custom-prompts-package" || manifest["version"] != 1 || !manifest["categories"].is_array() || !manifest["prompts"].is_array() {
        return Err("不支持此提示词资产包格式或版本。".into());
    }
    if manifest["categories"].as_array().unwrap().len() > 101 || manifest["prompts"].as_array().unwrap().len() > 1000 {
        return Err("资产包中的分类或提示词数量无效。".into());
    }
    Ok(())
}

#[tauri::command]
pub fn export_custom_prompt_package(parent_path: String, manifest: String, files: Vec<PackageFileInput>) -> Result<String, String> {
    if manifest.len() > MAX_BYTES { return Err("清单文件不能超过 5 MB。".into()); }
    let value: serde_json::Value = serde_json::from_str(&manifest).map_err(|_| "总清单不是有效的 JSON。".to_string())?;
    verify_custom_package(&value)?;
    let parent = PathBuf::from(parent_path);
    if !parent.is_dir() { return Err("请选择有效的导出父文件夹。".into()); }
    let destination = parent.join("自定义提示词库");
    if destination.exists() { return Err("所选父文件夹中已存在“自定义提示词库”目录，请更换位置或移走现有目录。".into()); }
    let staging = parent.join(format!(".自定义提示词库-{}", std::process::id()));
    if staging.exists() { return Err("发现同名临时导出目录，请检查后移走该目录再重试。".into()); }
    fs::create_dir(&staging).map_err(|error| format!("无法创建资产包目录：{error}"))?;
    let result = (|| {
        fs::write(staging.join("manifest.json"), manifest.as_bytes()).map_err(|error| format!("无法写入总清单：{error}"))?;
        fs::write(staging.join("README.txt"), "自定义提示词资产包\n\nmanifest.json 是资产清单。应用导入时只读取清单引用的正文和封面图片。提示词正文使用 UTF-8 编码。文件校验值为 SHA-256。\n").map_err(|error| format!("无法写入说明文件：{error}"))?;
        for category in value["categories"].as_array().unwrap() {
            if let Some(folder) = category["folder"].as_str() {
                fs::create_dir_all(staging.join(safe_relative_path(folder)?)).map_err(|error| format!("无法创建分类目录：{error}"))?;
            }
        }
        let mut total = manifest.len();
        for file in files {
            let relative = safe_relative_path(&file.path)?;
            let target = staging.join(relative);
            total += file.content.len();
            fs::create_dir_all(target.parent().unwrap()).map_err(|error| format!("无法创建分类目录：{error}"))?;
            fs::write(&target, file.content.as_bytes()).map_err(|error| format!("无法写入提示词文件：{error}"))?;
            if let Some(cover) = file.cover {
                let encoded = cover.strip_prefix("data:image/").and_then(|data| data.split_once(',').map(|(_, body)| body)).ok_or("封面图片格式无效。")?;
                let decoded = STANDARD.decode(encoded).map_err(|_| "封面图片编码无效。")?;
                total += decoded.len();
                let extension = if cover.starts_with("data:image/png;") { "png" } else if cover.starts_with("data:image/webp;") { "webp" } else if cover.starts_with("data:image/jpeg;") { "jpg" } else { return Err("封面图片格式无效。".into()); };
                let preview = match file.preview_path {
                    Some(path) => {
                        let relative = safe_relative_path(&path)?;
                        if relative.parent() != safe_relative_path(&file.path)?.parent() || !relative.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case(extension)) {
                            return Err("封面文件路径无效。".into());
                        }
                        staging.join(relative)
                    },
                    None => target.parent().unwrap().join(format!("preview.{extension}")),
                };
                fs::write(preview, decoded).map_err(|error| format!("无法写入封面：{error}"))?;
            }
        }
        if total > MAX_PACKAGE_BYTES { return Err("提示词资产包不能超过 20 MB。".into()); }
        fs::rename(&staging, &destination).map_err(|error| format!("无法完成资产包导出：{error}"))?;
        Ok(destination.to_string_lossy().into_owned())
    })();
    if result.is_err() { let _ = fs::remove_dir_all(&staging); }
    result
}

#[tauri::command]
pub fn read_custom_prompt_package(root_path: String) -> Result<serde_json::Value, String> {
    let root = PathBuf::from(root_path).canonicalize().map_err(|error| format!("无法读取资产包目录：{error}"))?;
    if !root.is_dir() { return Err("请选择提示词资产包文件夹。".into()); }
    let manifest_path = root.join("manifest.json");
    let manifest_text = fs::read_to_string(&manifest_path).map_err(|error| format!("无法读取 manifest.json：{error}"))?;
    if manifest_text.len() > MAX_BYTES { return Err("清单文件不能超过 5 MB。".into()); }
    let manifest: serde_json::Value = serde_json::from_str(&manifest_text).map_err(|_| "总清单不是有效的 JSON。".to_string())?;
    verify_custom_package(&manifest)?;
    let mut output = Vec::new();
    let mut total = manifest_text.len();
    for item in manifest["prompts"].as_array().unwrap() {
        let prompt_path = item["promptFile"].as_str().ok_or("清单缺少提示词文件路径。")?;
        let relative = safe_relative_path(prompt_path)?;
        let path = root.join(relative).canonicalize().map_err(|error| format!("无法读取提示词文件：{error}"))?;
        if !path.starts_with(&root) { return Err("资产包文件路径超出所选目录。".into()); }
        let content = fs::read_to_string(path).map_err(|error| format!("无法读取提示词文件：{error}"))?;
        let digest = format!("{:x}", Sha256::digest(content.as_bytes()));
        if item["sha256"]["promptFile"].as_str().and_then(expected_hash) != Some(digest.as_str()) { return Err("提示词文件校验失败，资产包可能已损坏或被修改。".into()); }
        total += content.len();
        let cover = if let Some(cover_path) = item["previewFile"].as_str() {
            let relative = safe_relative_path(cover_path)?;
            let path = root.join(relative).canonicalize().map_err(|error| format!("无法读取封面文件：{error}"))?;
            if !path.starts_with(&root) { return Err("资产包封面路径超出所选目录。".into()); }
            let bytes = fs::read(path).map_err(|error| format!("无法读取封面文件：{error}"))?;
            let mime = if cover_path.ends_with(".png") { "image/png" } else if cover_path.ends_with(".webp") { "image/webp" } else if cover_path.ends_with(".jpg") || cover_path.ends_with(".jpeg") { "image/jpeg" } else { return Err("封面文件扩展名无效。".into()); };
            let data = format!("data:{mime};base64,{}", STANDARD.encode(&bytes));
            let digest = format!("{:x}", Sha256::digest(data.as_bytes()));
            if item["sha256"]["previewFile"].as_str().and_then(expected_hash) != Some(digest.as_str()) { return Err("封面文件校验失败，资产包可能已损坏或被修改。".into()); }
            total += bytes.len(); Some(data)
        } else { None };
        output.push(PackageFileOutput { path: prompt_path.into(), content, cover });
    }
    if total > MAX_PACKAGE_BYTES { return Err("提示词资产包不能超过 20 MB。".into()); }
    Ok(serde_json::json!({ "manifest": manifest_text, "files": output }))
}

fn validate_pack(content: &str) -> Result<(), String> {
    if content.len() > MAX_BYTES {
        return Err("模板文件不能超过 5 MB。".into());
    }
    let pack: serde_json::Value = serde_json::from_str(content.trim_start_matches('\u{feff}'))
        .map_err(|_| "文件不是有效的 JSON。".to_string())?;
    let templates = pack["format"] == "ai-director-prompt-templates" && pack["templates"].is_array();
    let library = pack["format"] == "ai-director-custom-prompts"
        && pack["categories"].is_array()
        && pack["prompts"].is_array();
    if pack["version"] != 1 || (!templates && !library) {
        return Err("不支持此模板文件格式或版本。".into());
    }
    if library && content.len() > 3 * 1024 * 1024 {
        return Err("提示词文件不能超过 3 MB。".into());
    }
    Ok(())
}

#[tauri::command]
pub fn read_prompt_template_file(path: String) -> Result<String, String> {
    use std::io::Read;
    let file = fs::File::open(path).map_err(|error| format!("无法读取模板文件：{error}"))?;
    let mut bytes = Vec::new();
    file.take((MAX_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > MAX_BYTES {
        return Err("模板文件不能超过 5 MB。".into());
    }
    let content =
        String::from_utf8(bytes).map_err(|_| "模板文件必须使用 UTF-8 编码。".to_string())?;
    validate_pack(&content)?;
    Ok(content)
}

#[tauri::command]
pub fn write_prompt_template_file(path: String, content: String) -> Result<(), String> {
    validate_pack(&content)?;
    fs::write(path, content).map_err(|error| format!("无法保存模板文件：{error}"))
}

#[tauri::command]
pub fn write_custom_prompt_text(path: String, content: String) -> Result<(), String> {
    if !std::path::Path::new(&path).extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("txt")) {
        return Err("请选择 TXT 文件。".into());
    }
    if content.len() > 480_000 { return Err("提示词正文过大，无法导出。".into()); }
    fs::write(path, content.as_bytes()).map_err(|error| format!("无法保存 TXT 文件：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asset_package_uses_named_files_and_can_read_them() {
        let parent = std::env::temp_dir().join(format!("aidy-named-prompt-{}", std::process::id()));
        fs::create_dir(&parent).unwrap();
        let content = "正文";
        let cover = "data:image/jpeg;base64,YQ==";
        let prompt_path = "风格/我的提示词/我的提示词.txt";
        let preview_path = "风格/我的提示词/我的提示词.jpg";
        let manifest = serde_json::json!({
            "format":"ai-director-custom-prompts-package", "version":1,
            "categories":[{"id":"category-1", "name":"风格", "folder":"风格"}],
            "prompts":[{"promptFile":prompt_path, "previewFile":preview_path, "sha256":{
                "promptFile":format!("{:x}", Sha256::digest(content.as_bytes())),
                "previewFile":format!("{:x}", Sha256::digest(cover.as_bytes()))
            }}]
        }).to_string();
        let files = vec![PackageFileInput { path: prompt_path.into(), content: content.into(), cover: Some(cover.into()), preview_path: Some(preview_path.into()) }];
        let path = export_custom_prompt_package(parent.to_string_lossy().into_owned(), manifest, files).unwrap();
        assert_eq!(fs::read_to_string(Path::new(&path).join(prompt_path)).unwrap(), content);
        assert_eq!(fs::read(Path::new(&path).join(preview_path)).unwrap(), b"a");
        let loaded = read_custom_prompt_package(path).unwrap();
        assert_eq!(loaded["files"][0]["content"], content);
        assert_eq!(loaded["files"][0]["cover"], cover);
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn file_round_trip_preserves_unicode_and_rejects_invalid_overwrite() {
        let path = std::env::temp_dir().join(format!("aidy-prompt-{}.json", std::process::id()));
        let path_string = path.to_string_lossy().into_owned();
        let content = "{\"format\":\"ai-director-prompt-templates\",\"version\":1,\"templates\":[{\"name\":\"中文模板\",\"content\":\"规则\\n正文\",\"scopeId\":\"framework\"}]}".to_string();
        write_prompt_template_file(path_string.clone(), content.clone()).unwrap();
        assert_eq!(
            read_prompt_template_file(path_string.clone()).unwrap(),
            content
        );
        assert!(write_prompt_template_file(path_string, "invalid".into()).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), content);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn rejects_wrong_version_and_oversized_files() {
        assert!(validate_pack(
            "{\"format\":\"ai-director-prompt-templates\",\"version\":2,\"templates\":[]}"
        )
        .is_err());
        assert!(validate_pack(&"x".repeat(MAX_BYTES + 1)).is_err());
        assert!(validate_pack(
            "\u{feff}{\"format\":\"ai-director-prompt-templates\",\"version\":1,\"templates\":[]}"
        )
        .is_ok());
    }

    #[test]
    fn custom_library_round_trip_keeps_categories_and_cover() {
        let path = std::env::temp_dir().join(format!("aidy-custom-prompts-{}.json", std::process::id()));
        let path_string = path.to_string_lossy().into_owned();
        let content = serde_json::json!({
            "format": "ai-director-custom-prompts", "version": 1,
            "categories": ["美术风格", "空分类"],
            "prompts": [{"name":"国创风格", "content":"第一行\n第二行", "category":"美术风格", "cover":"data:image/jpeg;base64,YQ=="}]
        }).to_string();
        write_prompt_template_file(path_string.clone(), content.clone()).unwrap();
        assert_eq!(read_prompt_template_file(path_string.clone()).unwrap(), content);
        assert!(write_prompt_template_file(path_string, "{\"format\":\"ai-director-custom-prompts\",\"version\":2,\"categories\":[],\"prompts\":[]}".into()).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), content);
        fs::remove_file(path).unwrap();
        assert!(validate_pack(&serde_json::json!({"format":"ai-director-custom-prompts","version":1,"categories":[],"prompts":[],"extra":"x".repeat(3 * 1024 * 1024)}).to_string()).is_err());
    }
}
