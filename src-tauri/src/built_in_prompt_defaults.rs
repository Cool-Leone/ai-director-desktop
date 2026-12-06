use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[cfg(all(debug_assertions, not(feature = "custom-protocol")))]
use std::sync::Mutex;
#[cfg(any(test, all(debug_assertions, not(feature = "custom-protocol"))))]
use std::{fs, path::Path};

#[cfg(all(debug_assertions, not(feature = "custom-protocol")))]
static SAVE_LOCK: Mutex<()> = Mutex::new(());
#[cfg(any(test, all(debug_assertions, not(feature = "custom-protocol"))))]
const MAX_BYTES: usize = 5 * 1024 * 1024;
#[cfg(any(test, all(debug_assertions, not(feature = "custom-protocol"))))]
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
    "storyboard-s3",
    "storyboard-h3",
    "storyboard-30s",
];

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PromptDefault {
    id: String,
    scope_id: String,
    name: String,
    description: String,
    content: String,
    default_content: String,
    enabled: bool,
    built_in: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    content_separator: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    record_separator: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_start: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_end: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PromptDefaults {
    version: u32,
    categories: BTreeMap<String, Vec<PromptDefault>>,
}

#[tauri::command]
pub fn can_save_built_in_prompt_defaults() -> bool {
    cfg!(all(debug_assertions, not(feature = "custom-protocol")))
}

#[tauri::command]
pub fn save_built_in_prompt_default(
    category: String,
    template: PromptDefault,
) -> Result<PromptDefaults, String> {
    if !can_save_built_in_prompt_defaults() {
        return Err("仅桌面开发模式支持保存内置默认。".into());
    }
    #[cfg(all(debug_assertions, not(feature = "custom-protocol")))]
    {
        let _lock = SAVE_LOCK.lock().map_err(|error| error.to_string())?;
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/builtInPromptDefaults.json");
        save_default_at(&path, &category, template)
    }
    #[cfg(not(all(debug_assertions, not(feature = "custom-protocol"))))]
    {
        let _ = (category, template);
        Err("仅桌面开发模式支持保存内置默认。".into())
    }
}

#[cfg(any(test, all(debug_assertions, not(feature = "custom-protocol"))))]
fn save_default_at(
    path: &Path,
    category: &str,
    mut template: PromptDefault,
) -> Result<PromptDefaults, String> {
    if !["故事表达", "仿古创新", "无限画布"].contains(&category)
        || template.id.trim().is_empty()
        || template.name.trim().is_empty()
        || !SCOPES.contains(&template.scope_id.as_str())
    {
        return Err("创作类型、模板名称或用途无效。".into());
    }
    let source =
        fs::read_to_string(path).map_err(|error| format!("无法读取项目内置默认文件：{error}"))?;
    if source.len() > MAX_BYTES {
        return Err("内置默认文件不能超过 5 MB。".into());
    }
    let mut defaults: PromptDefaults =
        serde_json::from_str(&source).map_err(|error| format!("内置默认文件格式错误：{error}"))?;
    if defaults.version != 1 {
        return Err("不支持此内置默认文件版本。".into());
    }
    template.built_in = true;
    template.default_content = template.content.clone();
    let templates = defaults.categories.entry(category.into()).or_default();
    if templates
        .iter()
        .any(|item| item.id == template.id && item.scope_id != template.scope_id)
    {
        return Err("同一模板不能变更用途。".into());
    }
    if template.enabled {
        for item in templates
            .iter_mut()
            .filter(|item| item.scope_id == template.scope_id)
        {
            item.enabled = false;
        }
    }
    if let Some(index) = templates.iter().position(|item| item.id == template.id) {
        templates[index] = template;
    } else {
        templates.push(template);
    }
    let content =
        serde_json::to_string_pretty(&defaults).map_err(|error| error.to_string())? + "\n";
    if content.len() > MAX_BYTES {
        return Err("内置默认文件不能超过 5 MB。".into());
    }
    // Commit only a complete, validated file. A failed write leaves the previous defaults intact.
    let temporary = path.with_extension("json.tmp");
    let write_result = (|| {
        use std::io::Write;
        let mut file = fs::File::create(&temporary)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, path)
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_file(&temporary);
        return Err(format!("无法保存项目内置默认：{error}"));
    }
    Ok(defaults)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn template(id: &str, scope: &str, content: &str) -> PromptDefault {
        serde_json::from_value(serde_json::json!({"id":id,"scopeId":scope,"name":"中文模板","description":"说明","content":content,"defaultContent":"旧内容","enabled":true,"builtIn":false,"outputEnd":"结束"})).unwrap()
    }

    #[test]
    fn packaged_build_refuses_source_writes() {
        assert_eq!(
            can_save_built_in_prompt_defaults(),
            cfg!(all(debug_assertions, not(feature = "custom-protocol")))
        );
        if !can_save_built_in_prompt_defaults() {
            assert!(save_built_in_prompt_default(
                "故事表达".into(),
                template("chat", "chat", "不能写入")
            )
            .is_err());
        }
    }

    #[test]
    fn saves_one_template_and_category_and_replaces_atomically() {
        let path = std::env::temp_dir().join(format!("aidy-built-in-{}.json", std::process::id()));
        fs::write(
            &path,
            "{\"version\":1,\"categories\":{\"故事表达\":[],\"仿古创新\":[]}}",
        )
        .unwrap();
        save_default_at(&path, "故事表达", template("chat", "chat", "小说\n对话")).unwrap();
        save_default_at(&path, "仿古创新", template("chat", "chat", "学习对话")).unwrap();
        let defaults =
            save_default_at(&path, "故事表达", template("custom", "chat", "新默认")).unwrap();
        assert_eq!(defaults.categories["仿古创新"][0].content, "学习对话");
        assert_eq!(defaults.categories["故事表达"][0].content, "小说\n对话");
        assert!(!defaults.categories["故事表达"][0].enabled);
        assert!(defaults.categories["故事表达"][1].built_in);
        assert_eq!(defaults.categories["故事表达"][1].default_content, "新默认");
        assert_eq!(
            defaults.categories["故事表达"][1].output_end.as_deref(),
            Some("结束")
        );
        let before = fs::read_to_string(&path).unwrap();
        assert!(save_default_at(&path, "错误分类", template("chat", "chat", "bad")).is_err());
        assert!(save_default_at(&path, "故事表达", template("chat", "invalid", "bad")).is_err());
        assert!(save_default_at(&path, "故事表达", template("chat", "framework", "bad")).is_err());
        assert!(save_default_at(
            &path,
            "故事表达",
            template("chat", "chat", &"x".repeat(MAX_BYTES))
        )
        .is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), before);
        assert!(!path.with_extension("json.tmp").exists());
        fs::remove_file(path).unwrap();
    }
}
