use super::*;

static LOG_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn begin_api_request<T>(
    app: &AppHandle,
    id: &str,
    command: &str,
    register: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let _guard = LOG_LOCK.lock().map_err(|e| e.to_string())?;
    let entry = read_entry(app, id)?;
    if entry["status"] != "pending"
        || entry["command"] != command
        || app_data_directory(app)?.join("api-request-logs/.deleted").join(id).exists()
    {
        return Err("请求已结束或记录不匹配，未发送。".to_owned());
    }
    register()
}

// Older successful video logs omitted their result. Only recover an existing
// project file when both the receipt and file have a unique completion match.
fn unique_legacy_video(finished: i64, files: &[(i64, PathBuf)], completions: &[i64]) -> Option<PathBuf> {
    let candidates: Vec<_> = files.iter().filter(|(time, _)| (0..=250).contains(&(finished - time))).collect();
    if candidates.len() != 1 { return None; }
    let (time, path) = candidates[0];
    (completions.iter().filter(|end| (0..=250).contains(&(**end - time))).count() == 1).then(|| path.clone())
}

#[cfg(test)]
mod legacy_video_tests {
    use super::unique_legacy_video;
    use std::path::PathBuf;

    #[test]
    fn only_recovers_unique_file_and_completion_pairs() {
        let video = PathBuf::from("video.mp4");
        let files = vec![(1000, video.clone())];
        assert_eq!(unique_legacy_video(1020, &files, &[1020]), Some(video));
        assert_eq!(unique_legacy_video(1020, &files, &[1020, 1030]), None);
        assert_eq!(unique_legacy_video(1020, &[(1000, "a.mp4".into()), (1001, "b.mp4".into())], &[1020]), None);
        assert_eq!(unique_legacy_video(999, &files, &[999]), None);
        assert_eq!(unique_legacy_video(1251, &files, &[1251]), None);
        assert_eq!(unique_legacy_video(1020, &[], &[1020]), None);
    }
}

fn restore_legacy_video_receipts(app: &AppHandle, entries: &mut [serde_json::Value]) -> Result<(), String> {
    let projects = read_project_index(app)?;
    for project in projects {
        let relevant: Vec<usize> = entries.iter().enumerate().filter(|(_, entry)| entry["projectId"] == project.id
            && entry["command"] == "generate_test_video" && entry["status"] == "success").map(|(index, _)| index).collect();
        if !relevant.iter().any(|index| entries[*index]["response"].is_null()) { continue; }
        let completion = |entry: &serde_json::Value| entry["finishedAtIso"].as_str()
            .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok()).map(|date| date.timestamp_millis());
        let completions: Vec<i64> = relevant.iter().filter_map(|index| completion(&entries[*index])).collect();
        let directory = Path::new(&project.path).join("assets/videos");
        let Ok(files) = fs::read_dir(&directory) else { continue; };
        let files: Vec<(i64, PathBuf)> = files.filter_map(Result::ok).filter_map(|file| {
            let path = file.path();
            let name = path.file_name()?.to_str()?;
            if !path.is_file() || !matches!(path.extension()?.to_str()?, "mp4" | "webm") { return None; }
            let time = name.strip_prefix("video-")?.split('-').next()?.parse::<i64>().ok()?;
            Some((time, path))
        }).collect();
        for index in relevant {
            if !entries[index]["response"].is_null() || entries[index]["shotId"].is_null() { continue; }
            let Some(finished) = completion(&entries[index]) else { continue; };
            let Some(path) = unique_legacy_video(finished, &files, &completions) else { continue; };
            entries[index]["response"] = serde_json::json!(serde_json::to_string(&serde_json::json!([{
                "localPath": path.to_string_lossy(), "sourceUrl": "", "contentType": if path.extension().is_some_and(|ext| ext == "webm") { "video/webm" } else { "video/mp4" }
            }])).map_err(|error| error.to_string())?);
            write_entry(&app_data_directory(app)?.join("api-request-logs"), entries[index].clone())?;
        }
    }
    Ok(())
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 100
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

pub(crate) fn read_entry(app: &AppHandle, id: &str) -> Result<serde_json::Value, String> {
    if !valid_id(id) {
        return Err("请求日志编号无效。".to_owned());
    }
    serde_json::from_slice(
        &fs::read(
            app_data_directory(app)?
                .join("api-request-logs")
                .join(format!("{id}.json")),
        )
        .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())
}
fn enrich_account(app: &AppHandle, entry: &mut serde_json::Value) {
    if entry["command"] == "chat_deepseek_web" {
        if let Some(id) = entry["request"]["input"]["requestId"].as_str() {
            if let Ok(snapshot) = super::doubao_browser::deepseek::snapshot(app, id, entry["projectId"].as_str().or(entry["request"]["input"]["projectId"].as_str())) {
                entry["doubaoAccount"] = snapshot;
            }
        }
        return;
    }
}

