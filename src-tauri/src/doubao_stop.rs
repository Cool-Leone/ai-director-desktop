//! Cancellation is durable: a deleted task must never be submitted again.
use super::*;

pub(crate) fn check(directory: &Path) -> Result<(), String> {
    if directory.join("停止请求.json").exists() {
        Err("任务已请求停止，已停止本地发送、检查和重试。".to_owned())
    } else {
        Ok(())
    }
}

fn terminal(kind: &str, task: &Value, delivery: &Delivery) -> bool {
    if kind == "chat" {
        return matches!(
            task["status"].as_str(),
            Some("complete" | "stopped" | "cancelled" | "failed" | "prepared" | "quota")
        );
    }
    if kind == "video" && delivery.generation_status.as_deref() == Some("complete") {
        return delivery.completion_evidence_version == Some(2);
    }
    matches!(
        delivery.generation_status.as_deref(),
        Some("complete" | "failed" | "quota-exhausted")
    ) || matches!(
        delivery.status.as_str(),
        "pending" | "needs-login" | "failed" | "cancelled"
    )
}

fn confirmed(kind: &str, state: &Value, clicked: bool) -> bool {
    let matched = if kind == "video" {
        state["taskMatched"] == true
    } else {
        state["received"] == true
    };
    if !matched {
        return false;
    }
    if state["complete"] == true
        || state["generationComplete"] == true
        || state["generationFailed"] == true
    {
        return true;
    }
    if state["hasNext"] == true {
        return false;
    }
    if kind == "chat" {
        return clicked && state["busy"] == false;
    }
    state["cancelled"] == true
        && state["busy"] != true
        && state["assistantBusy"] != true
        && state["generationStarted"] != true
}

