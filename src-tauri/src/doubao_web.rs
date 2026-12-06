use super::*;

pub(crate) fn validated_web_url(value: &str) -> Result<String, String> {
    let url = reqwest::Url::parse(value.trim()).map_err(|_| "请输入有效的豆包网页地址。")?;
    if url.scheme() != "https"
        || !matches!(url.host_str(), Some("www.doubao.com" | "doubao.com"))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some_and(|port| port != 443)
    {
        return Err("网页模式仅支持 https://www.doubao.com 或 https://doubao.com。".to_owned());
    }
    Ok(url.to_string())
}

fn task_directory(app: &AppHandle, project_id: &str, task_id: &str) -> Result<PathBuf, String> {
    if task_id.is_empty()
        || task_id.len() > 100
        || !task_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err("网页任务编号无效。".to_owned());
    }
    let projects = read_project_index(app)?;
    let project = projects
        .iter()
        .find(|project| project.id == project_id)
        .ok_or("未找到当前项目。")?;
    Ok(Path::new(&project.path)
        .join("assets")
        .join("web-video-tasks")
        .join(task_id))
}

pub(crate) fn request_directory(
    app: &AppHandle,
    kind: &str,
    id: &str,
    project: Option<&str>,
) -> Result<PathBuf, String> {
    match kind {
        "chat" => super::doubao_browser::chat::request_dir(app, id),
        "image" => super::doubao_browser::image::directory(app, id),
        "video" => task_directory(app, project.ok_or("视频任务缺少项目编号。")?, id),
        _ => Err("不支持的豆包任务类型。".to_owned()),
    }
}
#[tauri::command]
pub(crate) async fn stop_doubao_request(
    app: AppHandle,
    kind: String,
    request_id: String,
    project_id: Option<String>,
    local_only: Option<bool>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if local_only == Some(true) {
            return super::doubao_browser::stop::stop_for_deletion(
                &app, &kind, &request_id, project_id.as_deref(),
            );
        }
        super::doubao_browser::stop::stop_request(&app, &kind, &request_id, project_id.as_deref())
            .map_err(|error| {
                let locally_stopped =
                    request_directory(&app, &kind, &request_id, project_id.as_deref())
                        .ok()
                        .is_some_and(|directory| {
                            directory.join("停止请求.json").exists()
                                && !super::doubao_browser::pool::running(&directory)
                        });
                if locally_stopped {
                    format!("本地执行已停止；网页停止未确认：{error}")
                } else {
                    error
                }
            })
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) fn request_delivery(
    app: &AppHandle,
    kind: &str,
    request_id: &str,
    project_id: Option<&str>,
) -> Result<super::doubao_browser::Delivery, String> {
    let (delivery, owner) = match kind {
        "image" => {
            let directory = super::doubao_browser::image::directory(app, request_id)?;
            let task: serde_json::Value = serde_json::from_slice(
                &fs::read(directory.join("图片任务.json")).map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            (
                super::doubao_browser::read_delivery(&directory)?,
                task["projectId"].as_str().map(str::to_owned),
            )
        }
        "chat" => {
            let directory = super::doubao_browser::chat::request_dir(app, request_id)?;
            let task: serde_json::Value = serde_json::from_slice(
                &fs::read(directory.join("request.json")).map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            (
                serde_json::from_value(task["delivery"].clone()).map_err(|e| e.to_string())?,
                task["projectId"].as_str().map(str::to_owned),
            )
        }
        "video" => {
            let project = project_id.ok_or("视频任务缺少项目编号。")?;
            (
                super::doubao_browser::read_delivery(&task_directory(app, project, request_id)?)?,
                Some(project.to_owned()),
            )
        }
        _ => return Err("不支持的豆包任务类型。".to_owned()),
    };
    if owner.as_deref() != project_id {
        return Err("豆包任务不属于当前项目。".to_owned());
    }
    Ok(delivery)
}
pub(crate) fn request_from_log(entry: &serde_json::Value) -> Option<(&str, &str, Option<&str>)> {
    let input = &entry["request"]["input"];
    let kind = if entry["command"] == "chat_doubao_web" {
        "chat"
    } else if input["apiFormat"] == "doubao-web-image" {
        "image"
    } else {
        return None;
    };
    Some((
        kind,
        input["requestId"].as_str()?,
        entry["projectId"].as_str().or(input["projectId"].as_str()),
    ))
}
pub(crate) fn account_snapshot(delivery: &super::doubao_browser::Delivery) -> serde_json::Value {
    let legacy_wait = delivery.status == "pending"
        && delivery.account_id.is_none()
        && delivery.target_id.is_none()
        && delivery.sent_at.is_none()
        && !delivery.generation_observed
        && delivery.detail == "可用账号正在生成，等待空闲的独立浏览器…";
    let allocation_error = if legacy_wait {
        Some(super::doubao_browser::pool::ACCOUNTS_BUSY)
    } else if delivery.status == "failed" && delivery.detail.starts_with("未发送：") {
        Some(delivery.detail.as_str())
    } else {
        None
    };
    serde_json::json!({
        "status":delivery.status,"detail":"",
        "accountId":delivery.account_id,"accountName":delivery.account_name,
        "accountIdentity":delivery.account_identity,"browserProfileId":delivery.browser_profile_id,
        "targetId":delivery.target_id,"conversationUrl":delivery.conversation_url,
        "accountAttempts":delivery.account_attempts,"failureCode":delivery.failure_code,
        "allocationError":allocation_error
    })
}
fn logged_delivery(
    app: &AppHandle,
    kind: &str,
    request_id: &str,
    project_id: Option<&str>,
    log_id: Option<&str>,
) -> Result<super::doubao_browser::Delivery, String> {
    if let Some(log_id) = log_id {
        let entry = super::request_logs::read_entry(app, log_id)?;
        if request_from_log(&entry) != Some((kind, request_id, project_id)) {
            return Err("请求日志与豆包任务不匹配。".to_owned());
        }
        if entry["status"] != "pending" && entry["doubaoAccount"].is_object() {
            let mut snapshot: super::doubao_browser::Delivery =
                serde_json::from_value(entry["doubaoAccount"].clone())
                    .map_err(|e| e.to_string())?;
            if let Ok(current) = request_delivery(app, kind, request_id, project_id) {
                refresh_snapshot_location(&mut snapshot, &current);
            }
            return Ok(snapshot);
        }
    }
    request_delivery(app, kind, request_id, project_id)
}
fn refresh_snapshot_location(
    snapshot: &mut super::doubao_browser::Delivery,
    current: &super::doubao_browser::Delivery,
) {
    // A late receipt may finish after the log was marked uncertain. Update
    // location only for the same account, profile and original tab.
    if snapshot.conversation_url.is_none()
        && snapshot.account_id.is_some()
        && snapshot.account_id == current.account_id
        && snapshot.browser_profile_id == current.browser_profile_id
        && snapshot.target_id.is_some()
        && snapshot.target_id == current.target_id
    {
        snapshot.conversation_url = current.conversation_url.clone();
    }
}
fn conversation_url(delivery: &super::doubao_browser::Delivery) -> Option<String> {
    let url = validated_web_url(delivery.conversation_url.as_deref()?).ok()?;
    let parsed = reqwest::Url::parse(&url).ok()?;
    let id = parsed.path().strip_prefix("/chat/")?;
    (!id.is_empty() && !id.starts_with("local_")).then_some(url)
}
#[tauri::command]
pub fn get_doubao_request_conversation(
    app: AppHandle,
    kind: String,
    request_id: String,
    project_id: Option<String>,
    log_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let delivery = logged_delivery(
        &app,
        &kind,
        &request_id,
        project_id.as_deref(),
        log_id.as_deref(),
    )?;
    Ok(
        serde_json::json!({"ready":conversation_url(&delivery).is_some(),
        "canOpenTaskPage":delivery.target_id.is_some(),"account":account_snapshot(&delivery)}),
    )
}
#[tauri::command]
pub async fn open_doubao_request_conversation(
    app: AppHandle,
    kind: String,
    request_id: String,
    project_id: Option<String>,
    log_id: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Re-read the original record at click time: quota rotation may have
        // changed ownership since the log panel last checked readiness.
        let delivery = logged_delivery(
            &app,
            &kind,
            &request_id,
            project_id.as_deref(),
            log_id.as_deref(),
        )?;
        let Some(url) = conversation_url(&delivery) else {
            return super::doubao_browser::open_original_target(&app, &delivery);
        };
        let account = delivery.account_id.as_deref().unwrap_or("default");
        super::doubao_browser::open_login(
            &app,
            &url,
            delivery.target_id.as_deref(),
            account,
            Some(&delivery),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_doubao_web(
    app: AppHandle,
    url: String,
    project_id: Option<String>,
    task_id: Option<String>,
    account_id: Option<String>,
    attempt_index: Option<usize>,
) -> Result<(), String> {
    let url = validated_web_url(&url)?;
    tauri::async_runtime::spawn_blocking(move || {
        let delivery = if let (Some(project), Some(task)) = (project_id, task_id) {
            let current =
                super::doubao_browser::read_delivery(&task_directory(&app, &project, &task)?)?;
            if let Some(index) = attempt_index {
                // Snapshot profile IDs keep pre-migration attempts on their
                // legacy browser rather than today's account configuration.
                let attempts =
                    serde_json::to_value(&current.account_attempts).map_err(|e| e.to_string())?;
                let attempt = attempts.get(index).ok_or("账号切换记录不存在。")?;
                Some(super::doubao_browser::Delivery {
                    account_id: attempt["accountId"].as_str().map(str::to_owned),
                    browser_profile_id: attempt["browserProfileId"].as_str().map(str::to_owned),
                    conversation_url: attempt["conversationUrl"].as_str().map(str::to_owned),
                    ..Default::default()
                })
            } else {
                Some(current)
            }
        } else {
            None
        };
        let target_url = delivery
            .as_ref()
            .and_then(|value| value.conversation_url.as_deref())
            .filter(|value| validated_web_url(value).is_ok())
            .unwrap_or(&url);
        // A task without an account binding must follow the current available
        // account. Falling back to the historical `default` profile can open a
        // logged-out browser even when another dedicated account is ready.
        let account = if let Some(account) = delivery
            .as_ref()
            .and_then(|value| value.account_id.as_deref())
            .or(account_id.as_deref())
        {
            account.to_owned()
        } else {
            let _ = super::doubao_browser::refresh_open_account_states(&app);
            super::doubao_accounts::first(&super::doubao_accounts::read(&app)?)
                .map(|account| account.id.clone())
                .ok_or("没有可用的已登录豆包账号，请先打开并登录一个账号专用浏览器。")?
        };
        super::doubao_browser::open_login(
            &app,
            target_url,
            delivery
                .as_ref()
                .and_then(|value| value.target_id.as_deref()),
            &account,
            delivery.as_ref(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn send_doubao_web_task(
    app: AppHandle,
    project_id: String,
    task_id: String,
    url: String,
    reference_count: usize,
    requested_duration: Option<f64>,
) -> Result<super::doubao_browser::Delivery, String> {
    let url = validated_web_url(&url)?;
    if reference_count > MAX_REFERENCE_IMAGES + 1 {
        return Err("参考图数量过多。".to_owned());
    }
    tauri::async_runtime::spawn_blocking(move || {
        super::doubao_browser::send_task(
            &app,
            &task_directory(&app, &project_id, &task_id)?,
            &url,
            reference_count,
            requested_duration,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn resend_doubao_web_task(
    app: AppHandle,
    project_id: String,
    task_id: String,
    reference_count: usize,
    requested_duration: Option<f64>,
) -> Result<super::doubao_browser::Delivery, String> {
    if reference_count > MAX_REFERENCE_IMAGES + 1 {
        return Err("参考图数量过多。".to_owned());
    }
    tauri::async_runtime::spawn_blocking(move || {
        super::doubao_browser::resend_task(
            &app,
            &task_directory(&app, &project_id, &task_id)?,
            reference_count,
            requested_duration,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn get_doubao_task_delivery(
    app: AppHandle,
    project_id: String,
    task_id: String,
) -> Result<super::doubao_browser::Delivery, String> {
    let mut delivery =
        super::doubao_browser::read_delivery(&task_directory(&app, &project_id, &task_id)?)?;
    if delivery.status == "sending" {
        delivery.status = "uncertain".to_owned();
        delivery.detail = "上次发送中断，请检查对应网页是否收到消息。".to_owned();
    }
    Ok(delivery)
}

#[tauri::command]
pub async fn refresh_doubao_task_delivery(
    app: AppHandle,
    project_id: String,
    task_id: String,
) -> Result<Option<super::doubao_browser::Delivery>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        super::doubao_browser::refresh_task(&app, &task_directory(&app, &project_id, &task_id)?)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn check_doubao_task_delivery(
    app: AppHandle,
    project_id: String,
    task_id: String,
    url: String,
    reference_count: Option<usize>,
    requested_duration: Option<f64>,
) -> Result<super::doubao_browser::Delivery, String> {
    let url = validated_web_url(&url)?;
    if reference_count.is_some_and(|count| count > MAX_REFERENCE_IMAGES + 1) {
        return Err("参考图数量过多。".to_owned());
    }
    tauri::async_runtime::spawn_blocking(move || {
        super::doubao_browser::check_task(
            &app,
            &task_directory(&app, &project_id, &task_id)?,
            &url,
            reference_count,
            requested_duration,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn prepare_doubao_web_task(
    app: AppHandle,
    project_id: String,
    task_id: String,
    prompt: String,
    url: String,
    images: Vec<ReferenceImageExport>,
    source_video_path: Option<String>,
) -> Result<(), String> {
    validated_web_url(&url)?;
    if prompt.trim().is_empty() {
        return Err("请先填写提示词。".to_owned());
    }
    if images.len() > MAX_REFERENCE_IMAGES {
        return Err("参考图数量过多。".to_owned());
    }
    let directory = task_directory(&app, &project_id, &task_id)?;
    fs::create_dir_all(&directory).map_err(|error| format!("无法创建网页任务目录：{error}"))?;
    fs::write(directory.join("提示词.txt"), prompt)
        .map_err(|error| format!("无法保存提示词：{error}"))?;
    let result = export_reference_images(directory.to_string_lossy().into_owned(), images)?;
    if !result.failed.is_empty() {
        return Err(format!("参考图准备失败：{}", result.failed.join("；")));
    }
    if let Some(source) = source_video_path {
        let source = fs::canonicalize(source).map_err(|error| format!("无法读取原片段：{error}"))?;
        let projects = super::read_project_index(&app)?;
        let project = projects.iter().find(|item| item.id == project_id).ok_or("未找到当前项目。")?;
        let root = fs::canonicalize(&project.path).map_err(|error| error.to_string())?;
        if !source.is_file() || !source.starts_with(root.join("assets").join("learning-clips")) {
            return Err("原片段不在当前项目的片段目录中。".to_owned());
        }
        let folder = directory.join("镜号01");
        fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
        fs::copy(source, folder.join("原片段参考.mp4")).map_err(|error| format!("无法保存原片段：{error}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn open_doubao_task_folder(
    app: AppHandle,
    project_id: String,
    task_id: String,
) -> Result<(), String> {
    let directory = task_directory(&app, &project_id, &task_id)?;
    if !directory.is_dir() {
        return Err("任务资料文件夹不存在，请重新准备任务。".to_owned());
    }
    #[cfg(target_os = "windows")]
    Command::new("explorer.exe")
        .arg(directory)
        .spawn()
        .map_err(|error| error.to_string())?;
    #[cfg(not(target_os = "windows"))]
    {
        return Err("当前平台暂不支持打开文件夹。".to_owned());
    }
    Ok(())
}

#[tauri::command]
pub fn get_doubao_image_downloads(
    app: AppHandle,
    request_id: String,
    project_id: Option<String>,
) -> Result<serde_json::Value, String> {
    super::doubao_browser::image::download_receipt(&app, &request_id, project_id.as_deref())
}

#[tauri::command]
pub fn open_doubao_image_download_folder(
    app: AppHandle,
    request_id: String,
    project_id: Option<String>,
) -> Result<(), String> {
    let receipt =
        super::doubao_browser::image::download_receipt(&app, &request_id, project_id.as_deref())?;
    let directory = receipt["directory"].as_str().ok_or("原图目录缺失。")?;
    if !Path::new(directory).is_dir() {
        return Err("原图尚未下载，保存位置已记录。".to_owned());
    }
    #[cfg(target_os = "windows")]
    Command::new("explorer.exe")
        .arg(directory)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn download_doubao_video(
    app: AppHandle,
    project_id: String,
    task_id: String,
) -> Result<super::doubao_download::DownloadResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        super::doubao_download::download_task(&app, &task_directory(&app, &project_id, &task_id)?)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn import_doubao_video(
    app: AppHandle,
    project_id: String,
    path: String,
) -> Result<Vec<ImportedLocalMedia>, String> {
    let extension = Path::new(&path)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !["mp4", "mov", "webm", "m4v"].contains(&extension.as_str()) {
        return Err("请选择 MP4、MOV、WEBM 或 M4V 视频。".to_owned());
    }
    import_local_media(
        app,
        ImportLocalMediaInput {
            project_id,
            paths: vec![path],
            files: Vec::new(),
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::validated_web_url;
    #[test]
    fn only_proven_unsent_allocation_waits_are_migrated_to_terminal_errors() {
        use super::super::doubao_browser::Delivery;
        let legacy = Delivery {
            status: "pending".into(),
            detail: "可用账号正在生成，等待空闲的独立浏览器…".into(),
            ..Default::default()
        };
        assert!(super::account_snapshot(&legacy)["allocationError"]
            .as_str()
            .unwrap()
            .starts_with("未发送："));
        for status in ["sent", "sending", "uncertain"] {
            let delivery = Delivery {
                status: status.into(),
                ..legacy.clone()
            };
            assert!(super::account_snapshot(&delivery)["allocationError"].is_null());
        }
        for field in ["account", "target", "sent", "observed"] {
            let mut delivery = legacy.clone();
            match field {
                "account" => delivery.account_id = Some("a".into()),
                "target" => delivery.target_id = Some("tab".into()),
                "sent" => delivery.sent_at = Some("2026-10-20T10:00:00Z".into()),
                _ => delivery.generation_observed = true,
            }
            assert!(super::account_snapshot(&delivery)["allocationError"].is_null());
        }
    }
    #[test]
    fn log_account_snapshot_survives_rename_and_only_adopts_its_own_late_receipt() {
        use super::super::doubao_browser::Delivery;
        let original = Delivery {
            status: "uncertain".into(),
            account_id: Some("original".into()),
            account_name: Some("橙光".into()),
            browser_profile_id: Some("isolated-original".into()),
            target_id: Some("original-tab".into()),
            sent_prompt: Some("private prompt".into()),
            ..Default::default()
        };
        let value = super::account_snapshot(&original);
        assert!(value.get("sentPrompt").is_none());
        let mut snapshot: Delivery = serde_json::from_value(value).unwrap();
        let mut current = original.clone();
        current.account_name = Some("改名之后".into());
        current.conversation_url = Some("https://www.doubao.com/chat/123".into());
        super::refresh_snapshot_location(&mut snapshot, &current);
        assert_eq!(snapshot.account_name.as_deref(), Some("橙光"));
        assert_eq!(snapshot.conversation_url, current.conversation_url);
        for field in ["account", "profile", "target"] {
            let mut snapshot = original.clone();
            let mut other = current.clone();
            match field {
                "account" => other.account_id = Some("other".into()),
                "profile" => other.browser_profile_id = Some("other-profile".into()),
                _ => other.target_id = Some("other-tab".into()),
            }
            super::refresh_snapshot_location(&mut snapshot, &other);
            assert!(snapshot.conversation_url.is_none());
        }
    }
    #[test]
    fn log_routing_requires_an_actual_doubao_request() {
        let mut log = serde_json::json!({"command":"generate_test_image", "projectId":"p", "request":{"input":{"apiFormat":"doubao-web-image","requestId":"r"}}});
        assert_eq!(
            super::request_from_log(&log),
            Some(("image", "r", Some("p")))
        );
        log["request"]["input"]["apiFormat"] = serde_json::json!("openai");
        assert!(super::request_from_log(&log).is_none());
        log["command"] = serde_json::json!("chat_doubao_web");
        assert_eq!(
            super::request_from_log(&log),
            Some(("chat", "r", Some("p")))
        );
    }
    #[test]
    fn conversation_open_requires_a_durable_original_url() {
        use super::super::doubao_browser::Delivery;
        let mut delivery = Delivery::default();
        for value in [
            None,
            Some("https://www.doubao.com/chat/"),
            Some("https://www.doubao.com/chat/local_pending"),
            Some("https://evil.test/chat/123"),
        ] {
            delivery.conversation_url = value.map(str::to_owned);
            assert!(super::conversation_url(&delivery).is_none());
        }
        delivery.conversation_url = Some("https://www.doubao.com/chat/123456".into());
        assert_eq!(
            super::conversation_url(&delivery).as_deref(),
            Some("https://www.doubao.com/chat/123456")
        );
    }
    #[test]
    fn only_opens_doubao_https_pages() {
        for url in [
            "https://www.doubao.com/",
            "https://doubao.com/chat/?from=app",
        ] {
            assert!(validated_web_url(url).is_ok());
        }
        for url in [
            "http://doubao.com",
            "https://doubao.com.evil.test",
            "https://evil.test/?next=https://doubao.com",
            "https://user:password@doubao.com",
            "file:///C:/test",
            "https://doubao.com:8443",
        ] {
            assert!(validated_web_url(url).is_err(), "{url}");
        }
    }
}