fn redact(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::Object(fields) => {
            for (key, child) in fields {
                let normalized = key.to_ascii_lowercase().replace(['_', '-'], "");
                if [
                    "apikey",
                    "accesskey",
                    "authorization",
                    "accesstoken",
                    "secret",
                    "password",
                ]
                .iter()
                .any(|name| normalized.contains(name))
                {
                    *child = serde_json::json!("[已隐藏]");
                } else {
                    redact(child);
                }
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                redact(item);
            }
        }
        serde_json::Value::String(text) if text.to_ascii_lowercase().starts_with("data:") => {
            *text = format!("[数据附件，{} 字符]", text.len());
        }
        _ => {}
    }
}

fn write_entry(directory: &Path, mut entry: serde_json::Value) -> Result<(), String> {
    let id = entry["id"]
        .as_str()
        .filter(|id| valid_id(id))
        .ok_or("请求日志编号无效。")?
        .to_owned();
    if directory.join(".deleted").join(&id).exists() {
        return Ok(());
    }
    if entry["status"] != "stopped"
        && fs::read(directory.join(format!("{id}.json")))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
            .is_some_and(|saved| {
                saved["status"] == "stopped"
                    || !entry["error"]
                        .as_str()
                        .is_some_and(|error| error.starts_with("停止未确认："))
                        && saved["error"]
                            .as_str()
                            .is_some_and(|error| error.starts_with("停止未确认："))
            })
    {
        return Ok(());
    }
    redact(&mut entry);
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let temporary = directory.join(format!("{id}.tmp"));
    let destination = directory.join(format!("{id}.json"));
    let mut file = fs::File::create(&temporary).map_err(|error| error.to_string())?;
    file.write_all(&serde_json::to_vec(&entry).map_err(|error| error.to_string())?)
        .map_err(|error| error.to_string())?;
    file.sync_all().map_err(|error| error.to_string())?;
    drop(file);
    fs::rename(&temporary, &destination).map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn load_ai_request_logs(app: AppHandle) -> Result<Vec<serde_json::Value>, String> {
    let _guard = LOG_LOCK.lock().map_err(|error| error.to_string())?;
    let directory = app_data_directory(&app)?.join("api-request-logs");
    if !directory.exists() {
        return Ok(Vec::new());
    }
    let mut entries = Vec::new();
    for item in fs::read_dir(directory).map_err(|error| error.to_string())? {
        let path = item.map_err(|error| error.to_string())?.path();
        if path.extension().and_then(|extension| extension.to_str()) != Some("json") {
            continue;
        }
        let mut entry: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).map_err(|error| error.to_string())?)
                .map_err(|error| format!("无法读取日志 {}：{error}", path.display()))?;
        if !entry["id"].as_str().is_some_and(valid_id) {
            return Err(format!("日志编号无效：{}", path.display()));
        }
        redact(&mut entry);
        // Legacy entries can use the task's persisted identity, never today's
        // account settings. New completed entries retain their own snapshot.
        if !entry["doubaoAccount"].is_object() || entry["status"] == "pending" {
            enrich_account(&app, &mut entry);
        }
        entries.push(entry);
    }
    restore_legacy_video_receipts(&app, &mut entries)?;
    entries.sort_by(|a, b| b["createdAtIso"].as_str().cmp(&a["createdAtIso"].as_str()));
    Ok(entries)
}

#[tauri::command]
pub(crate) fn save_ai_request_log(
    app: AppHandle,
    mut entry: serde_json::Value,
) -> Result<(), String> {
    let _guard = LOG_LOCK.lock().map_err(|error| error.to_string())?;
    let id = entry["id"]
        .as_str()
        .filter(|id| valid_id(id))
        .ok_or("请求日志编号无效。")?;
    if app_data_directory(&app)?
        .join("api-request-logs/.deleted")
        .join(id)
        .exists()
    {
        return Ok(());
    }
    let existing = entry["id"]
        .as_str()
        .and_then(|id| read_entry(&app, id).ok());
    if let Some(snapshot) = existing
        .as_ref()
        .filter(|previous| previous["status"] != "pending" && previous["status"] == entry["status"])
        .and_then(|previous| previous.get("doubaoAccount"))
        .filter(|value| value.is_object())
    {
        entry["doubaoAccount"] = snapshot.clone();
    } else {
        enrich_account(&app, &mut entry);
    }
    write_entry(&app_data_directory(&app)?.join("api-request-logs"), entry)
}