fn stop_local_work(directory: &Path, timeout: Duration) -> Result<(), String> {
    pool::request_stop(directory)?;
    let start = Instant::now();
    while pool::running(directory) {
        if start.elapsed() >= timeout {
            return Err(
                "停止请求已保存，但后台操作尚未退出；记录已保留，请稍后重试删除。".to_owned(),
            );
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

fn prepare_stop(
    app: &AppHandle,
    kind: &str,
    id: &str,
    project: Option<&str>,
) -> Result<PathBuf, String> {
    let directory = super::super::doubao_web::request_directory(app, kind, id, project)?;
    // Validate ownership before touching a saved task. A not-yet-prepared request
    // is also marked so its delayed worker cannot submit after deletion.
    let task_file = directory.join(if kind == "chat" {
        "request.json"
    } else if kind == "image" {
        "图片任务.json"
    } else {
        "任务.json"
    });
    if task_file.exists() || directory.join("发送记录.json").exists() {
        super::super::doubao_web::request_delivery(app, kind, id, project)?;
    }
    stop_local_work(&directory, Duration::from_secs(35))?;
    Ok(directory)
}

/// Deleting local history stops local workers and releases this task's account
/// claim. Keep the durable stop marker and task files; never operate the webpage.
pub(crate) fn stop_for_deletion(
    app: &AppHandle,
    kind: &str,
    id: &str,
    project: Option<&str>,
) -> Result<(), String> {
    let directory = prepare_stop(app, kind, id, project)?;
    let task_lock = task_operation(&directory)?;
    let _guard = task_lock.lock().map_err(|e| e.to_string())?;
    pool::release(app, &directory)
}

pub(crate) fn stop_request(
    app: &AppHandle,
    kind: &str,
    id: &str,
    project: Option<&str>,
) -> Result<(), String> {
    let directory = prepare_stop(app, kind, id, project)?;
    let task_file = directory.join(if kind == "chat" {
        "request.json"
    } else if kind == "image" {
        "图片任务.json"
    } else {
        "任务.json"
    });
    let task_lock = task_operation(&directory)?;
    let _guard = task_lock.lock().map_err(|e| e.to_string())?;
    if !task_file.exists() && !directory.join("发送记录.json").exists() {
        return pool::release(app, &directory);
    }
    let task: Value = if kind == "video" {
        json!({})
    } else {
        serde_json::from_slice(&fs::read(&task_file).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?
    };
    let mut delivery = super::super::doubao_web::request_delivery(app, kind, id, project)?;
    if !terminal(kind, &task, &delivery) {
        let profile_lock = profile_operation(app, &delivery)?;
        let _profile_guard = profile_lock.lock().map_err(|e| e.to_string())?;
        check_task_access(app, &directory, &delivery)?;
        let (client, port) = task_browser(app, "https://www.doubao.com/chat/", &delivery)?;
        // Stop uses a separate controller, exempt from local cancellation. It
        // connects only to the immutable original conversation or original tab.
        let mut cdp = if delivery.conversation_url.is_some() {
            connect_task_tab(&client, port, &mut delivery, None)?
        } else {
            let tabs: Vec<Value> = client
                .get(format!("http://127.0.0.1:{port}/json/list"))
                .send()
                .and_then(|r| r.json())
                .map_err(|e| e.to_string())?;
            let tab = tabs
                .iter()
                .find(|t| {
                    delivery.target_id.is_some()
                        && t["id"].as_str() == delivery.target_id.as_deref()
                })
                .ok_or("原标签页不可用，无法确认网页任务停止；记录已保留。")?;
            let mut cdp = Cdp::connect(
                tab["webSocketDebuggerUrl"]
                    .as_str()
                    .ok_or("原标签页无法连接。")?,
            )?;
            cdp.expected_account_identity = delivery.account_identity.clone();
            cdp
        };
        let payload = if kind == "chat" {
            json!({"prompt":task["sentPrompt"],"userIndex":task["userIndex"],"messageId":task["messageId"],"referenceCount":task["files"].as_array().map_or(0, Vec::len)})
        } else if kind == "image" {
            json!({"prompt":task["prompt"],"ratio":task["ratio"],"referenceCount":task["files"].as_array().map_or(0, Vec::len)})
        } else {
            json!({"prompt":delivery.sent_prompt,"confirmation":CONFIRMATION,"resendPrompt":delivery.resend_prompt,"priorResendPrompts":delivery.resend_prompts})
        };
        let page = |cdp: &mut Cdp, action: &str| match kind {
            "chat" => cdp.chat_page(action, payload.clone()),
            "image" => cdp.image_page(action, payload.clone()),
            _ => cdp.page(action, payload.clone()),
        };
        let mut state = page(&mut cdp, "verify")?;
        if !confirmed(kind, &state, false) {
            let result = page(&mut cdp, "stop")?;
            let clicked = result["stopClicked"] == true;
            let start = Instant::now();
            loop {
                state = page(&mut cdp, "verify")?;
                if confirmed(kind, &state, clicked) {
                    break;
                }
                if start.elapsed() > Duration::from_secs(12) {
                    return Err("本地执行已停止，但尚未确认豆包网页生成已停止；记录已保留，请打开原对话核对后重试删除。".to_owned());
                }
                std::thread::sleep(Duration::from_millis(300));
            }
        }
    }
    if kind == "chat" {
        chat::finish_deleted_request(app, &directory)?;
    } else if !matches!(
        delivery.generation_status.as_deref(),
        Some("complete" | "failed")
    ) {
        delivery.status = "cancelled".to_owned();
        delivery.generation_status = Some("cancelled".to_owned());
        delivery.detail = "任务已停止。".to_owned();
        delivery.failed_at = Some(Utc::now().to_rfc3339());
        write_delivery(&directory, &delivery)?;
    }
    pool::release(app, &directory)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_deletion_waits_for_worker_but_not_remote_confirmation() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-local-delete-{}",
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let guard = pool::RunningTask::new(&directory).unwrap();
        fs::create_dir_all(&directory).unwrap();
        let receipt = br#"{"status":"sent","generationStatus":"generating"}"#;
        fs::write(directory.join("remote.json"), receipt).unwrap();
        fs::write(directory.join("original.png"), b"saved image").unwrap();
        assert!(stop_local_work(&directory, Duration::ZERO).is_err());
        assert!(directory.join("停止请求.json").exists());
        drop(guard);
        stop_local_work(&directory, Duration::ZERO).unwrap();
        // Unavailable webpages and a remote generation still marked as running
        // do not prevent local deletion or permit another worker to submit.
        assert!(pool::RunningTask::new(&directory).is_err());
        assert_eq!(fs::read(directory.join("remote.json")).unwrap(), receipt);
        assert_eq!(fs::read(directory.join("original.png")).unwrap(), b"saved image");
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn stop_requires_bound_remote_evidence() {
        assert!(!confirmed(
            "image",
            &json!({"received":true,"busy":false}),
            true
        ));
        assert!(!confirmed(
            "video",
            &json!({"taskMatched":true,"cancelled":true,"generationStarted":true}),
            true
        ));
        assert!(!confirmed(
            "chat",
            &json!({"received":true,"busy":false,"hasNext":true}),
            true
        ));
        assert!(confirmed(
            "chat",
            &json!({"received":true,"busy":false}),
            true
        ));
        assert!(confirmed(
            "image",
            &json!({"received":true,"cancelled":true,"busy":false}),
            true
        ));
        assert!(!confirmed("image", &json!({"complete":true}), false));
    }
    #[test]
    fn durable_stop_prevents_late_worker_and_survives_guard_drop() {
        let dir = std::env::temp_dir().join(format!(
            "aidy-stop-{}",
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let guard = pool::RunningTask::new(&dir).unwrap();
        pool::request_stop(&dir).unwrap();
        assert!(pool::running(&dir));
        assert!(pool::RunningTask::new(&dir).is_err());
        drop(guard);
        assert!(!pool::running(&dir));
        assert!(check(&dir).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn local_exit_does_not_prove_a_remote_generation_stopped() {
        let mut delivery = Delivery { status: "sent".to_owned(), generation_status: Some("generating".to_owned()), ..Delivery::default() };
        assert!(!terminal("image", &json!({}), &delivery));
        assert!(!terminal("video", &json!({}), &delivery));
        delivery.generation_status = Some("complete".to_owned());
        assert!(!terminal("video", &json!({}), &delivery));
        delivery.completion_evidence_version = Some(2);
        assert!(terminal("video", &json!({}), &delivery));
    }
}
