use super::*;
use std::hash::{Hash, Hasher};

const SCRIPT: &str = include_str!("doubao_chat_page.js");
static RUNNING: Mutex<Vec<String>> = Mutex::new(Vec::new());
static STOPPED: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub(crate) struct HistoryMessage {
    role: String,
    text: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DocumentInput {
    path: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatInput {
    project_id: String,
    session_id: String,
    request_id: String,
    #[serde(default)]
    prompt: String,
    #[serde(default)]
    message_text: String,
    #[serde(default)]
    system_prompt: String,
    #[serde(default)]
    history: Vec<HistoryMessage>,
    #[serde(default)]
    reference_images: Vec<String>,
    #[serde(default)]
    documents: Vec<DocumentInput>,
    #[serde(default)]
    resume: bool,
    #[serde(default)]
    read_only: bool,
    #[serde(default = "default_url")]
    base_url: String,
}
fn default_url() -> String {
    "https://www.doubao.com/chat/".to_owned()
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    project_id: String,
    session_id: String,
    delivery: Delivery,
    history: Vec<HistoryMessage>,
    system_prompt: String,
    pending: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Task {
    project_id: String,
    session_id: String,
    request_id: String,
    prompt: String,
    message_text: String,
    system_prompt: String,
    history: Vec<HistoryMessage>,
    files: Vec<String>,
    input_key: String,
    status: String,
    sent_prompt: String,
    user_index: usize,
    message_id: Option<String>,
    reply: String,
    delivery: Delivery,
    attempted: Vec<String>,
    #[serde(default)]
    attempt_day: String,
    #[serde(default)]
    stop_requested: bool,
    #[serde(default)]
    reply_stable_since: Option<String>,
}
fn key(value: impl Hash) -> String {
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    value.hash(&mut hash);
    format!("{:016x}", hash.finish())
}
fn root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_directory(app)?.join("doubao-chat"))
}
pub(crate) fn request_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if id.is_empty()
        || id.len() > 100
        || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("豆包对话请求编号无效。".to_owned());
    }
    Ok(root(app)?.join("requests").join(id))
}
fn session_path(app: &AppHandle, project: &str, session: &str) -> Result<PathBuf, String> {
    Ok(root(app)?
        .join("sessions")
        .join(format!("{}.json", key((project, session)))))
}
fn write<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    fs::create_dir_all(path.parent().ok_or("对话保存目录无效。")?).map_err(|e| e.to_string())?;
    super::super::project_storage::atomic_write(
        path,
        &serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?,
    )
}
fn read_task(dir: &Path) -> Result<Task, String> {
    serde_json::from_slice(&fs::read(dir.join("request.json")).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}
fn save_task(dir: &Path, task: &Task) -> Result<(), String> {
    write(&dir.join("request.json"), task)
}
fn notify(app: &AppHandle, id: &str, text: &str, message: &str) {
    let _ = app.emit(
        "doubao-chat-progress",
        json!({"requestId":id,"text":text,"message":message,"phase":"preparing"}),
    );
}
fn notify_task(app: &AppHandle, task: &Task, phase: &str, message: &str) {
    let _ = app.emit(
        "doubao-chat-progress",
        json!({
            "requestId":task.request_id,"text":task.reply,"message":message,"phase":phase,
            "account":super::super::doubao_web::account_snapshot(&task.delivery)
        }),
    );
}
fn is_stopped(id: &str) -> bool {
    STOPPED
        .lock()
        .map(|ids| ids.iter().any(|s| s == id))
        .unwrap_or(true)
}

impl Cdp {
    pub(super) fn chat_page(&mut self, action: &str, mut payload: Value) -> Result<Value, String> {
        if let Some(url) = &self.expected_conversation_url {
            payload["expectedConversationUrl"] = json!(url);
        }
        if let Some(identity) = &self.expected_account_identity {
            payload["expectedAccountIdentity"] = json!(identity);
        }
        self.evaluate(format!("(() => {{ if(location.protocol!=='https:'||!['www.doubao.com','doubao.com'].includes(location.hostname))throw Error('豆包对话标签页地址不符。');return ({SCRIPT})({}, {}, ({PAGE_SCRIPT})); }})()", json!(action), payload))
    }
}
fn record_quota(app: &AppHandle, account_id: &str) -> Result<(), String> {
    super::super::doubao_accounts::update(app, |settings| {
        if let Some(account) = settings.accounts.iter_mut().find(|a| a.id == account_id) {
            account.chat_exhausted_on = Some(super::super::doubao_accounts::today());
            account.chat_quota_status = Some("exhausted".to_owned());
        }
        Ok(())
    })
}
fn available(account: &super::super::doubao_accounts::Account) -> bool {
    !account.deleted
        && account.enabled
        && account.login_verified
        && account.chat_exhausted_on.as_deref()
            != Some(super::super::doubao_accounts::today().as_str())
}
fn prepare(app: &AppHandle, input: &ChatInput) -> Result<PathBuf, String> {
    if input.read_only && !input.resume {
        return Err("恢复读取必须指定原请求，未发送新消息。".to_owned());
    }
    let dir = request_dir(app, &input.request_id)?;
    if input.project_id.is_empty()
        || input.session_id.is_empty()
        || input.project_id.len() > 200
        || input.session_id.len() > 200
    {
        return Err("豆包对话所属项目或会话编号无效。".to_owned());
    }
    let legacy_input_key = key((
        &input.prompt,
        &input.message_text,
        &input
            .history
            .iter()
            .map(|m| (&m.role, &m.text))
            .collect::<Vec<_>>(),
        &input.reference_images,
    ));
    let input_key = if input.documents.is_empty() { legacy_input_key } else {
        key((&legacy_input_key, input.documents.iter().map(|doc| &doc.path).collect::<Vec<_>>()))
    };
    if dir.join("request.json").exists() {
        let task = read_task(&dir)?;
        if task.project_id != input.project_id || task.session_id != input.session_id {
            return Err("该豆包请求不属于当前项目和对话。".to_owned());
        }
        if !input.resume && task.input_key != input_key {
            return Err("原请求内容不一致，未重新发送。".to_owned());
        }
        return Ok(dir);
    }
    if input.resume {
        return Err("未找到原豆包请求记录，未发送新消息。".to_owned());
    }
    if input.prompt.trim().is_empty()
        || input.history.len() > 1000
        || input.reference_images.len() > 9
        || input.reference_images.len() + input.documents.len() > 20
    {
        return Err("请填写文字，最多支持 20 个附件（图片最多 9 张）。".to_owned());
    }
    if input
        .history
        .iter()
        .any(|m| !["user", "assistant"].contains(&m.role.as_str()))
    {
        return Err("对话历史角色无效。".to_owned());
    }
    let mut files = vec![];
    for (index, document) in input.documents.iter().enumerate() {
        let source = Path::new(&document.path);
        let extension = source.extension().and_then(|ext| ext.to_str()).unwrap_or("").to_ascii_lowercase();
        if !source.is_absolute() || !["txt", "md", "markdown", "csv", "tsv", "json", "log", "xml", "html", "htm", "doc", "docx", "pdf", "ppt", "pptx", "xls", "xlsx"].contains(&extension.as_str()) {
            return Err("文档路径或格式无效，请重新添加附件。".to_owned());
        }
        let metadata = fs::metadata(source).map_err(|e| format!("无法读取文档：{e}"))?;
        if !metadata.is_file() || metadata.len() > 100 * 1024 * 1024 {
            return Err("文档必须是文件，且单个不超过 100MB。".to_owned());
        }
        let destination = dir.join("documents").join(index.to_string()).join(source.file_name().ok_or("文档名称无效。")?);
        fs::create_dir_all(destination.parent().unwrap()).map_err(|e| e.to_string())?;
        fs::copy(source, &destination).map_err(|e| format!("保存文档附件失败：{e}"))?;
        files.push(destination.to_string_lossy().into_owned());
    }
    for (i, data) in input.reference_images.iter().enumerate() {
        let (mime, bytes) = decode_image_data_url(data)?;
        let ext = generated_image_extension(&mime, &bytes)?;
        let path = dir.join("references").join(format!("{:02}.{ext}", i + 1));
        fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
        fs::write(&path, bytes).map_err(|e| e.to_string())?;
        files.push(path.to_string_lossy().into_owned());
    }
    let task = Task {
        project_id: input.project_id.clone(),
        session_id: input.session_id.clone(),
        request_id: input.request_id.clone(),
        prompt: input.prompt.clone(),
        message_text: input.message_text.clone(),
        system_prompt: input.system_prompt.clone(),
        history: input.history.clone(),
        files,
        input_key,
        status: "prepared".to_owned(),
        sent_prompt: String::new(),
        user_index: 0,
        message_id: None,
        reply: String::new(),
        delivery: Delivery::default(),
        attempted: vec![],
        attempt_day: String::new(),
        stop_requested: false,
        reply_stable_since: None,
    };
    save_task(&dir, &task)?;
    Ok(dir)
}
fn payload(task: &Task) -> Value {
    json!({"prompt":task.sent_prompt,"referenceCount":task.files.len(),"documentNames":document_names(&task.files),"userIndex":task.user_index,"messageId":task.message_id})
}
fn document_names(files: &[String]) -> Vec<String> {
    files.iter().filter(|file| !matches!(Path::new(file).extension().and_then(|ext| ext.to_str()), Some("png" | "jpg" | "jpeg" | "webp")))
        .filter_map(|file| Path::new(file).file_name().map(|name| name.to_string_lossy().into_owned())).collect()
}
fn load_session(app: &AppHandle, task: &Task) -> Result<Session, String> {
    let path = session_path(app, &task.project_id, &task.session_id)?;
    if !path.exists() {
        return Ok(Session {
            project_id: task.project_id.clone(),
            session_id: task.session_id.clone(),
            ..Session::default()
        });
    }
    let session: Session = serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    if session.project_id != task.project_id || session.session_id != task.session_id {
        return Err("对话绑定信息不符。".to_owned());
    }
    Ok(session)
}
fn save_session(app: &AppHandle, session: &Session) -> Result<(), String> {
    write(
        &session_path(app, &session.project_id, &session.session_id)?,
        session,
    )
}
fn cancel(app: &AppHandle, dir: &Path, task: &mut Task) -> Result<(), String> {
    task.status = "cancelled".to_owned();
    task.reply = "已停止回复，消息尚未发送。".to_owned();
    save_task(dir, task)?;
    let session_lock = pool::operation(&session_path(app, &task.project_id, &task.session_id)?)?;
    let _session_guard = session_lock.lock().map_err(|e| e.to_string())?;
    let mut session = load_session(app, task)?;
    if session.pending.as_deref() == Some(task.request_id.as_str()) {
        session.pending = None;
        save_session(app, &session)?;
    }
    Ok(())
}
fn prepare_outgoing_prompt(task: &mut Task) {
    // The website already owns the ongoing conversation context. New accounts
    // also receive only the user's message, without identity or history text.
    task.sent_prompt = task.prompt.clone();
}
fn choose(cdp: &mut Cdp, action: &str) -> Result<(), String> {
    let start = Instant::now();
    while cdp.chat_page(action, json!({}))? != true {
        if start.elapsed() > Duration::from_secs(12) {
            return Err(format!(
                "豆包对话设置未就绪（{action}），未发送。请检查网页。"
            ));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    Ok(())
}
fn new_conversation(app: &AppHandle, delivery: &mut Delivery, url: &str) -> Result<Cdp, String> {
    let (client, port) = task_browser(app, url, delivery)?;
    if delivery.account_identity.is_some() {
        with_fresh_account_page(&client, port, |cdp| ensure_task_identity(cdp, delivery))?;
    }
    let tab = new_tab(&client, port, url)?;
    delivery.target_id = tab["id"].as_str().map(str::to_owned);
    let mut cdp = Cdp::connect(
        tab["webSocketDebuggerUrl"]
            .as_str()
            .ok_or("豆包对话标签页无效。")?,
    )?;
    let start = Instant::now();
    loop {
        if cdp.evaluate("location.href".to_owned())? != "about:blank" {
            let state = cdp.page("inspect", json!({}))?;
            if state["login"] == true {
                return Err("请在此账号的独立浏览器完成登录或验证后继续。".to_owned());
            }
            if state["editor"] == true && state["accountIdentity"].is_string() {
                if delivery
                    .account_identity
                    .as_ref()
                    .is_some_and(|name| state["accountIdentity"] != *name)
                {
                    ensure_task_identity(&mut cdp, delivery)?;
                } else {
                    delivery.account_identity =
                        state["accountIdentity"].as_str().map(str::to_owned);
                    break;
                }
            }
        }
        if start.elapsed() > Duration::from_secs(30) {
            return Err("豆包对话页面或登录身份未就绪，请检查网页。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    cdp.expected_account_identity = delivery.account_identity.clone();
    cdp.page("newConversation", json!({}))?;
    let start = Instant::now();
    loop {
        let state = cdp.page("inspect", json!({}))?;
        if state["editor"] == true
            && state["userMessageCount"] == 0
            && state["text"] == ""
            && state["count"] == 0
        {
            break;
        }
        if start.elapsed() > Duration::from_secs(12) {
            return Err("豆包空白对话未就绪，未发送。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    cdp.expected_conversation_url = cdp
        .evaluate("location.href".to_owned())?
        .as_str()
        .map(str::to_owned);
    Ok(cdp)
}
fn connect(app: &AppHandle, task: &mut Task) -> Result<Cdp, String> {
    let (client, port) = task_browser(app, &default_url(), &task.delivery)?;
    if task.delivery.conversation_url.is_some() {
        return connect_task_tab(&client, port, &mut task.delivery, None);
    }
    // Between send click and durable receipt, use only the original target, never search by prompt.
    let tabs: Vec<Value> = client
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .send()
        .and_then(|r| r.json())
        .map_err(|e| e.to_string())?;
    let tab = tabs
        .iter()
        .find(|tab| tab["id"].as_str() == task.delivery.target_id.as_deref())
        .ok_or("原请求的发送结果待核对且原标签页已关闭；不会重复发送。")?;
    let mut cdp = Cdp::connect(
        tab["webSocketDebuggerUrl"]
            .as_str()
            .ok_or("原标签页无法连接。")?,
    )?;
    cdp.expected_account_identity = task.delivery.account_identity.clone();
    Ok(cdp)
}
fn submit(app: &AppHandle, dir: &Path, task: &mut Task, url: &str) -> Result<(), String> {
    let session_lock = pool::operation(&session_path(app, &task.project_id, &task.session_id)?)?;
    let _session_guard = session_lock.lock().map_err(|e| e.to_string())?;
    let mut session = load_session(app, task)?;
    if session
        .pending
        .as_ref()
        .is_some_and(|id| id != &task.request_id)
    {
        return Err(format!(
            "当前对话有尚未读取完成的请求 {}，请从请求日志继续原请求或新建对话。",
            session.pending.unwrap()
        ));
    }
    ensure_isolated_accounts(app)?;
    let settings = super::super::doubao_accounts::read(app)?;
    let today = super::super::doubao_accounts::today();
    if task.attempt_day != today {
        task.attempted.clear();
        task.attempt_day = today;
    }
    let bound_id = session.delivery.account_id.clone();
    let bound = bound_id.as_deref();
    let mut candidates: Vec<_> = settings
        .accounts
        .iter()
        .filter(|a| available(a) && !task.attempted.contains(&a.id))
        .cloned()
        .collect();
    if let Some(bound) = bound {
        candidates.sort_by_key(|a| a.id != bound);
    }
    if !settings.auto_switch {
        let first = bound.or_else(|| {
            settings
                .accounts
                .iter()
                .find(|a| !a.deleted && a.enabled && a.login_verified)
                .map(|a| a.id.as_str())
        });
        candidates.retain(|a| Some(a.id.as_str()) == first);
    }
    while !candidates.is_empty() {
        let Some(account) = pool::reserve(app, dir, "chat", &candidates)? else {
            return stop_allocation(
                app,
                dir,
                task,
                &mut session,
                "accounts-busy",
                pool::busy_message(app, dir, &candidates)?,
            );
        };
        candidates.retain(|candidate| candidate.id != account.id);
        if is_stopped(&task.request_id) {
            cancel(app, dir, task)?;
            return Ok(());
        }
        let continuing = session.delivery.conversation_url.is_some()
            && session.history == task.history
            && bound == Some(account.id.as_str())
            && task.status != "quota"
            && session.delivery.browser_profile_id.as_deref() == account.profile_id.as_deref();
        task.delivery = if continuing {
            session.delivery.clone()
        } else {
            Delivery {
                account_id: Some(account.id.clone()),
                account_name: Some(account.name.clone()),
                account_identity: account.identity.clone(),
                browser_profile_id: Some(
                    account
                        .profile_id
                        .clone()
                        .unwrap_or_else(|| account.id.clone()),
                ),
                ..Delivery::default()
            }
        };
        // This is evidence for the current message, never the previous reply.
        task.delivery.generation_observed = false;
        notify(
            app,
            &task.request_id,
            "",
            &format!("正在使用账号“{}”准备普通对话…", account.name),
        );
        let profile_lock = profile_operation(app, &task.delivery)?;
        let _profile_guard = profile_lock.lock().map_err(|e| e.to_string())?;
        let mut cdp = if continuing {
            connect(app, task)?
        } else {
            new_conversation(app, &mut task.delivery, url)?
        };
        cdp.cancellation_directory = Some(dir.to_owned());
        choose(&mut cdp, "mode")?;
        choose(&mut cdp, "model")?;
        let state = cdp.chat_page("inspect", json!({}))?;
        if state["chatQuota"]["status"] == "exhausted" {
            record_quota(app, &account.id)?;
            task.attempted.push(account.id.clone());
            save_task(dir, task)?;
            if !settings.auto_switch {
                break;
            }
            continue;
        }
        if state["chatBusy"] == true {
            return Err("原网页对话仍在生成，请先读取或停止原回复。".to_owned());
        }
        task.user_index = state["userMessageCount"].as_u64().unwrap_or(0) as usize;
        prepare_outgoing_prompt(task);
        notify_task(app, task, "preparing", "正在准备文字和附件…");
        prepare_message_with_documents(app, dir, &mut cdp, &task.sent_prompt, &task.files, &document_names(&task.files))?;
        let p = payload(task);
        if cdp.chat_page("beforeSend", p.clone())?["quotaExhausted"] == true {
            record_quota(app, &account.id)?;
            task.attempted.push(account.id.clone());
            if !settings.auto_switch {
                break;
            }
            continue;
        }
        if is_stopped(&task.request_id) {
            cancel(app, dir, task)?;
            return Ok(());
        }
        task.status = "sending".to_owned();
        task.message_id = None;
        task.reply.clear();
        task.reply_stable_since = None;
        task.delivery.status = "sending".to_owned();
        session.pending = Some(task.request_id.clone());
        save_session(app, &session)?;
        save_task(dir, task)?;
        notify_task(app, task, "confirming", "正在确认消息是否送达…");
        let result = cdp.chat_page("send", p)?;
        if result["quotaExhausted"] == true {
            record_quota(app, &account.id)?;
            task.attempted.push(account.id.clone());
            task.status = "quota".to_owned();
            save_task(dir, task)?;
            if !settings.auto_switch {
                break;
            }
            continue;
        }
        return Ok(());
    }
    stop_allocation(
        app,
        dir,
        task,
        &mut session,
        "no-available-account",
        pool::unavailable_message(&settings, "chat"),
    )
}
fn stop_allocation(
    app: &AppHandle,
    dir: &Path,
    task: &mut Task,
    session: &mut Session,
    code: &str,
    message: String,
) -> Result<(), String> {
    task.status = "failed".to_owned();
    fail_account_task(&mut task.delivery, code, message);
    save_task(dir, task)?;
    if session.pending.as_deref() == Some(task.request_id.as_str()) {
        session.pending = None;
        save_session(app, session)?;
    }
    pool::release(app, dir)?;
    notify(app, &task.request_id, "", &task.delivery.detail);
    Err(task.delivery.detail.clone())
}
fn complete(app: &AppHandle, dir: &Path, task: &mut Task, status: &str) -> Result<(), String> {
    task.status = status.to_owned();
    if status == "complete" {
        record_generation_time(&mut task.delivery, "complete");
        task.delivery.generation_status = Some("complete".to_owned());
    }
    save_task(dir, task)?;
    let session_lock = pool::operation(&session_path(app, &task.project_id, &task.session_id)?)?;
    let _session_guard = session_lock.lock().map_err(|e| e.to_string())?;
    let mut session = load_session(app, task)?;
    // A historical recovery must never rebind or clear a newer request.
    if session.pending.as_deref() == Some(task.request_id.as_str()) {
        session.pending = None;
        session.delivery = task.delivery.clone();
        session.system_prompt = task.system_prompt.clone();
        session.history = task.history.clone();
        session.history.push(HistoryMessage {
            role: "user".to_owned(),
            text: task.message_text.clone(),
        });
        session.history.push(HistoryMessage {
            role: "assistant".to_owned(),
            text: task.reply.clone(),
        });
        save_session(app, &session)?;
    }
    Ok(())
}
fn check_read_only_status(read_only: bool, status: &str) -> Result<(), String> {
    if read_only && !matches!(status, "sending" | "sent" | "complete") {
        return Err("原请求尚未发送或已停止；自动恢复只读取已有回复，未发送新消息。".to_owned());
    }
    Ok(())
}
fn step(app: &AppHandle, dir: &Path, url: &str, read_only: bool) -> Result<Option<String>, String> {
    let task_lock = task_operation(dir)?;
    let _guard = task_lock.lock().map_err(|e| e.to_string())?;
    let _running = pool::RunningTask::new(dir)?;
    let mut task = read_task(dir)?;
    check_read_only_status(read_only, &task.status)?;
    // Only an explicit retry reaches a new step after this terminal error.
    // Sending/sent/uncertain requests continue their original receipt path.
    if task.status == "failed" && retryable_account_failure(&task.delivery) {
        task.status = "prepared".to_owned();
        task.delivery.failure_code = None;
        task.delivery.generation_status = None;
        task.delivery.failed_at = None;
    }
    if ["complete", "stopped", "cancelled"].contains(&task.status.as_str()) {
        if task.status != "cancelled" {
            let status = task.status.clone();
            complete(app, dir, &mut task, &status)?;
        }
        return Ok(Some(task.reply));
    }
    if ["prepared", "quota"].contains(&task.status.as_str()) {
        submit(app, dir, &mut task, url)?;
        if task.status == "cancelled" {
            return Ok(Some(task.reply));
        }
    }
    if ["prepared", "quota"].contains(&task.status.as_str()) {
        return Ok(None);
    }
    let profile_lock = profile_operation(app, &task.delivery)?;
    let _profile_guard = profile_lock.lock().map_err(|e| e.to_string())?;
    check_task_access(app, dir, &task.delivery)?;
    let mut cdp = connect(app, &mut task)?;
    cdp.cancellation_directory = Some(dir.to_owned());
    let state = cdp.chat_page("verify", payload(&task))?;
    if state["received"] != true {
        if is_stopped(&task.request_id) {
            return Err("已停止等待，原消息是否送达仍待核对；不会自动重新发送。".to_owned());
        }
        let received = task.delivery.status == "sent" || task.message_id.is_some();
        notify_task(
            app,
            &task,
            if received { "reading" } else { "confirming" },
            if received {
                "消息已送达，正在恢复原消息并读取完整回复…"
            } else {
                "正在核对原消息回执；不会重复发送…"
            },
        );
        return Ok(None);
    }
    if let Some(href) = state["url"]
        .as_str()
        .filter(|url| durable_conversation_url(url))
    {
        task.delivery.conversation_url = Some(href.to_owned());
    }
    task.message_id = state["messageId"]
        .as_str()
        .map(str::to_owned)
        .or(task.message_id);
    task.status = "sent".to_owned();
    task.delivery.status = "sent".to_owned();
    record_receipt_time(&mut task.delivery);
    if pool::quota_rejected(&state, task.delivery.generation_observed) {
        record_quota(app, account_id(&task.delivery))?;
        task.attempted.push(account_id(&task.delivery).to_owned());
        task.status = "quota".to_owned();
        save_task(dir, &task)?;
        notify(
            app,
            &task.request_id,
            "",
            "聊天限额不足，正在查找备用账号；新对话仅发送本次内容…",
        );
        return Ok(None);
    }
    if state["busy"] == false
        && state["quota"]["status"] != "exhausted"
        && state["reply"]
            .as_str()
            .is_some_and(|text| !text.trim().is_empty())
    {
        task.delivery.generation_observed = true;
    }
    let reply = state["reply"].as_str().unwrap_or_default().to_owned();
    let stable = update_reply_stability(&mut task, &reply, state["complete"] == true, Utc::now());
    task.delivery.generation_status = Some(
        if state["busy"] == true {
            "generating"
        } else {
            "reading"
        }
        .to_owned(),
    );
    if is_stopped(&task.request_id) {
        if state["hasNext"] == true {
            return Err("原网页已有后续消息，未停止其他回复。请核对网页。".to_owned());
        }
        cdp.chat_page("stop", payload(&task))?;
        task.stop_requested = true;
    }
    save_task(dir, &task)?;
    if state["busy"] == true {
        notify_task(app, &task, "generating", "消息已发送，豆包正在生成回复…");
    } else {
        notify_task(app, &task, "reading", "消息已发送，正在读取并校验完整回复…");
    }
    if (stable || (task.stop_requested && state["busy"] == false))
        && task.delivery.conversation_url.is_some()
    {
        if task.stop_requested {
            task.reply = if task.reply.is_empty() {
                "已停止回复。".to_owned()
            } else {
                format!("{}\n\n[已停止回复]", task.reply)
            };
        }
        let status = if task.stop_requested {
            "stopped"
        } else {
            "complete"
        };
        complete(app, dir, &mut task, status)?;
        return Ok(Some(task.reply));
    }
    Ok(None)
}
fn update_reply_stability(
    task: &mut Task,
    reply: &str,
    complete: bool,
    now: chrono::DateTime<Utc>,
) -> bool {
    if !complete || task.reply != reply || task.reply_stable_since.is_none() {
        task.reply_stable_since = complete.then(|| now.to_rfc3339());
        task.reply = reply.to_owned();
        return false;
    }
    task.reply_stable_since
        .as_deref()
        .and_then(|date| chrono::DateTime::parse_from_rfc3339(date).ok())
        .is_some_and(|date| now.signed_duration_since(date).num_milliseconds() >= 1600)
}
pub(super) fn finish_deleted_request(app: &AppHandle, dir: &Path) -> Result<(), String> {
    let mut task = read_task(dir)?;
    let status = if task.status == "complete" {
        "complete"
    } else {
        "cancelled"
    };
    complete(app, dir, &mut task, status)
}
struct RunningRequest(String);
impl Drop for RunningRequest {
    fn drop(&mut self) {
        if let Ok(mut ids) = RUNNING.lock() {
            ids.retain(|id| id != &self.0);
        }
        if let Ok(mut ids) = STOPPED.lock() {
            ids.retain(|id| id != &self.0);
        }
    }
}

#[tauri::command]
pub(crate) async fn chat_doubao_web(app: AppHandle, input: ChatInput) -> Result<String, String> {
    let id = input.request_id.clone();
    {
        let mut ids = RUNNING.lock().map_err(|e| e.to_string())?;
        if ids.contains(&id) {
            return Err("此豆包请求正在执行，请等待回复。".to_owned());
        }
        ids.push(id.clone());
    }
    let _running = RunningRequest(id.clone());
    let url = super::super::doubao_web::validated_web_url(&input.base_url)?;
    let task_app = app.clone();
    let task_input = input.clone();
    let dir = tauri::async_runtime::spawn_blocking(move || prepare(&task_app, &task_input))
        .await
        .map_err(|e| e.to_string())??;
    notify(&app, &id, "", "正在分配账号或读取原请求…");
    let start = Instant::now();
    let _activity = pool::RunningTask::new(&dir)?;
    loop {
        let task_app = app.clone();
        let task_dir = dir.clone();
        let task_url = url.clone();
        let read_only = input.read_only;
        match tauri::async_runtime::spawn_blocking(move || step(&task_app, &task_dir, &task_url, read_only))
            .await
            .map_err(|e| e.to_string())?
        {
            Ok(Some(reply)) => return Ok(reply),
            Ok(None) => {}
            Err(error) => {
                if read_task(&dir).is_ok_and(|task| {
                    matches!(task.status.as_str(), "prepared" | "quota" | "cancelled")
                }) {
                    let _ = pool::release(&app, &dir);
                }
                let status = read_task(&dir).ok().map(|task| task.status);
                let next = if error.starts_with("未发送：") {
                    "账号可用后，可从请求日志手动重试原任务。"
                } else if status.as_deref() == Some("prepared") {
                    "消息尚未发送，可从请求日志重新准备并发送原任务。"
                } else {
                    "请从请求日志继续读取原回复，不要重复发送。"
                };
                let error = match status.as_deref() {
                    Some("sending") if !is_stopped(&id) => format!("豆包发送结果待核对：{error}"),
                    Some("sent") if !is_stopped(&id) => format!("豆包回复读取异常：{error}"),
                    Some("prepared") => format!("豆包准备失败，消息尚未发送：{error}"),
                    _ => error,
                };
                return Err(format!("{error}\n豆包对话请求号：{id}。{next}"));
            }
        }
        if start.elapsed() > Duration::from_secs(60)
            && read_task(&dir).is_ok_and(|task| task.status == "sending")
        {
            return Err(format!("豆包发送结果待核对：未能确认原消息回执。豆包对话请求号：{id}。请打开原任务页面核对，或继续读取原回复；不会自动重新发送。"));
        }
        if start.elapsed() > Duration::from_secs(10 * 60) {
            return Err(format!("豆包回复读取异常：消息已发送，等待完整回复超时。豆包对话请求号：{id}。请从请求日志继续读取原回复，不会自动重新发送。"));
        }
        tokio::time::sleep(Duration::from_millis(800)).await;
    }
}
#[tauri::command]
pub(crate) fn stop_doubao_chat(request_id: String) -> Result<(), String> {
    let mut ids = STOPPED.lock().map_err(|e| e.to_string())?;
    if !ids.contains(&request_id) {
        ids.push(request_id);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automatic_read_recovery_cannot_submit_prepared_or_quota_tasks() {
        for status in ["prepared", "quota", "failed", "stopped", "cancelled"] {
            assert!(check_read_only_status(true, status).is_err(), "{status}");
            assert!(check_read_only_status(false, status).is_ok());
        }
        for status in ["sending", "sent", "complete"] {
            assert!(check_read_only_status(true, status).is_ok());
        }
    }
    #[test]
    fn reply_completion_requires_page_evidence_and_stable_content() {
        let mut task: Task = serde_json::from_value(json!({"projectId":"p","sessionId":"s","requestId":"r","prompt":"生成正文","messageText":"生成正文","systemPrompt":"","history":[],"files":[],"inputKey":"k","status":"sending","sentPrompt":"生成正文","userIndex":0,"messageId":null,"reply":"","delivery":{"status":"","detail":""},"attempted":[]})).unwrap();
        let now = Utc::now();
        assert!(!update_reply_stability(&mut task, "片段", false, now));
        assert!(!update_reply_stability(&mut task, "完整回复", true, now));
        assert!(!update_reply_stability(
            &mut task,
            "完整回复",
            true,
            now + chrono::Duration::milliseconds(800)
        ));
        // The stability timer survives a request-file round trip.
        let mut restored: Task =
            serde_json::from_slice(&serde_json::to_vec(&task).unwrap()).unwrap();
        assert!(update_reply_stability(
            &mut restored,
            "完整回复",
            true,
            now + chrono::Duration::milliseconds(1600)
        ));
        assert!(!update_reply_stability(
            &mut restored,
            "完整回复有更新",
            true,
            now + chrono::Duration::seconds(3)
        ));
        assert!(!update_reply_stability(
            &mut restored,
            "完整回复有更新",
            false,
            now + chrono::Duration::seconds(10)
        ));
        assert!(restored.reply_stable_since.is_none());
    }
    #[test]
    fn chat_quota_is_separate_from_images_and_video() {
        let mut account = super::super::super::doubao_accounts::Accounts::default()
            .accounts
            .remove(0);
        account.exhausted_on = Some(super::super::super::doubao_accounts::today());
        account.image_exhausted_on = account.exhausted_on.clone();
        assert!(available(&account));
        account.chat_exhausted_on = account.exhausted_on.clone();
        assert!(!available(&account));
    }
    #[test]
    fn outgoing_message_preserves_user_text_and_attachments_without_seeding_context() {
        let mut task: Task = serde_json::from_value(json!({"projectId":"p","sessionId":"s","requestId":"r","prompt":"  你好\n请看图片。  ","messageText":"你好","systemPrompt":"你是 AI 导演助手","history":[{"role":"user","text":"记住蓝色"},{"role":"assistant","text":"好的"}],"files":["reference.png"],"inputKey":"k","status":"prepared","sentPrompt":"","userIndex":0,"messageId":null,"reply":"","delivery":{"status":"","detail":""},"attempted":[]})).unwrap();
        prepare_outgoing_prompt(&mut task);
        assert_eq!(payload(&task)["prompt"], "  你好\n请看图片。  ");
        assert_eq!(payload(&task)["referenceCount"], 1);
        // The same rule applies after explicit quota rejection switches accounts.
        task.status = "quota".to_owned();
        task.attempted.push("previous-account".to_owned());
        prepare_outgoing_prompt(&mut task);
        assert_eq!(payload(&task)["prompt"], task.prompt);
        assert_ne!(key(("p1", "s")), key(("p2", "s")));
    }
}