#[derive(Serialize, Default)]
pub(crate) struct DeleteResult {
    deleted: Vec<String>,
    failed: Vec<DeleteFailure>,
}
#[derive(Serialize)]
struct DeleteFailure {
    id: String,
    error: String,
}

fn unresolved(entry: &serde_json::Value) -> bool {
    matches!(
        entry["status"].as_str(),
        Some("pending" | "interrupted" | "uncertain")
    )
}

fn browser_request(entry: &serde_json::Value) -> Option<(&str, Option<&str>)> {
    if entry["command"] == "chat_deepseek_web" {
        return Some((entry["request"]["input"]["requestId"].as_str()?, entry["projectId"].as_str().or(entry["request"]["input"]["projectId"].as_str())));
    }
    None
}

fn local_only_deletion(entry: &serde_json::Value) -> bool {
    entry["status"] == "interrupted"
        && !matches!(entry["command"].as_str(), Some("chat_local_language" | "chat_deepseek_web"))
}

fn stop_entry_work(app: &AppHandle, entry: &serde_json::Value, id: &str) -> Result<(), String> {
    if let Some((request, project)) = browser_request(entry) {
        let result = super::doubao_browser::deepseek::stop_request(app, request, project, false);
        if let Err(error) = result {
            let directory = super::doubao_browser::deepseek::directory(app, request)?;
            if directory.join("停止请求.json").exists()
                && !super::doubao_browser::pool::running(&directory)
            {
                let _guard = LOG_LOCK.lock().map_err(|e| e.to_string())?;
                let mut latest = read_entry(app, id)?;
                latest["status"] = serde_json::json!("uncertain");
                latest["progress"] = serde_json::Value::Null;
                latest["error"] = serde_json::json!(format!("停止未确认：{error}"));
                let now = Utc::now();
                latest["finishedAtIso"] = serde_json::json!(now.to_rfc3339());
                latest["finishedAt"] = serde_json::json!(now
                    .with_timezone(&chrono::Local)
                    .format("%H:%M:%S")
                    .to_string());
                if let Some(start) = latest["createdAtIso"]
                    .as_str()
                    .and_then(|date| chrono::DateTime::parse_from_rfc3339(date).ok())
                {
                    latest["durationSeconds"] =
                        serde_json::json!((now - start.with_timezone(&Utc)).num_seconds().max(0));
                }
                write_entry(&app_data_directory(app)?.join("api-request-logs"), latest)?;
            }
            return Err(error);
        }
    } else if entry["command"] == "chat_local_language" && unresolved(entry) {
        let request_id = entry["request"]["input"]["requestId"]
            .as_str()
            .ok_or("本地对话缺少原请求编号，无法确认停止；记录已保留。")?;
        super::local_unified::stop_for_deletion(request_id)?;
    } else if unresolved(entry)
        && entry["command"].as_str().is_some_and(super::ai_request_cancel::supported)
    {
        let control = {
            let _guard = LOG_LOCK.lock().map_err(|e| e.to_string())?;
            let mut latest = read_entry(app, id)?;
            let control = super::ai_request_cancel::cancel(id)?;
            if unresolved(&latest) {
                latest["status"] = serde_json::json!("uncertain");
                latest["error"] = serde_json::json!("停止未确认：正在停止本地请求，生成结果不会回填；服务端状态未确认。");
                write_entry(&app_data_directory(app)?.join("api-request-logs"), latest)?;
            }
            control
        };
        // Wait outside LOG_LOCK so the cancelled command can exit and its
        // delayed finish callback cannot overwrite the durable stop intent.
        if let Some(control) = control {
            control.wait()?;
        }
    } else if unresolved(entry) {
        return Err(
            "此供应商尚无可确认的停止接口；任务可能仍在执行，记录已保留。请等待完成后再删除。"
                .to_owned(),
        );
    }
    Ok(())
}

