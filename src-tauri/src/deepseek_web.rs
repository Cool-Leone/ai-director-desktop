//! DeepSeek webpage adapter. Browser transport/window policy is shared with
//! Doubao; profiles, accounts, sessions and durable requests are independent.
use super::*;
use sha1::{Digest, Sha1};
use base64::Engine;

const URL: &str = "https://chat.deepseek.com/";
const SCRIPT: &str = include_str!("deepseek_page.js");
static ACCOUNTS_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Account {
    id: String,
    name: String,
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    login_verified: bool,
    #[serde(default)]
    identity: Option<String>,
    #[serde(default)]
    deleted: bool,
    #[serde(skip_deserializing)]
    browser_open: bool,
    #[serde(skip_deserializing)]
    browser_visible: bool,
    #[serde(skip_deserializing)]
    runtime_status: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Accounts {
    accounts: Vec<Account>,
}
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Session {
    account_id: String,
    target_id: Option<String>,
    conversation_url: Option<String>,
    pending: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatInput {
    project_id: String,
    session_id: String,
    service_id: String,
    request_id: String,
    #[serde(default)]
    prompt: String,
    #[serde(default)]
    attachments: Vec<Attachment>,
    #[serde(default)]
    thinking: bool,
    #[serde(default)]
    search: bool,
    #[serde(default)]
    resume: bool,
    #[serde(default = "default_url")]
    base_url: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Attachment {
    name: String,
    kind: String,
    #[serde(default)]
    path: String,
    #[serde(default)]
    size: u64,
    #[serde(default, skip_serializing)]
    data_url: Option<String>,
    #[serde(default, skip_serializing)]
    text_content: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StagedFile { name: String, path: PathBuf, size: u64, sha1: String }
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Task {
    input: ChatInput,
    binding: Session,
    status: String,
    user_index: usize,
    #[serde(default)]
    message_id: Option<String>,
    #[serde(default)]
    reply: String,
    #[serde(default)]
    identity: Option<String>,
    #[serde(default)]
    account_name: String,
    #[serde(default)]
    files: Vec<StagedFile>,
}
fn stage_files(dir: &Path, attachments: &[Attachment]) -> Result<Vec<StagedFile>, String> {
    if attachments.len() > 20 { return Err("DeepSeek 每次最多支持 20 个附件。".into()); }
    let mut files = Vec::new();
    let mut total = 0u64;
    for (index, file) in attachments.iter().enumerate() {
        stop::check(dir)?;
        if !matches!(file.kind.as_str(), "image" | "document") { return Err("DeepSeek 网页版暂不支持音视频附件。".into()); }
        if file.name.trim().is_empty() || file.name.len() > 240 || file.name.contains(['/', '\\', ':']) || file.name.chars().any(char::is_control) || file.name.ends_with(['.', ' ']) || Path::new(&file.name).extension().is_none() { return Err("附件文件名无效，请添加带扩展名的图片或文档。".into()); }
        let limit = (if file.kind == "image" { 20 } else { 100 }) * 1024 * 1024u64;
        if file.size > limit { return Err(format!("附件 {} 超过单文件限制（图片 20MB、文档 100MB）。", file.name)); }
        let bytes = if Path::new(&file.path).is_absolute() {
            let meta = fs::metadata(&file.path).map_err(|e| format!("无法读取附件 {}：{e}",file.name))?;
            if !meta.is_file() || meta.len() > limit { return Err(format!("附件 {} 不是文件或超过大小限制。",file.name)); }
            fs::read(&file.path).map_err(|e|e.to_string())?
        } else if file.kind == "image" {
            let data = file.data_url.as_deref().ok_or("图片未能读取，请重新添加。")?;
            let (header, encoded) = data.split_once(',').ok_or("图片数据无效。")?;
            if !header.starts_with("data:image/") || !header.ends_with(";base64") || encoded.len() > (limit * 4 / 3 + 8) as usize { return Err("图片数据格式或大小无效。".into()); }
            base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|_|"图片编码无效。")?
        } else { file.text_content.as_deref().filter(|_| file.name.ends_with(".txt") || file.name.ends_with(".md")).ok_or("文档原文件不可用，请重新选择附件。")?.as_bytes().to_vec() };
        if bytes.is_empty() || bytes.len() as u64 > limit { return Err(format!("附件 {} 为空或超过大小限制。",file.name)); }
        total += bytes.len() as u64;
        if total > 200 * 1024 * 1024 { return Err("附件总大小不能超过 200MB。".into()); }
        let folder = dir.join("attachments").join(index.to_string());
        fs::create_dir_all(&folder).map_err(|e|e.to_string())?;
        let path = folder.join(&file.name);
        super::super::project_storage::atomic_write(&path, &bytes)?;
        files.push(StagedFile { name:file.name.clone(), path, size:bytes.len() as u64, sha1:format!("{:x}",Sha1::digest(&bytes)) });
    }
    Ok(files)
}
fn default_url() -> String {
    URL.to_owned()
}
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 120 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}
fn root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_directory(app)?.join("deepseek-web"))
}
pub(crate) fn directory(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("DeepSeek 请求编号无效。".into());
    }
    Ok(root(app)?.join("requests").join(id))
}
fn profile(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("DeepSeek 账号编号无效。".into());
    }
    Ok(root(app)?.join("profiles").join(id))
}
fn session_path(app: &AppHandle, input: &ChatInput) -> Result<PathBuf, String> {
    let key = serde_json::to_vec(&(&input.project_id, &input.session_id, &input.service_id))
        .map_err(|e| e.to_string())?;
    Ok(root(app)?
        .join("sessions")
        .join(format!("{:x}.json", Sha1::digest(key))))
}
fn write<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    fs::create_dir_all(path.parent().ok_or("保存目录无效。")?).map_err(|e| e.to_string())?;
    super::super::project_storage::atomic_write(
        path,
        &serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?,
    )
}
fn read<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T, String> {
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}
fn read_accounts(app: &AppHandle) -> Result<Accounts, String> {
    let path = root(app)?.join("accounts.json");
    if path.exists() {
        return read(&path);
    }
    Ok(Accounts {
        accounts: vec![Account {
            id: "default".into(),
            name: "DeepSeek 主账号".into(),
            enabled: false,
            login_verified: false,
            identity: None,
            deleted: false,
            browser_open: false,
            browser_visible: false,
            runtime_status: String::new(),
        }],
    })
}
fn client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|e| e.to_string())
}
fn account_lock(app: &AppHandle, id: &str) -> Result<std::sync::Arc<Mutex<()>>, String> {
    pool::operation(&profile(app, id)?.join("operation"))
}
fn accounts_state(app: &AppHandle) -> Result<Accounts, String> {
    let mut accounts = {
        let _lock = ACCOUNTS_LOCK.lock().map_err(|e| e.to_string())?;
        read_accounts(app)?
    };
    let client = client()?;
    for account in &mut accounts.accounts {
        let path = profile(app, &account.id)?;
        account.browser_open = browser_port(&path, &client).is_some();
        account.browser_visible = windows::visible(&path);
        account.runtime_status = if account_lock(app, &account.id)?.try_lock().is_err() {
            "执行中"
        } else {
            "空闲"
        }
        .into();
    }
    Ok(accounts)
}
#[tauri::command]
pub(crate) async fn get_deepseek_accounts(app: AppHandle) -> Result<Accounts, String> {
    tauri::async_runtime::spawn_blocking(move || accounts_state(&app))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) async fn save_deepseek_accounts(
    app: AppHandle,
    settings: Accounts,
) -> Result<Accounts, String> {
    tauri::async_runtime::spawn_blocking(move || {
        {
            let _lock = ACCOUNTS_LOCK.lock().map_err(|e| e.to_string())?;
            let previous = read_accounts(&app)?;
            if settings.accounts.len() > 100
                || settings.accounts.iter().filter(|a| !a.deleted).count() > 20
            {
                return Err("最多添加 20 个 DeepSeek 账号。".into());
            }
            let mut ids = HashSet::new();
            let mut next = settings;
            for account in &mut next.accounts {
                if !valid_id(&account.id)
                    || !ids.insert(account.id.clone())
                    || account.name.trim().is_empty()
                    || account.name.chars().count() > 50
                {
                    return Err("DeepSeek 账号名称或编号无效。".into());
                }
                let old = previous.accounts.iter().find(|a| a.id == account.id);
                account.login_verified = old.is_some_and(|a| a.login_verified);
                account.identity = old.and_then(|a| a.identity.clone());
                account.deleted |= old.is_some_and(|a| a.deleted);
                account.enabled &= account.login_verified && !account.deleted;
            }
            // Retain removed profiles for historical task recovery.
            for mut old in previous.accounts {
                if !ids.contains(&old.id) {
                    old.deleted = true;
                    old.enabled = false;
                    next.accounts.push(old);
                }
            }
            write(&root(&app)?.join("accounts.json"), &next)?;
        }
        accounts_state(&app)
    })
    .await
    .map_err(|e| e.to_string())?
}
fn tabs(client: &reqwest::blocking::Client, port: u16) -> Result<Vec<Value>, String> {
    client
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .send()
        .and_then(|r| r.json())
        .map_err(|e| e.to_string())
}
fn allowed_url(value: &str) -> bool {
    reqwest::Url::parse(value).is_ok_and(|url| {
        url.scheme() == "https"
            && url.host_str() == Some("chat.deepseek.com")
            && url.username().is_empty()
            && url.password().is_none()
            && url.port_or_known_default() == Some(443)
    })
}
fn durable_url(value: &str) -> bool {
    allowed_url(value)
        && reqwest::Url::parse(value)
            .is_ok_and(|u| u.path().starts_with("/a/chat/s/") && u.path().len() > 10)
}
fn tab_cdp(tab: &Value) -> Result<Cdp, String> {
    Cdp::connect(
        tab["webSocketDebuggerUrl"]
            .as_str()
            .ok_or("DeepSeek 网页无法连接。")?,
    )
}
fn page(cdp: &mut Cdp, action: &str, payload: Value) -> Result<Value, String> {
    cdp.evaluate(format!("({SCRIPT})({}, {})", json!(action), payload))
}
fn wait_ready(cdp: &mut Cdp) -> Result<Value, String> {
    let start = Instant::now();
    loop {
        let href = cdp.evaluate("location.href".into())?;
        if href.as_str().is_some_and(allowed_url) {
            let state = page(cdp, "inspect", json!({}))?;
            if state["login"] == true {
                return Err("请先在 DeepSeek 专用浏览器中登录并检查登录状态。".into());
            }
            if state["editor"] == true {
                return Ok(state);
            }
        } else if href != "about:blank" {
            return Err("DeepSeek 标签页已离开允许的地址。".into());
        }
        if start.elapsed() > Duration::from_secs(25) {
            return Err("DeepSeek 页面尚未就绪，请打开专用浏览器检查登录或验证。".into());
        }
        std::thread::sleep(Duration::from_millis(300));
    }
}
fn connect_binding(
    app: &AppHandle,
    binding: &mut Session,
    fresh: bool,
) -> Result<(Cdp, u16), String> {
    let path = profile(app, &binding.account_id)?;
    let (client, port) = browser_profile(URL, &path)?;
    let tab = if fresh {
        new_tab(&client, port, URL)?
    } else {
        let existing = tabs(&client, port)?.into_iter().find(|tab| {
            if let Some(url) = &binding.conversation_url {
                tab["url"].as_str() == Some(url.as_str())
                    && (binding.target_id.is_none()
                        || tab["id"].as_str() == binding.target_id.as_deref())
            } else {
                binding.target_id.is_some() && tab["id"].as_str() == binding.target_id.as_deref()
            }
        });
        match existing {
            Some(tab) => tab,
            None => {
                let url = binding
                    .conversation_url
                    .as_deref()
                    .filter(|url| durable_url(url))
                    .ok_or("原 DeepSeek 标签页已关闭，发送结果待核对；不会重复发送。")?;
                new_tab(&client, port, url)?
            }
        }
    };
    binding.target_id = tab["id"].as_str().map(str::to_owned);
    let mut cdp = tab_cdp(&tab)?;
    wait_ready(&mut cdp)?;
    if let Some(url) = &binding.conversation_url {
        if cdp.evaluate("location.href".into())?.as_str() != Some(url.as_str()) {
            return Err("DeepSeek 原对话地址不符，未操作其他对话。".into());
        }
    }
    Ok((cdp, port))
}
#[tauri::command]
pub(crate) async fn open_deepseek_web(
    app: AppHandle,
    account_id: Option<String>,
    request_id: Option<String>,
    project_id: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (id, target, href) = if let Some(request) = request_id {
            let task = owned_task(&app, &request, project_id.as_deref())?;
            (
                task.binding.account_id,
                task.binding.target_id,
                task.binding.conversation_url,
            )
        } else {
            let accounts = read_accounts(&app)?;
            let account = accounts
                .accounts
                .iter()
                .find(|a| !a.deleted && account_id.as_ref().map_or(true, |id| id == &a.id))
                .ok_or("请先添加 DeepSeek 账号。")?;
            (account.id.clone(), None, None)
        };
        let path = profile(&app, &id)?;
        let (client, port) = browser_profile(URL, &path)?;
        let existing = tabs(&client, port)?.into_iter().find(|tab| {
            target.as_ref().map_or_else(
                || {
                    href.as_ref().map_or_else(
                        || tab["url"].as_str() == Some(URL),
                        |url| tab["url"].as_str() == Some(url),
                    )
                },
                |id| tab["id"].as_str() == Some(id),
            ) && tab["url"].as_str().is_some_and(allowed_url)
                && href
                    .as_ref()
                    .map_or(true, |url| tab["url"].as_str() == Some(url))
        });
        let tab = match existing {
            Some(tab) => tab,
            None => new_tab(
                &client,
                port,
                href.as_deref()
                    .filter(|url| allowed_url(url))
                    .unwrap_or(URL),
            )?,
        };
        let id = tab["id"].as_str().ok_or("DeepSeek 标签页编号缺失。")?;
        client
            .get(format!("http://127.0.0.1:{port}/json/activate/{id}"))
            .send()
            .map_err(|e| e.to_string())?;
        windows::show(&path)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) async fn check_deepseek_account(
    app: AppHandle,
    account_id: String,
) -> Result<Accounts, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let operation = account_lock(&app, &account_id)?;
        let _guard = operation
            .try_lock()
            .map_err(|_| "账号正在回复，请结束后再检查登录。".to_owned())?;
        let result = (|| {
            let path = profile(&app, &account_id)?;
            let client = client()?;
            let port =
                browser_port(&path, &client).ok_or("请先打开 DeepSeek 专用浏览器并登录。")?;
            let tab = new_tab(&client, port, URL)?;
            let mut cdp = tab_cdp(&tab)?;
            let state = wait_ready(&mut cdp);
            let _ = client
                .get(format!(
                    "http://127.0.0.1:{port}/json/close/{}",
                    tab["id"].as_str().unwrap_or_default()
                ))
                .send();
            let state = state?;
            state["identity"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned)
                .ok_or(
                    "已找到输入框，但无法核验网页账号名称。请检查账号区域或网页是否更新。"
                        .to_owned(),
                )
        })();
        {
            let _lock = ACCOUNTS_LOCK.lock().map_err(|e| e.to_string())?;
            let mut accounts = read_accounts(&app)?;
            let account = accounts
                .accounts
                .iter_mut()
                .find(|a| a.id == account_id && !a.deleted)
                .ok_or("DeepSeek 账号不存在。")?;
            match &result {
                Ok(identity) => {
                    account.login_verified = true;
                    account.identity = Some(identity.clone());
                }
                Err(_) => {
                    account.login_verified = false;
                    account.enabled = false;
                }
            }
            write(&root(&app)?.join("accounts.json"), &accounts)?;
        }
        result?;
        accounts_state(&app)
    })
    .await
    .map_err(|e| e.to_string())?
}
fn owned_task(app: &AppHandle, id: &str, project: Option<&str>) -> Result<Task, String> {
    let task: Task = read(&directory(app, id)?.join("request.json"))?;
    if Some(task.input.project_id.as_str()) != project || task.input.request_id != id {
        return Err("DeepSeek 请求不属于当前项目。".into());
    }
    Ok(task)
}
pub(crate) fn snapshot(app: &AppHandle, id: &str, project: Option<&str>) -> Result<Value, String> {
    let task = owned_task(app, id, project)?;
    Ok(
        json!({"accountId":task.binding.account_id,"accountName":task.account_name,"accountIdentity":task.identity,"browserProfileId":task.binding.account_id,"targetId":task.binding.target_id,"conversationUrl":task.binding.conversation_url}),
    )
}
#[tauri::command]
pub(crate) fn get_deepseek_request_conversation(
    app: AppHandle,
    request_id: String,
    project_id: Option<String>,
) -> Result<Value, String> {
    let account = snapshot(&app, &request_id, project_id.as_deref())?;
    Ok(
        json!({"ready":account["conversationUrl"].is_string() || account["targetId"].is_string(),"account":account}),
    )
}
fn prepare(app: &AppHandle, input: &ChatInput) -> Result<PathBuf, String> {
    if !allowed_url(&input.base_url)
        || !valid_id(&input.project_id)
        || !valid_id(&input.session_id)
        || !valid_id(&input.service_id)
    {
        return Err("DeepSeek 网页地址、项目或对话编号无效。".into());
    }
    let dir = directory(app, &input.request_id)?;
    stop::check(&dir)?;
    if dir.join("request.json").exists() {
        let task = owned_task(app, &input.request_id, Some(&input.project_id))?;
        if task.input.session_id != input.session_id || task.input.service_id != input.service_id {
            return Err("原请求的对话或供应商不匹配。".into());
        }
        let same_attachments = task.input.attachments.len() == input.attachments.len()
            && task.input.attachments.iter().zip(&input.attachments).all(|(saved, current)| {
                saved.name == current.name
                    && saved.kind == current.kind
                    && saved.path == current.path
                    && saved.size == current.size
            });
        if !input.resume
            && (task.input.prompt != input.prompt
                || task.input.thinking != input.thinking
                || task.input.search != input.search
                || !same_attachments)
        {
            return Err("原请求内容不一致，未重新发送。".into());
        }
        return Ok(dir);
    }
    if input.resume {
        return Err("未找到 DeepSeek 原请求，未发送新消息。".into());
    }
    if input.prompt.trim().is_empty() {
        return Err("请输入文字。".into());
    }
    let files = stage_files(&dir, &input.attachments)?;
    write(
        &dir.join("request.json"),
        &Task {
            input: input.clone(),
            binding: Session::default(),
            status: "prepared".into(),
            user_index: 0,
            message_id: None,
            reply: String::new(),
            identity: None,
            account_name: String::new(),
            files,
        },
    )?;
    Ok(dir)
}
fn payload(task: &Task) -> Value {
    json!({"prompt":task.input.prompt,"attachments":task.files,"userIndex":task.user_index,"messageId":task.message_id,"conversationUrl":task.binding.conversation_url,"identity":task.identity,"thinking":task.input.thinking,"search":task.input.search})
}
fn notify(app: &AppHandle, task: &Task, message: &str) {
    let _ = app.emit(
        "deepseek-chat-progress",
        json!({"requestId":task.input.request_id,"text":task.reply,"message":message}),
    );
}
fn discard_uploaded(cdp: &mut Cdp, task: &Task) -> Result<(), String> {
    page(cdp, "discardAttachments", payload(task))?;
    let start = Instant::now();
    loop {
        let state = page(cdp, "attachments", payload(task))?;
        if state["names"].as_array().is_some_and(Vec::is_empty) {
            return Ok(());
        }
        if start.elapsed() > Duration::from_secs(8) {
            return Err("附件移除尚未确认。".into());
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}
fn clear_pending(app: &AppHandle, task: &Task) -> Result<(), String> {
    let path = session_path(app, &task.input)?;
    if path.exists() {
        let mut binding: Session = read(&path)?;
        if binding.pending.as_deref() == Some(&task.input.request_id) {
            binding.pending = None;
            if task.binding.conversation_url.is_some() {
                binding.conversation_url = task.binding.conversation_url.clone();
                binding.target_id = task.binding.target_id.clone();
            }
            write(&path, &binding)?;
        }
    }
    Ok(())
}
fn run(app: &AppHandle, input: &ChatInput) -> Result<String, String> {
    let session_file = session_path(app, input)?;
    let session_lock = pool::operation(&session_file)?;
    let _session_guard = session_lock
        .try_lock()
        .map_err(|_| "此 DeepSeek 对话正在执行，请等待回复。".to_owned())?;
    let dir = prepare(app, input)?;
    let _running = pool::RunningTask::new(&dir)?;
    let mut task: Task = read(&dir.join("request.json"))?;
    if task.status == "complete" {
        clear_pending(app, &task)?;
        return Ok(task.reply);
    }
    if !matches!(task.status.as_str(), "prepared" | "sending" | "sent") || (input.resume && task.status == "prepared") {
        return Err("原请求尚未发送；恢复操作只读取已有回复，请重新提问。".into());
    }
    let mut binding: Session = if session_file.exists() {
        read(&session_file)?
    } else {
        Session::default()
    };
    if binding
        .pending
        .as_ref()
        .is_some_and(|id| id != &input.request_id)
    {
        return Err("此对话有待核对的网页请求，请从请求日志继续原回复或新建对话。".into());
    }
    let accounts = read_accounts(app)?;
    let account = if !task.binding.account_id.is_empty() {
        accounts
            .accounts
            .iter()
            .find(|a| a.id == task.binding.account_id)
    } else if !binding.account_id.is_empty() {
        accounts
            .accounts
            .iter()
            .find(|a| a.id == binding.account_id && !a.deleted && a.enabled && a.login_verified)
    } else {
        accounts.accounts.iter().find(|a| {
            !a.deleted
                && a.enabled
                && a.login_verified
                && account_lock(app, &a.id).is_ok_and(|lock| lock.try_lock().is_ok())
        })
    }
    .cloned()
    .ok_or(
        "未发送：请先添加、登录核验并启用空闲的 DeepSeek 账号；已绑定的对话需继续使用原账号。",
    )?;
    let operation = account_lock(app, &account.id)?;
    let _account_guard = operation
        .try_lock()
        .map_err(|_| "DeepSeek 账号正在处理其他请求，请稍后重试；未重复发送。".to_owned())?;
    if task.binding.account_id.is_empty() {
        if binding.account_id.is_empty() {
            binding.account_id = account.id.clone();
        }
        task.binding = binding.clone();
        task.account_name = account.name.clone();
        task.identity = account.identity.clone();
    }
    notify(app, &task, "正在连接 DeepSeek 原账号浏览器…");
    let fresh = task.binding.target_id.is_none()
        && task.binding.conversation_url.is_none()
        && task.status == "prepared";
    let (mut cdp, _) = connect_binding(app, &mut task.binding, fresh)?;
    cdp.cancellation_directory = Some(dir.clone());
    if task.status == "prepared" {
        let state = page(&mut cdp, "inspect", payload(&task))?;
        if state["busy"] == true {
            return Err("DeepSeek 原网页仍在回复，请核对原对话后再发送。".into());
        }
        // Never append a new software conversation to an unrelated webpage.
        if fresh && state["userCount"] != 0 {
            return Err("DeepSeek 空白对话未就绪，未发送。".into());
        }
        page(&mut cdp, "modes", payload(&task))?;
        let start = Instant::now();
        while page(&mut cdp, "modesReady", payload(&task))? != true {
            if start.elapsed() > Duration::from_secs(8) {
                return Err("DeepSeek 思考或搜索设置未就绪，未发送。".into());
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        task.user_index = state["userCount"].as_u64().unwrap_or(0) as usize;
        if !task.files.is_empty() {
            page(&mut cdp, "uploadPrepare", payload(&task))?;
            // Persist the original account/tab and upload phase before native I/O.
            // Neither recovery nor retry may re-upload a partially processed task.
            task.status = "uploading".into();
            task.binding.pending = Some(input.request_id.clone());
            write(&dir.join("request.json"), &task)?;
            write(&session_file, &task.binding)?;
            let uploaded = (|| -> Result<(), String> {
                let document = cdp.call("DOM.getDocument",json!({"depth":0}))?;
                let node = cdp.call("DOM.querySelector",json!({"nodeId":document["root"]["nodeId"],"selector":"input[data-aidy-deepseek-upload]"}))?;
                if node["nodeId"].as_i64().unwrap_or(0) == 0 { return Err("DeepSeek 上传控件已变化，未上传。".into()); }
                page(&mut cdp, "inspect", payload(&task))?;
                let files:Vec<_> = task.files.iter().map(|f|f.path.to_string_lossy().into_owned()).collect();
                notify(app,&task,"正在上传附件，等待网页解析…");
                cdp.call("DOM.setFileInputFiles",json!({"nodeId":node["nodeId"],"files":files}))?;
                let start = Instant::now();
                loop {
                    let state = page(&mut cdp,"attachments",payload(&task))?;
                    if let Some(error) = state["error"].as_str().filter(|s|!s.is_empty()) { return Err(format!("DeepSeek 附件处理失败：{error}；未发送消息。")); }
                    if state["ready"] == true { break; }
                    notify(app,&task,&format!("正在上传或解析附件（已识别 {}/{} 个）…",state["names"].as_array().map_or(0,Vec::len),task.files.len()));
                    if start.elapsed() > Duration::from_secs(180) { return Err("DeepSeek 附件上传或解析超时，未发送消息。请在原网页核对附件。".into()); }
                    std::thread::sleep(Duration::from_millis(400));
                }
                Ok(())
            })();
            if let Err(error) = uploaded {
                if stop::check(&dir).is_ok() {
                    let cleanup = discard_uploaded(&mut cdp, &task);
                    task.status = "upload_failed".into();
                    write(&dir.join("request.json"),&task)?;
                    clear_pending(app,&task)?;
                    if let Err(cleanup_error) = cleanup {
                        return Err(format!("{error} 附件未能自动清理：{cleanup_error} 请打开原网页核对。"));
                    }
                }
                return Err(error);
            }
            notify(app,&task,"附件已就绪，正在发送到 DeepSeek…");
        }
        page(&mut cdp, "fill", payload(&task))?;
        let start = Instant::now();
        while page(&mut cdp, "ready", payload(&task))? != true {
            if start.elapsed() > Duration::from_secs(8) {
                return Err("DeepSeek 输入框未就绪，未发送。".into());
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        // Persist uncertainty before the only send action. Recovery reads the
        // bound original tab/message and never calls send for this request again.
        task.status = "sending".into();
        task.binding.pending = Some(input.request_id.clone());
        write(&dir.join("request.json"), &task)?;
        write(&session_file, &task.binding)?;
        page(&mut cdp, "send", payload(&task))?;
    }
    let start = Instant::now();
    let mut stable = Instant::now();
    let mut previous = String::new();
    loop {
        stop::check(&dir)?;
        let state = page(&mut cdp, "verify", payload(&task))?;
        if state["received"] == true {
            task.status = "sent".into();
            task.message_id = state["messageId"]
                .as_str()
                .map(str::to_owned)
                .or(task.message_id);
            if let Some(url) = state["url"].as_str().filter(|url| durable_url(url)) {
                if task.binding.conversation_url.is_none() {
                    task.binding.conversation_url = Some(url.to_owned());
                    write(&session_file, &task.binding)?;
                }
            }
            if state["hasNext"] == true {
                return Err(
                    "DeepSeek 原请求之后已有其他消息，请在网页核对；未读取其他回复。".into(),
                );
            }
            task.reply = state["reply"].as_str().unwrap_or_default().to_owned();
            if task.reply != previous {
                previous = task.reply.clone();
                stable = Instant::now();
            }
            write(&dir.join("request.json"), &task)?;
            notify(
                app,
                &task,
                if input.thinking {
                    "DeepSeek 正在思考或回复…"
                } else {
                    "DeepSeek 正在回复…"
                },
            );
            if state["complete"] == true
                && !task.reply.is_empty()
                && stable.elapsed() >= Duration::from_secs(2)
                && task.binding.conversation_url.is_some()
            {
                task.status = "complete".into();
                write(&dir.join("request.json"), &task)?;
                clear_pending(app, &task)?;
                return Ok(task.reply);
            }
            if let Some(error) = state["error"].as_str().filter(|s| !s.is_empty()) {
                return Err(format!("DeepSeek 网页返回：{error}。请在原对话核对。"));
            }
        }
        if start.elapsed() > Duration::from_secs(600) {
            return Err("DeepSeek 回复等待超时，请从请求日志继续读取原回复；不会重复发送。".into());
        }
        std::thread::sleep(Duration::from_millis(400));
    }
}
#[tauri::command]
pub(crate) async fn chat_deepseek_web(app: AppHandle, input: ChatInput) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        run(&app, &input).map_err(|error| {
            let uncertain = directory(&app, &input.request_id).is_ok_and(|dir| {
                !dir.join("停止请求.json").exists()
                    && read::<Task>(&dir.join("request.json")).is_ok_and(|task| {
                        task.input.project_id == input.project_id
                            && matches!(task.status.as_str(), "sending" | "sent")
                    })
            });
            if uncertain {
                format!(
                    "DeepSeek 发送结果待核对：{error}。请从请求日志读取原回复，不会自动重复发送。"
                )
            } else {
                error
            }
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
pub(crate) fn stop_request(
    app: &AppHandle,
    id: &str,
    project: Option<&str>,
    local_only: bool,
) -> Result<(), String> {
    let dir = directory(app, id)?;
    let initial = if dir.join("request.json").exists() {
        Some(owned_task(app, id, project)?)
    } else {
        None
    };
    pool::request_stop(&dir)?;
    let start = Instant::now();
    while pool::running(&dir) {
        if start.elapsed() > Duration::from_secs(35) {
            return Err("本地 DeepSeek 操作尚未退出，记录已保留，请稍后重试。".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let Some(initial) = initial else {
        return Ok(());
    };
    let session_lock = pool::operation(&session_path(app, &initial.input)?)?;
    let _guard = session_lock.lock().map_err(|e| e.to_string())?;
    let mut task = owned_task(app, id, project)?;
    if local_only {
        clear_pending(app, &task)?;
        return Ok(());
    }
    if matches!(task.status.as_str(), "uploading" | "upload_failed") {
        if !task.binding.account_id.is_empty() {
            let operation = account_lock(app,&task.binding.account_id)?;
            let _account_guard = operation.try_lock().map_err(|_|"本地已停止，请稍后在原网页核对附件。")?;
            let (mut cdp, _) = connect_binding(app, &mut task.binding, false)
                .map_err(|e| format!("本地已停止，请在原网页核对附件：{e}"))?;
            discard_uploaded(&mut cdp, &task)
                .map_err(|e| format!("本地已停止，附件移除未确认，请在原网页核对：{e}"))?;
        }
        task.status = "stopped".into();
        write(&dir.join("request.json"),&task)?;
        clear_pending(app,&task)?;
        return Ok(());
    }
    if task.status == "complete"
        || task.status == "stopped"
        || task.status == "prepared"
    {
        clear_pending(app, &task)?;
        return Ok(());
    }
    let operation = account_lock(app, &task.binding.account_id)?;
    let _account_guard = operation.try_lock().map_err(|_| {
        "本地执行已停止；原账号正在执行其他请求，请稍后核对网页停止状态。".to_owned()
    })?;
    let (mut cdp, _) = connect_binding(app, &mut task.binding, false)
        .map_err(|e| format!("本地执行已停止；网页停止未确认：{e}"))?;
    let state = page(&mut cdp, "verify", payload(&task))?;
    if state["received"] != true || state["hasNext"] == true {
        return Err(
            "本地执行已停止；无法核验 DeepSeek 原消息，未停止其他回复。可删除本地日志。".into(),
        );
    }
    if state["busy"] == true {
        let start = Instant::now();
        while page(&mut cdp, "verify", payload(&task))?["busy"] != false {
            // Sending briefly renders a disabled spinner before the stop icon.
            // Retry only the original message's stop action during that phase.
            page(&mut cdp, "stop", payload(&task))?;
            if start.elapsed() > Duration::from_secs(20) {
                return Err(
                    "本地执行已停止；DeepSeek 网页停止未确认，可打开原对话核对或删除本地日志。"
                        .into(),
                );
            }
            std::thread::sleep(Duration::from_millis(300));
        }
    }
    let state = page(&mut cdp, "verify", payload(&task))?;
    if let Some(reply) = state["reply"].as_str().filter(|s| !s.is_empty()) {
        task.reply = reply.to_owned();
    }
    task.status = "stopped".into();
    write(&dir.join("request.json"), &task)?;
    clear_pending(app, &task)
}
#[tauri::command]
pub(crate) async fn stop_deepseek_chat(app: AppHandle, request_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = directory(&app, &request_id)?;
        let project = if dir.join("request.json").exists() {
            Some(read::<Task>(&dir.join("request.json"))?.input.project_id)
        } else {
            None
        };
        stop_request(&app, &request_id, project.as_deref(), false)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_deepseek_https_pages_and_durable_conversations_are_accepted() {
        assert!(allowed_url(URL));
        assert!(durable_url("https://chat.deepseek.com/a/chat/s/original"));
        for url in [
            "http://chat.deepseek.com/",
            "https://chat.deepseek.com.evil.test/",
            "https://user@chat.deepseek.com/",
            "https://www.doubao.com/",
            "https://chat.deepseek.com:444/",
        ] {
            assert!(!allowed_url(url));
        }
        assert!(!durable_url(URL));
        assert!(!durable_url("https://chat.deepseek.com/sign_in"));
        assert!(!valid_id("../account"));
        assert!(!valid_id("a/b"));
    }
}