fn mark_stopped(entry: &mut serde_json::Value, now: chrono::DateTime<Utc>) {
    let local_api = entry["command"].as_str().is_some_and(super::ai_request_cancel::supported);
    entry["status"] = serde_json::json!("stopped");
    entry["finishedAtIso"] = serde_json::json!(now.to_rfc3339());
    entry["finishedAt"] = serde_json::json!(now
        .with_timezone(&chrono::Local)
        .format("%H:%M:%S")
        .to_string());
    if let Some(start) = entry["createdAtIso"]
        .as_str()
        .and_then(|date| chrono::DateTime::parse_from_rfc3339(date).ok())
    {
        entry["durationSeconds"] =
            serde_json::json!((now - start.with_timezone(&Utc)).num_seconds().max(0));
    }
    entry["error"] = serde_json::Value::Null;
    entry["progress"] = serde_json::json!(if local_api {
        "已停止本地请求，生成结果不会回填；服务端可能仍在生成。提示词及调用记录已保留。"
    } else {
        "任务已终止，提示词、调用账号及素材记录已保留。"
    });
}

#[tauri::command]
pub(crate) async fn stop_ai_request_log(
    app: AppHandle,
    id: String,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = {
            let _guard = LOG_LOCK.lock().map_err(|e| e.to_string())?;
            read_entry(&app, &id)?
        };
        if !unresolved(&entry) {
            return Ok(entry);
        }
        stop_entry_work(&app, &entry, &id)?;
        let _guard = LOG_LOCK.lock().map_err(|e| e.to_string())?;
        let mut latest = read_entry(&app, &id)?;
        mark_stopped(&mut latest, Utc::now());
        enrich_account(&app, &mut latest);
        write_entry(
            &app_data_directory(&app)?.join("api-request-logs"),
            latest.clone(),
        )?;
        Ok(latest)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn delete_ai_request_logs(
    app: AppHandle,
    ids: Vec<String>,
) -> Result<DeleteResult, String> {
    if ids.iter().any(|id| !valid_id(id)) {
        return Err("请求日志编号无效。".to_owned());
    }
    let mut outcome = DeleteResult::default();
    for id in ids {
        let task_app = app.clone();
        let task_id = id.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let directory = app_data_directory(&task_app)?.join("api-request-logs");
            let path = directory.join(format!("{task_id}.json"));
            if !path.exists() {
                return Ok(());
            }
            let entry = {
                let _guard = LOG_LOCK.lock().map_err(|e| e.to_string())?;
                read_entry(&task_app, &task_id)?
            };
            // Untracked API logs can be removed without claiming that their
            // server-side work was cancelled. Managed browser/chat workers
            // still use their existing stop and deletion flow after reloads.
            if !local_only_deletion(&entry) {
                if let Some((request, project)) = browser_request(&entry) {
                    super::doubao_browser::deepseek::stop_request(&task_app, request, project, true)?;
                } else {
                    stop_entry_work(&task_app, &entry, &task_id)?;
                }
            }
            // No browser/worker wait under LOG_LOCK. Tombstones also reject a
            // delayed finish/save from a different window after deletion.
            let _guard = LOG_LOCK.lock().map_err(|e| e.to_string())?;
            delete_entry_files(&directory, &task_id)
        })
        .await
        .map_err(|e| e.to_string())?;
        match result {
            Ok(()) => outcome.deleted.push(id),
            Err(error) => outcome.failed.push(DeleteFailure { id, error }),
        }
    }
    Ok(outcome)
}

fn delete_entry_files(directory: &Path, id: &str) -> Result<(), String> {
    let tombstones = directory.join(".deleted");
    fs::create_dir_all(&tombstones).map_err(|e| e.to_string())?;
    super::project_storage::atomic_write(&tombstones.join(id), b"true")?;
    match fs::remove_file(directory.join(format!("{id}.json"))) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => {
            let _ = fs::remove_file(tombstones.join(id));
            Err(e.to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interrupted_api_logs_can_be_deleted_without_stopping_or_resurrection() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-interrupted-log-{}", Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let mut entry = serde_json::json!({"id":"ai-request-interrupted","command":"generate_test_video","status":"interrupted","request":{"input":{"apiFormat":"gradio"}}});
        assert!(local_only_deletion(&entry));
        write_entry(&directory, entry.clone()).unwrap();
        if local_only_deletion(&entry) {
            delete_entry_files(&directory, "ai-request-interrupted").unwrap();
        }
        entry["status"] = serde_json::json!("success");
        write_entry(&directory, entry.clone()).unwrap();
        assert!(!directory.join("ai-request-interrupted.json").exists());
        for status in ["pending", "uncertain", "success", "error", "stopped"] {
            entry["status"] = serde_json::json!(status);
            assert!(!local_only_deletion(&entry));
        }
        entry["status"] = serde_json::json!("interrupted");
        for command in ["chat_local_language", "chat_deepseek_web"] {
            entry["command"] = serde_json::json!(command);
            assert!(!local_only_deletion(&entry));
        }
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn stopping_freezes_timing_preserves_context_and_rejects_late_outcomes() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-stopped-log-{}",
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let mut entry = serde_json::json!({"id":"ai-request-stop-test","createdAtIso":"2026-10-20T00:00:00Z","status":"pending","request":{"prompt":"保留原提示词"},"references":[{"name":"原图"}],"doubaoAccount":{"accountName":"原账号"}});
        let original = entry.clone();
        mark_stopped(
            &mut entry,
            chrono::DateTime::parse_from_rfc3339("2026-10-20T00:00:35Z")
                .unwrap()
                .with_timezone(&Utc),
        );
        assert_eq!(entry["durationSeconds"], 35);
        assert!(!unresolved(&entry));
        assert_eq!(entry["request"], original["request"]);
        assert_eq!(entry["references"], original["references"]);
        assert_eq!(entry["doubaoAccount"], original["doubaoAccount"]);
        write_entry(&directory, entry.clone()).unwrap();
        for status in ["pending", "success", "error", "uncertain"] {
            let mut late = original.clone();
            late["status"] = serde_json::json!(status);
            write_entry(&directory, late).unwrap();
            let saved: serde_json::Value = serde_json::from_slice(
                &fs::read(directory.join("ai-request-stop-test.json")).unwrap(),
            )
            .unwrap();
            assert_eq!(saved, entry);
        }
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn locally_stopped_uncertainty_cannot_be_overwritten_by_late_receipts() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-stop-uncertain-{}",
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let mut entry = serde_json::json!({"id":"ai-request-stop-uncertain","status":"uncertain","error":"停止未确认：请核对原网页"});
        write_entry(&directory, entry.clone()).unwrap();
        write_entry(&directory, serde_json::json!({"id":"ai-request-stop-uncertain","status":"uncertain","error":"迟到的回执"})).unwrap();
        let saved: serde_json::Value = serde_json::from_slice(
            &fs::read(directory.join("ai-request-stop-uncertain.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(saved, entry);
        mark_stopped(&mut entry, Utc::now());
        write_entry(&directory, entry.clone()).unwrap();
        let saved: serde_json::Value = serde_json::from_slice(
            &fs::read(directory.join("ai-request-stop-uncertain.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(saved, entry);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn persists_updates_and_redacts_payloads() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-log-test-{}",
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let original = serde_json::json!({"id":"ai-request-test","status":"pending","request":{"config":{"apiKey":"secret-key"},"referenceImages":["data:image/png;base64,AAAA"],"prompt":"第一行\n第二行"}});
        write_entry(&directory, original.clone()).unwrap();
        let mut completed = original;
        completed["status"] = serde_json::json!("success");
        write_entry(&directory, completed).unwrap();
        let saved: serde_json::Value =
            serde_json::from_slice(&fs::read(directory.join("ai-request-test.json")).unwrap())
                .unwrap();
        assert_eq!(saved["status"], "success");
        assert_eq!(saved["request"]["config"]["apiKey"], "[已隐藏]");
        assert!(!saved.to_string().contains("base64"));
        assert_eq!(saved["request"]["prompt"], "第一行\n第二行");
        assert!(!valid_id("../other"));
        assert!(!valid_id("C:\\other"));
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn deleted_logs_cannot_be_resurrected_by_late_saves() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-deleted-log-{}",
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let entry = serde_json::json!({"id":"ai-request-late","status":"uncertain","error":"停止未确认：原对话不可用"});
        write_entry(&directory, entry).unwrap();
        delete_entry_files(&directory, "ai-request-late").unwrap();
        assert!(directory.join(".deleted/ai-request-late").exists());
        for status in ["pending", "success", "error", "uncertain", "stopped"] {
            write_entry(
                &directory,
                serde_json::json!({"id":"ai-request-late","status":status}),
            ).unwrap();
        }
        assert!(!directory.join("ai-request-late.json").exists());
        assert!(unresolved(&serde_json::json!({"status":"uncertain"})));
        assert!(unresolved(&serde_json::json!({"status":"pending"})));
        assert!(!unresolved(&serde_json::json!({"status":"success"})));
        fs::remove_dir_all(directory).unwrap();
    }
}
