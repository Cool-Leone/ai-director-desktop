use super::*;
use serde_json::{json, Value};
use std::{collections::BTreeMap, net::TcpStream, process::Stdio, time::Instant};
use tauri::Emitter;
use tungstenite::{Message, WebSocket};
#[path = "doubao_chat.rs"]
pub(crate) mod chat;
#[path = "deepseek_web.rs"]
pub(crate) mod deepseek;
#[path = "doubao_image.rs"]
pub(crate) mod image;
#[path = "doubao_stop.rs"]
pub(crate) mod stop;

#[path = "doubao_pool.rs"]
pub(crate) mod pool;
#[path = "doubao_windows.rs"]
pub(crate) mod windows;
static MIGRATION_LOCK: Mutex<()> = Mutex::new(());
static RESTORING_TABS: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());
static ACCOUNT_VERIFICATION_TABS: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());
const ACCOUNT_PAGE_URL: &str = "https://www.doubao.com/chat/#aidy-account-verification";
const PAGE_SCRIPT: &str = include_str!("doubao_page.js");
const VIDEO_INSTRUCTION: &str =
    "请使用 Seedance 2.0 Fast，根据以下提示词和参考图直接生成视频，无需整理方案或再次确认。";
const CONFIRMATION: &str = "确认，请使用 Seedance 2.0 Fast，直接根据上面的提示词和参考图开始生成视频，无需再次整理或确认。";

pub(crate) struct Cdp {
    socket: WebSocket<TcpStream>,
    next_id: u64,
    chooser: Option<i64>,
    expected_conversation_url: Option<String>,
    expected_account_identity: Option<String>,
    download_events: Vec<Value>,
    cancellation_directory: Option<PathBuf>,
    image_viewport: Option<image::ImageViewport>,
}

impl Cdp {
    pub(crate) fn connect(url: &str) -> Result<Self, String> {
        let endpoint = reqwest::Url::parse(url).map_err(|error| error.to_string())?;
        if endpoint.scheme() != "ws" || endpoint.host_str() != Some("127.0.0.1") {
            return Err("浏览器控制地址无效。".to_owned());
        }
        let socket = TcpStream::connect_timeout(
            &std::net::SocketAddr::from((
                [127, 0, 0, 1],
                endpoint.port().ok_or("浏览器控制端口无效。")?,
            )),
            Duration::from_secs(5),
        )
        .map_err(|error| error.to_string())?;
        socket
            .set_read_timeout(Some(Duration::from_secs(60)))
            .map_err(|error| error.to_string())?;
        socket
            .set_write_timeout(Some(Duration::from_secs(10)))
            .map_err(|error| error.to_string())?;
        let (socket, _) = tungstenite::client(url, socket)
            .map_err(|error| format!("无法连接豆包浏览器：{error}"))?;
        let mut cdp = Self {
            socket,
            next_id: 0,
            chooser: None,
            expected_conversation_url: None,
            expected_account_identity: None,
            download_events: Vec::new(),
            cancellation_directory: None,
            image_viewport: None,
        };
        // Hidden native windows suspend requestAnimationFrame even with timer
        // throttling disabled. Doubao awaits a frame while submitting messages.
        // Keep the renderer active without showing or activating its window.
        if endpoint.path() != "/browser" && !endpoint.path().starts_with("/devtools/browser/") {
            cdp.call(
                "Emulation.setFocusEmulationEnabled",
                json!({ "enabled": true }),
            )?;
        }
        Ok(cdp)
    }
    pub(crate) fn call(&mut self, method: &str, mut params: Value) -> Result<Value, String> {
        if let Some(directory) = &self.cancellation_directory {
            stop::check(directory)?;
        }
        // Automated work never raises a browser window. Explicit opens use
        // the native window policy after activating the selected target.
        if method == "Page.bringToFront" {
            return Ok(json!({}));
        }
        if method.starts_with("Input.") || method == "DOM.setFileInputFiles" {
            if let Some(expected) = self.expected_conversation_url.clone() {
                if self.evaluate("location.href".to_owned())?.as_str() != Some(expected.as_str()) {
                    return Err("豆包标签页已进入其他对话，未填写或上传本任务素材。".to_owned());
                }
            }
            if self.expected_account_identity.is_some() {
                // page() evaluates JavaScript through Runtime.evaluate, so
                // this identity guard does not recurse into native input.
                self.page("inspect", json!({}))?;
            }
        }
        if method == "Input.dispatchMouseEvent" {
            if let Some(viewport) = &self.image_viewport {
                // CDP mouse coordinates use the scaled widget, while DOM
                // rectangles still use the fixed image layout's CSS pixels.
                for key in ["x", "y", "deltaX", "deltaY"] {
                    if let Some(value) = params[key].as_f64() {
                        params[key] = json!(value * viewport.scale);
                    }
                }
            }
        }
        self.next_id += 1;
        let id = self.next_id;
        self.socket
            .send(Message::Text(
                json!({ "id": id, "method": method, "params": params })
                    .to_string()
                    .into(),
            ))
            .map_err(|error| error.to_string())?;
        loop {
            if let Some(directory) = &self.cancellation_directory {
                stop::check(directory)?;
            }
            let message = self
                .socket
                .read()
                .map_err(|error| format!("浏览器操作中断（{method}）：{error}"))?;
            if let Message::Text(raw) = message {
                let response: Value =
                    serde_json::from_str(&raw).map_err(|error| error.to_string())?;
                if response["method"] == "Page.fileChooserOpened" {
                    self.chooser = response["params"]["backendNodeId"].as_i64();
                }
                if response["method"]
                    .as_str()
                    .is_some_and(|method| method.starts_with("Browser.download"))
                {
                    self.download_events.push(response.clone());
                }
                if response["id"].as_u64() == Some(id) {
                    if let Some(error) = response.get("error") {
                        return Err(format!("浏览器操作失败：{error}"));
                    }
                    return Ok(response["result"].clone());
                }
            }
        }
    }
    pub(crate) fn evaluate(&mut self, expression: String) -> Result<Value, String> {
        let result = self.call(
            "Runtime.evaluate",
            json!({ "expression": expression, "returnByValue": true, "awaitPromise": true }),
        )?;
        if result.get("exceptionDetails").is_some() {
            return Err(result["exceptionDetails"]["exception"]["description"]
                .as_str()
                .unwrap_or("豆包网页操作失败。")
                .to_owned());
        }
        Ok(result["result"]["value"].clone())
    }
    pub(crate) fn page(&mut self, action: &str, mut payload: Value) -> Result<Value, String> {
        if let Some(url) = &self.expected_conversation_url {
            payload["expectedConversationUrl"] = json!(url);
        }
        if let Some(identity) = &self.expected_account_identity {
            payload["expectedAccountIdentity"] = json!(identity);
        }
        // Serialized arguments prevent prompts and paths from becoming JavaScript code.
        self.evaluate(format!("(() => {{ if (location.protocol !== 'https:' || !['www.doubao.com','doubao.com'].includes(location.hostname)) throw new Error('豆包标签页已离开允许的地址，已停止操作。'); return ({PAGE_SCRIPT})({}, {}); }})()", json!(action), payload))
    }
}

impl Drop for Cdp {
    fn drop(&mut self) {
        if self.image_viewport.is_some() {
            // Restore manual browsing even after cancellation or a failed download.
            self.cancellation_directory = None;
            let _ = self.call("Emulation.clearDeviceMetricsOverride", json!({}));
        }
    }
}

fn browser_executable() -> Result<PathBuf, String> {
    if let Some(configured) = std::env::var_os("AIDY_EDGE_EXECUTABLE") {
        let path = PathBuf::from(configured);
        if path.is_file()
            && path
                .file_name()
                .is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case("msedge.exe"))
        {
            return Ok(path);
        }
        return Err("AIDY_EDGE_EXECUTABLE 必须指向有效的 Microsoft Edge（msedge.exe）。".to_owned());
    }
    let candidates = [
        std::env::var_os("PROGRAMFILES(X86)")
            .map(|base| PathBuf::from(base).join("Microsoft/Edge/Application/msedge.exe")),
        std::env::var_os("PROGRAMFILES")
            .map(|base| PathBuf::from(base).join("Microsoft/Edge/Application/msedge.exe")),
        std::env::var_os("LOCALAPPDATA")
            .map(|base| PathBuf::from(base).join("Microsoft/Edge/Application/msedge.exe")),
    ];
    candidates
        .into_iter()
        .flatten()
        .find(|path| path.is_file())
        .ok_or("未找到 Microsoft Edge，请安装 Edge 或设置 AIDY_EDGE_EXECUTABLE 路径。".to_owned())
}

fn browser_port(profile: &Path, client: &reqwest::blocking::Client) -> Option<u16> {
    let active = fs::read_to_string(profile.join("DevToolsActivePort")).ok()?;
    let mut lines = active.lines();
    let port = lines.next()?.parse::<u16>().ok()?;
    let browser_path = lines.next()?;
    let version: Value = client
        .get(format!("http://127.0.0.1:{port}/json/version"))
        .send()
        .ok()?
        .json()
        .ok()?;
    let url = reqwest::Url::parse(version["webSocketDebuggerUrl"].as_str()?).ok()?;
    (url.path() == browser_path).then_some(port)
}

fn browser_profile(url: &str, profile: &Path) -> Result<(reqwest::blocking::Client, u16), String> {
    fs::create_dir_all(&profile).map_err(|error| error.to_string())?;
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|error| error.to_string())?;
    if let Some(port) = browser_port(&profile, &client) {
        windows::attach(profile, port, &client)?;
        return Ok((client, port));
    }
    let _ = fs::remove_file(profile.join("DevToolsActivePort"));
    Command::new(browser_executable()?)
        .arg(format!("--user-data-dir={}", profile.display()))
        .args([
            "--remote-debugging-port=0",
            "--remote-debugging-address=127.0.0.1",
            "--no-first-run",
            "--no-default-browser-check",
            "--no-startup-window",
            "--keep-alive-for-test",
            "--window-position=-32000,-32000",
            "--window-size=1600,1000",
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
            "--disable-backgrounding-occluded-windows",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("无法启动豆包浏览器：{error}"))?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(20) {
        if let Some(port) = browser_port(&profile, &client) {
            windows::attach(profile, port, &client)?;
            new_tab(&client, port, url)?;
            return Ok((client, port));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    Err("豆包浏览器未就绪，请关闭豆包窗口后重试。".to_owned())
}

pub(crate) fn ensure_isolated_accounts(app: &AppHandle) -> Result<(), String> {
    let _guard = MIGRATION_LOCK.lock().map_err(|e| e.to_string())?;
    let settings = super::doubao_accounts::read(app)?;
    if settings.isolated_profiles {
        return pool::reconcile(app);
    }
    let legacy = settings.shared_profile_id.as_deref().unwrap_or("default");
    let profile = super::doubao_accounts::profile_path(app, legacy)?;
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|e| e.to_string())?;
    let identity = if let Some(port) = browser_port(&profile, &client) {
        with_fresh_account_page(&client, port, |page| {
            Ok(page.page("inspect", json!({}))?["accountIdentity"]
                .as_str()
                .map(str::to_owned))
        })
        .ok()
        .flatten()
    } else {
        None
    };
    super::doubao_accounts::update(app, |settings| {
        if !settings.isolated_profiles {
            super::doubao_accounts::migrate_isolated(settings, identity.as_deref());
        }
        Ok(())
    })?;
    pool::reconcile(app)
}

fn task_profile(app: &AppHandle, delivery: &Delivery) -> Result<PathBuf, String> {
    let settings = super::doubao_accounts::read(app)?;
    super::doubao_accounts::profile_path(app, task_profile_id(delivery, &settings))
}
fn task_profile_id<'a>(
    delivery: &'a Delivery,
    settings: &'a super::doubao_accounts::Accounts,
) -> &'a str {
    delivery
        .browser_profile_id
        .as_deref()
        .unwrap_or(settings.shared_profile_id.as_deref().unwrap_or("default"))
}
fn check_task_access(app: &AppHandle, directory: &Path, delivery: &Delivery) -> Result<(), String> {
    let settings = super::doubao_accounts::read(app)?;
    pool::check_access(app, directory, task_profile_id(delivery, &settings))
}
fn task_browser(
    app: &AppHandle,
    url: &str,
    delivery: &Delivery,
) -> Result<(reqwest::blocking::Client, u16), String> {
    browser_profile(url, &task_profile(app, delivery)?)
}
fn task_operation(directory: &Path) -> Result<std::sync::Arc<Mutex<()>>, String> {
    pool::operation(&directory.join("task-operation"))
}
fn profile_operation(
    app: &AppHandle,
    delivery: &Delivery,
) -> Result<std::sync::Arc<Mutex<()>>, String> {
    pool::operation(&task_profile(app, delivery)?)
}

pub(crate) fn open_original_target(app: &AppHandle, delivery: &Delivery) -> Result<(), String> {
    let id = delivery
        .target_id
        .as_deref()
        .ok_or("此任务尚未建立浏览器标签页。")?;
    let profile = task_profile(app, delivery)?;
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|e| e.to_string())?;
    // Temporary local_ conversations cannot be reopened by URL. Only reveal
    // the original live tab; never recreate it or send the task again.
    let port =
        browser_port(&profile, &client).ok_or("原账号浏览器已关闭，无法恢复临时任务页面。")?;
    let tabs: Vec<Value> = client
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .send()
        .and_then(|r| r.json())
        .map_err(|e| e.to_string())?;
    if !tabs.iter().any(|tab| original_task_target(tab, id)) {
        return Err("原任务标签页已关闭或已离开豆包，未打开其他对话。".to_owned());
    }
    windows::attach(&profile, port, &client)?;
    client
        .get(format!("http://127.0.0.1:{port}/json/activate/{id}"))
        .send()
        .map_err(|e| e.to_string())?;
    windows::show(&profile)
}
fn original_task_target(tab: &Value, id: &str) -> bool {
    tab["type"] == "page"
        && tab["id"].as_str() == Some(id)
        && tab["url"]
            .as_str()
            .is_some_and(|url| super::doubao_web::validated_web_url(url).is_ok())
}

pub(crate) fn open_login(
    app: &AppHandle,
    url: &str,
    target_id: Option<&str>,
    account_id: &str,
    delivery: Option<&Delivery>,
) -> Result<(), String> {
    // An explicit login/open request may show the homepage for an old temporary
    // binding, allowing the user to select the original recent conversation.
    // Automatic recovery never navigates to a temporary URL.
    let landing = reqwest::Url::parse(url)
        .ok()
        .filter(|url| url.path().starts_with("/chat/local_"))
        .map(|mut url| {
            url.set_path("/chat");
            url.set_query(None);
            url.set_fragment(None);
            url.to_string()
        });
    let url = landing.as_deref().unwrap_or(url);
    ensure_isolated_accounts(app)?;
    let profile = if let Some(delivery) = delivery {
        task_profile(app, delivery)?
    } else {
        super::doubao_accounts::profile(app, account_id)?
    };
    let lock = pool::operation(&profile)?;
    let guard = lock.try_lock().ok();
    let (client, port) = if guard.is_some() {
        browser_profile(url, &profile)?
    } else {
        // Displaying an existing tab is safe during submission. Never create
        // or navigate a page while another operation prepares this profile.
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(4))
            .build()
            .map_err(|e| e.to_string())?;
        let port = browser_port(&profile, &client).ok_or("账号浏览器正在启动，请稍后打开。")?;
        windows::attach(&profile, port, &client)?;
        (client, port)
    };
    let tabs: Vec<Value> = client
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .send()
        .and_then(|response| response.json())
        .map_err(|error| error.to_string())?;
    let allowed = |tab: &&Value| {
        tab["type"] == "page"
            && tab["url"]
                .as_str()
                .is_some_and(|value| super::doubao_web::validated_web_url(value).is_ok())
    };
    let same_page = |tab: &&Value| {
        tab["url"]
            .as_str()
            .is_some_and(|current| current == url || (homepage_url(current) && homepage_url(url)))
    };
    let tab = target_id
        .and_then(|id| {
            tabs.iter()
                .filter(allowed)
                .find(|tab| tab["id"].as_str() == Some(id) && same_page(tab))
        })
        .or_else(|| tabs.iter().filter(allowed).find(same_page));
    let tab = match tab.cloned() {
        Some(tab) => tab,
        None if guard.is_none() => return Err("此任务正在建立对话，请稍后打开。".to_owned()),
        None => new_tab(&client, port, url)?,
    };
    let id = tab["id"].as_str().ok_or("浏览器标签无效。")?;
    let settings = super::doubao_accounts::read(app)?;
    if delivery.is_none()
        && !settings
            .accounts
            .iter()
            .any(|account| account.id == account_id)
    {
        return Err("账号配置不存在。".to_owned());
    }
    // Opening a login window never switches identities behind running tasks.
    // A wrong login is reported by account verification, not silently replaced.
    client
        .get(format!("http://127.0.0.1:{port}/json/activate/{id}"))
        .send()
        .map_err(|error| error.to_string())?;
    windows::show(&profile)?;
    Ok(())
}

fn new_tab(client: &reqwest::blocking::Client, port: u16, url: &str) -> Result<Value, String> {
    let version: Value = client
        .get(format!("http://127.0.0.1:{port}/json/version"))
        .send()
        .and_then(|response| response.json())
        .map_err(|e| e.to_string())?;
    let mut cdp = Cdp::connect(
        version["webSocketDebuggerUrl"]
            .as_str()
            .ok_or("浏览器控制地址缺失。")?,
    )?;
    let target = cdp.call("Target.createTarget", json!({"url":url,"background":true}))?;
    let tabs: Vec<Value> = client
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .send()
        .and_then(|response| response.json())
        .map_err(|e| e.to_string())?;
    tabs.into_iter()
        .find(|tab| tab["id"] == target["targetId"])
        .ok_or("新建对话页尚未就绪。".to_owned())
}

pub(crate) fn attach_running_browsers(app: &AppHandle) -> Result<(), String> {
    let settings = super::doubao_accounts::read(app)?;
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(500))
        .build()
        .map_err(|e| e.to_string())?;
    let profiles = settings
        .accounts
        .iter()
        .map(|a| a.profile_id.as_deref().unwrap_or(&a.id))
        .chain(settings.shared_profile_id.as_deref());
    for profile in profiles {
        let path = super::doubao_accounts::profile_path(app, profile)?;
        if let Some(port) = browser_port(&path, &client) {
            windows::attach(&path, port, &client)?;
        }
    }
    Ok(())
}

fn empty_send_tab(tabs: &[Value], url: &str) -> Option<Value> {
    // Reuse the homepage opened for login/startup only when its composer is
    // empty. Never clear a user's draft or navigate an existing conversation.
    let candidates = tabs.iter().filter(|tab| {
        tab["type"] == "page"
            && tab["url"] != ACCOUNT_PAGE_URL
            && homepage_url(url)
            && tab["url"].as_str().is_some_and(homepage_url)
    });
    // Prefer the tab the user already prepared for video generation. Multiple
    // homepage tabs are common when each account was opened manually; picking
    // the first CDP entry can otherwise land on a normal chat tab and time out
    // while waiting for the video controls.
    let mut empty = Vec::new();
    for tab in candidates {
        let Some(ws) = tab["webSocketDebuggerUrl"].as_str() else {
            continue;
        };
        let Some(mut cdp) = Cdp::connect(ws).ok() else {
            continue;
        };
        let Ok(state) = cdp.page("inspect", json!({})) else {
            continue;
        };
        if state["text"] == ""
            && state["count"] == 0
            && state["userMessageCount"] == 0
            && (state["editor"] == true || state["login"] == true)
        {
            if state["videoModel"]
                .as_str()
                .is_some_and(|model| !model.trim().is_empty())
            {
                return Some(tab.clone());
            }
            empty.push(tab.clone());
        }
    }
    empty.into_iter().next().or_else(|| {
        // Keep the old behavior as a last resort for pages whose inspect
        // state is temporarily unavailable while they are loading.
        tabs.iter()
            .filter(|tab| {
                tab["type"] == "page"
                    && tab["url"] != ACCOUNT_PAGE_URL
                    && homepage_url(url)
                    && tab["url"].as_str().is_some_and(homepage_url)
            })
            .find_map(|tab| {
                let mut cdp = Cdp::connect(tab["webSocketDebuggerUrl"].as_str()?).ok()?;
                let state = cdp.page("inspect", json!({})).ok()?;
                (state["text"] == ""
                    && state["count"] == 0
                    && state["userMessageCount"] == 0
                    && (state["editor"] == true || state["login"] == true))
                    .then(|| tab.clone())
            })
    })
}

fn homepage_url(url: &str) -> bool {
    super::doubao_web::validated_web_url(url).is_ok()
        && reqwest::Url::parse(url)
            .ok()
            .is_some_and(|url| matches!(url.path(), "/" | "/chat" | "/chat/"))
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Delivery {
    pub status: String,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub account_name: Option<String>,
    #[serde(default)]
    pub account_identity: Option<String>,
    #[serde(default)]
    pub browser_profile_id: Option<String>,
    #[serde(default)]
    pub generation_observed: bool,
    #[serde(default)]
    pub quota_status: Option<String>,
    #[serde(default)]
    pub attempted_accounts: Vec<String>,
    #[serde(default)]
    pub quota_attempt_day: Option<String>,
    #[serde(default)]
    pub quota_stopped_at: Option<String>,
    #[serde(default)]
    pub account_attempts: Vec<AccountAttempt>,
    pub detail: String,
    pub target_id: Option<String>,
    #[serde(default)]
    pub recovery_target_id: Option<String>,
    pub conversation_url: Option<String>,
    pub sent_at: Option<String>,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub completed_at: Option<String>,
    #[serde(default)]
    pub failed_at: Option<String>,
    #[serde(default)]
    pub failure_code: Option<String>,
    #[serde(default)]
    pub generation_status: Option<String>,
    #[serde(default)]
    pub completion_evidence_version: Option<u8>,
    #[serde(default)]
    pub confirmation_attempted: bool,
    #[serde(default)]
    pub sent_prompt: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub reference_resend_attempted: bool,
    #[serde(default)]
    pub confirmation_reference_attempted: bool,
    #[serde(default)]
    pub failure_retry_attempted: bool,
    #[serde(default)]
    pub resend_policy_version: u8,
    #[serde(default)]
    pub resend_prompts: Vec<String>,
    #[serde(default)]
    pub resend_prompt: Option<String>,
    #[serde(default)]
    pub resend_previous_posted: Option<usize>,
    #[serde(default)]
    pub reference_count: Option<usize>,
    #[serde(default)]
    pub requested_duration: Option<f64>,
    #[serde(default)]
    pub selected_duration: Option<f64>,
    #[serde(default)]
    pub manual_resend_count: usize,
    #[serde(default)]
    pub manual_resend_at: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AccountAttempt {
    account_id: String,
    account_name: String,
    #[serde(default)]
    browser_profile_id: Option<String>,
    conversation_url: Option<String>,
    sent_at: Option<String>,
    reason: String,
}
fn account_id(delivery: &Delivery) -> &str {
    delivery.account_id.as_deref().unwrap_or("default")
}
fn first_received_at(delivery: &Delivery) -> Option<String> {
    delivery
        .account_attempts
        .iter()
        .filter_map(|attempt| attempt.sent_at.as_ref())
        .chain(delivery.sent_at.iter())
        .filter_map(|value| {
            chrono::DateTime::parse_from_rfc3339(value)
                .ok()
                .map(|date| (date, value))
        })
        .min_by_key(|(date, _)| *date)
        .map(|(_, value)| value.clone())
}
fn record_receipt_time(delivery: &mut Delivery) {
    delivery
        .sent_at
        .get_or_insert_with(|| Utc::now().to_rfc3339());
    if delivery.started_at.is_none() {
        delivery.started_at = first_received_at(delivery);
    }
}
fn record_generation_time(delivery: &mut Delivery, status: &str) {
    let previous = delivery.generation_status.as_deref();
    match status {
        "complete" => {
            if previous != Some("complete") {
                delivery.completed_at = Some(Utc::now().to_rfc3339());
            }
            delivery.failed_at = None;
        }
        "failed" => {
            if previous != Some("failed") {
                delivery.failed_at = Some(Utc::now().to_rfc3339());
            }
            delivery.completed_at = None;
        }
        _ => {
            delivery.failed_at = None;
            delivery.completed_at = None;
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq)]
enum MaterialResend {
    Confirmation,
    Failure,
    Manual,
}
fn migrate_resend_policy(delivery: &mut Delivery) {
    if let Some(prompt) = &delivery.resend_prompt {
        if !delivery.resend_prompts.contains(prompt) {
            delivery.resend_prompts.push(prompt.clone());
        }
    }
    if delivery.resend_policy_version >= 2 {
        return;
    }
    if delivery.reference_resend_attempted {
        match delivery.resend_prompt.as_deref() {
            Some(prompt) if Some(prompt) == delivery.sent_prompt.as_deref() => {
                delivery.failure_retry_attempted = true
            }
            Some(prompt)
                if prompt.starts_with("确认，按以下提示词和本次上传的参考图直接生成视频。") =>
            {
                delivery.confirmation_reference_attempted = true
            }
            // An incomplete legacy record cannot authorize an extra submission.
            _ => {
                delivery.confirmation_reference_attempted = true;
                delivery.failure_retry_attempted = true;
            }
        }
    }
    delivery.resend_policy_version = 2;
}
fn resend_received(delivery: &Delivery, state: &Value) -> bool {
    !delivery.reference_resend_attempted || state["resendAccepted"] == true
}
fn material_resend(delivery: &Delivery, state: &Value) -> Option<MaterialResend> {
    if state["taskMatched"] != true
        || state["replyComplete"] != true
        || state["quotaExhausted"] == true
        || state["generationStarted"] == true
        || state["generationComplete"] == true
        || delivery.generation_status.as_deref() == Some("complete")
        || !resend_received(delivery, state)
    {
        return None;
    }
    if state["retryRequested"] == true && !delivery.failure_retry_attempted {
        Some(MaterialResend::Failure)
    } else if state["confirmationRequested"] == true && !delivery.confirmation_reference_attempted {
        Some(MaterialResend::Confirmation)
    } else {
        None
    }
}
fn commit_material_resend(
    delivery: &mut Delivery,
    kind: MaterialResend,
    prompt: String,
    previous_posted: usize,
) {
    record_generation_time(delivery, "retrying");
    delivery.resend_policy_version = 2;
    delivery.reference_resend_attempted = true;
    match kind {
        MaterialResend::Confirmation => delivery.confirmation_reference_attempted = true,
        MaterialResend::Failure => delivery.failure_retry_attempted = true,
        MaterialResend::Manual => {
            delivery.manual_resend_count += 1;
            delivery.manual_resend_at = Some(Utc::now().to_rfc3339());
        }
    }
    if !delivery.resend_prompts.contains(&prompt) {
        delivery.resend_prompts.push(prompt.clone());
    }
    delivery.resend_prompt = Some(prompt);
    delivery.resend_previous_posted = Some(previous_posted);
    delivery.model = Some("Seedance 2.0 Fast".to_owned());
    delivery.generation_status = Some(
        if kind != MaterialResend::Confirmation {
            "retrying"
        } else {
            "confirming"
        }
        .to_owned(),
    );
    delivery.detail = if kind == MaterialResend::Manual {
        "正在原对话手动重发参考图和完整提示词，等待网页接收。"
    } else if kind == MaterialResend::Failure {
        "失败后自动重试中：正在原对话原样重发参考图和完整提示词。"
    } else {
        "正在原对话补发一次参考图和完整提示词，等待网页生成状态。"
    }
    .to_owned();
}
fn binding_path(directory: &Path, delivery: &Delivery) -> Result<PathBuf, String> {
    let id = account_id(delivery);
    if !super::doubao_accounts::valid_id(id) {
        return Err("任务绑定的豆包账号编号无效。".to_owned());
    }
    Ok(directory.join(if !delivery.account_attempts.is_empty() {
        format!("绑定对话-{id}-{}.json", delivery.account_attempts.len())
    } else if id == "default" {
        "绑定对话.json".to_owned()
    } else {
        format!("绑定对话-{id}.json")
    }))
}

fn pause_for_quota(delivery: &mut Delivery, paid: bool) {
    delivery.quota_status = Some("exhausted".to_owned());
    delivery.generation_status = Some("quota-exhausted".to_owned());
    delivery.quota_stopped_at = Some(Utc::now().to_rfc3339());
    delivery.detail = if paid {
        "网页要求消耗付费额度，已暂停，正在查找可用的备用账号。"
    } else {
        "免费额度不足，正在查找可用的备用账号。"
    }
    .to_owned();
}
fn quota_requires_switch(delivery: &Delivery, state: &Value) -> bool {
    state["taskMatched"] == true
        && (state["quotaExhausted"] == true || state["paidConfirmation"] == true)
        && state["generationStarted"] != true
        && state["generationComplete"] != true
        && !matches!(
            delivery.generation_status.as_deref(),
            Some("generating" | "complete")
        )
        && resend_received(delivery, state)
}
fn quota_attempts(delivery: &Delivery, settings: &super::doubao_accounts::Accounts) -> Vec<String> {
    if delivery.quota_attempt_day.as_deref() != Some(super::doubao_accounts::today().as_str()) {
        return vec![];
    }
    delivery
        .attempted_accounts
        .iter()
        .filter(|id| {
            !settings.accounts.iter().any(|account| {
                &account.id == *id
                    && account.quota_status == "available"
                    && account.exhausted_on.is_none()
                    && account
                        .checked_at
                        .as_ref()
                        .zip(delivery.quota_stopped_at.as_ref())
                        .is_some_and(|(checked, stopped)| checked > stopped)
            })
        })
        .cloned()
        .collect()
}
fn record_quota_stop(
    app: &AppHandle,
    directory: &Path,
    delivery: &mut Delivery,
    paid: bool,
) -> Result<(), String> {
    pause_for_quota(delivery, paid);
    let id = account_id(delivery).to_owned();
    if !delivery.attempted_accounts.contains(&id) {
        delivery.attempted_accounts.push(id);
    }
    delivery
        .quota_attempt_day
        .get_or_insert_with(super::doubao_accounts::today);
    super::doubao_accounts::exhausted(app, account_id(delivery))?;
    write_delivery(directory, delivery)
}
fn select_account(delivery: &mut Delivery, account: &super::doubao_accounts::Account) {
    delivery.account_id = Some(account.id.clone());
    delivery.account_name = Some(account.name.clone());
    delivery.account_identity = account.identity.clone();
    delivery.browser_profile_id = Some(
        account
            .profile_id
            .clone()
            .unwrap_or_else(|| account.id.clone()),
    );
    if !delivery.attempted_accounts.contains(&account.id) {
        delivery.attempted_accounts.push(account.id.clone());
    }
    delivery.quota_attempt_day = Some(super::doubao_accounts::today());
}
fn fail_account_task(delivery: &mut Delivery, code: &str, detail: String) {
    record_generation_time(delivery, "failed");
    delivery.status = "failed".to_owned();
    delivery.generation_status = Some("failed".to_owned());
    delivery.failure_code = Some(code.to_owned());
    delivery.detail = detail;
}

fn fail_unavailable_accounts(delivery: &mut Delivery, settings: &super::doubao_accounts::Accounts) {
    let accounts: Vec<_> = settings
        .accounts
        .iter()
        .filter(|account| !account.deleted && account.enabled && account.login_verified)
        .map(|account| account.name.as_str())
        .collect();
    if accounts.is_empty() {
        fail_account_task(
            delivery,
            "no-available-account",
            pool::unavailable_message(settings, "video"),
        );
    } else {
        let reason = if settings.auto_switch {
            format!("所有可用账号的免费额度均不足（{}）", accounts.join("、"))
        } else {
            format!(
                "当前账号免费额度不足（{}），自动切换账号已关闭",
                delivery.account_name.as_deref().unwrap_or(accounts[0])
            )
        };
        fail_account_task(delivery, "quota-exhausted", format!("未发送：{reason}。额度恢复或登录并启用新账号后可手动重试；提示词、参考图和账号尝试记录已保留。"));
    }
}

fn retryable_account_failure(delivery: &Delivery) -> bool {
    delivery.status == "failed"
        && matches!(
            delivery.failure_code.as_deref(),
            Some("quota-exhausted" | "no-available-account" | "accounts-busy")
        )
}
fn retry_candidates(
    delivery: &Delivery,
    settings: &super::doubao_accounts::Accounts,
) -> Vec<super::doubao_accounts::Account> {
    let mut candidates: Vec<_> = settings
        .accounts
        .iter()
        .filter(|a| !a.deleted && a.enabled && a.login_verified)
        .cloned()
        .collect();
    if !settings.auto_switch {
        // A busy/unavailable first attempt may not have selected an account.
        let selected = delivery
            .account_id
            .clone()
            .or_else(|| candidates.first().map(|a| a.id.clone()));
        candidates.retain(|a| Some(&a.id) == selected.as_ref());
    }
    let attempted = quota_attempts(delivery, settings);
    candidates.retain(|a| {
        !attempted.contains(&a.id)
            && a.exhausted_on.as_deref() != Some(super::doubao_accounts::today().as_str())
    });
    candidates
}
fn finish_legacy_quota_wait(delivery: &mut Delivery) {
    let stopped_at = delivery.quota_stopped_at.clone();
    fail_account_task(delivery, "quota-exhausted", "生成失败：此前免费额度不足，任务已结束等待。额度恢复或登录并启用新账号后可手动重试；提示词、参考图和账号尝试记录已保留。".to_owned());
    if stopped_at.is_some() {
        delivery.failed_at = stopped_at;
    }
}
fn move_to_account(delivery: &mut Delivery, account: &super::doubao_accounts::Account) {
    let attempt = AccountAttempt {
        account_id: account_id(delivery).to_owned(),
        account_name: delivery
            .account_name
            .clone()
            .unwrap_or_else(|| "原豆包账号".to_owned()),
        conversation_url: delivery.conversation_url.clone(),
        browser_profile_id: delivery.browser_profile_id.clone(),
        sent_at: delivery.sent_at.clone(),
        reason: delivery.detail.clone(),
    };
    let mut history = delivery.account_attempts.clone();
    history.push(attempt);
    *delivery = Delivery {
        status: "pending".to_owned(),
        detail: format!("正在切换到账号 {}，重新核验免费额度。", account.name),
        attempted_accounts: delivery.attempted_accounts.clone(),
        account_attempts: history,
        sent_prompt: delivery.sent_prompt.clone(),
        started_at: delivery
            .started_at
            .clone()
            .or_else(|| first_received_at(delivery)),
        requested_duration: delivery.requested_duration,
        reference_count: delivery.reference_count,
        ..Default::default()
    };
    select_account(delivery, account);
}
fn continue_after_quota(
    app: &AppHandle,
    directory: &Path,
    delivery: &mut Delivery,
    url: &str,
) -> Result<(), String> {
    let _running = pool::RunningTask::new(directory)?;
    if delivery.manual_resend_count > 0 && delivery.generation_status.as_deref() == Some("quota-exhausted") {
        finish_legacy_quota_wait(delivery);
        delivery.detail = "原账号免费额度不足，原对话重发已停止；未切换账号或创建新对话。".to_owned();
        write_delivery(directory, delivery)?;
        return pool::release(app, directory);
    }
    while delivery.generation_status.as_deref() == Some("quota-exhausted") {
        let settings = super::doubao_accounts::read(app)?;
        delivery.attempted_accounts = quota_attempts(delivery, &settings);
        let candidates = retry_candidates(delivery, &settings);
        if candidates.is_empty() {
            fail_unavailable_accounts(delivery, &settings);
            break;
        }
        let Some(next) = pool::reserve(app, directory, "video", &candidates)? else {
            fail_account_task(
                delivery,
                "accounts-busy",
                pool::busy_message(app, directory, &candidates)?,
            );
            break;
        };
        move_to_account(delivery, &next);
        write_delivery(directory, delivery)?; // Persist ownership before any new upload or submission.
        progress(app, directory, &delivery.detail);
        let count = delivery
            .reference_count
            .ok_or("缺少任务参考图数量，未切换发送。")?;
        if let Err(error) = send_impl(app, directory, url, count, delivery, false) {
            if error.contains("需要付费确认") {
                record_quota_stop(app, directory, delivery, true)?;
            } else {
                delivery.status = if delivery.status == "sending" {
                    "uncertain"
                } else if delivery.status == "sent" {
                    "sent"
                } else {
                    "failed"
                }
                .to_owned();
                if delivery.status == "failed" {
                    record_generation_time(delivery, "failed");
                    delivery.generation_status = Some("failed".to_owned());
                    delivery.failure_code = Some("account-switch-failed".to_owned());
                }
                delivery.detail = format!("账号切换或发送失败：{error}");
                break;
            }
        }
        if delivery.status == "needs-login" {
            super::doubao_accounts::update(app, |current| {
                if let Some(account) = current
                    .accounts
                    .iter_mut()
                    .find(|account| account.id == account_id(delivery))
                {
                    account.login_verified = false;
                }
                Ok(())
            })?;
            let id = account_id(delivery).to_owned();
            delivery
                .attempted_accounts
                .retain(|attempted| attempted != &id);
            delivery.generation_status = Some("quota-exhausted".to_owned());
        }
    }
    write_delivery(directory, delivery)?;
    if delivery.status == "failed" {
        pool::release(app, directory)?;
    }
    progress(app, directory, &delivery.detail);
    Ok(())
}

fn account_menu(cdp: &mut Cdp) -> Result<Vec<Value>, String> {
    cdp.page("openAccountMenu", json!({}))?;
    let start = Instant::now();
    loop {
        let rows = cdp.page("accountMenu", json!({}))?;
        if let Some(rows) = rows.as_array().filter(|rows| !rows.is_empty()) {
            return Ok(rows.clone());
        }
        if start.elapsed() > Duration::from_secs(5) {
            return Err("豆包已登录账号列表尚未就绪。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Only inspect browsers already open. Never launch or switch another account.
pub(crate) fn refresh_open_account_states(app: &AppHandle) -> Result<(), String> {
    ensure_isolated_accounts(app)?;
    let settings = super::doubao_accounts::read(app)?;
    for account in settings.accounts.iter().filter(|a| !a.deleted) {
        let _ = inspect_open_account(app, &account.id, false);
    }
    Ok(())
}

fn wait_for_account_page(cdp: &mut Cdp) -> Result<Value, String> {
    let start = Instant::now();
    loop {
        if let Ok(state) = cdp.page("inspect", json!({})) {
            if state["login"] == true
                || (state["editor"] == true && state["accountIdentity"].is_string())
            {
                return Ok(state);
            }
        }
        if start.elapsed() > Duration::from_secs(15) {
            return Err("豆包账号页面尚未就绪，请稍后重试。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

// Reuse one app-owned background page and refresh only that page to read the
// shared session afresh. Task polling must never create/close a tab each time.
fn with_fresh_account_page<T>(
    client: &reqwest::blocking::Client,
    port: u16,
    action: impl FnOnce(&mut Cdp) -> Result<T, String>,
) -> Result<T, String> {
    let version: Value = client
        .get(format!("http://127.0.0.1:{port}/json/version"))
        .send()
        .and_then(|response| response.json())
        .map_err(|error| error.to_string())?;
    let browser_endpoint = version["webSocketDebuggerUrl"]
        .as_str()
        .ok_or("浏览器控制地址无效。")?;
    let tabs: Vec<Value> = client
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .send()
        .and_then(|response| response.json())
        .map_err(|error| error.to_string())?;
    let cached_id = ACCOUNT_VERIFICATION_TABS
        .lock()
        .map_err(|error| error.to_string())?
        .get(browser_endpoint)
        .cloned();
    // The URL marker lets an app restart recover its own page without claiming
    // a user's homepage, conversation or unsent draft.
    let existing = cached_id
        .as_deref()
        .and_then(|id| tabs.iter().find(|tab| tab["id"] == id))
        .or_else(|| {
            tabs.iter()
                .find(|tab| tab["type"] == "page" && tab["url"] == ACCOUNT_PAGE_URL)
        });
    let (id, reused) = if let Some(tab) = existing {
        (
            tab["id"]
                .as_str()
                .ok_or("账号核验标签页编号无效。")?
                .to_owned(),
            true,
        )
    } else {
        let mut controller = Cdp::connect(browser_endpoint)?;
        let created = controller.call(
            "Target.createTarget",
            json!({"url":ACCOUNT_PAGE_URL,"background":true}),
        )?;
        (
            created["targetId"]
                .as_str()
                .ok_or("无法打开豆包账号核验页。")?
                .to_owned(),
            false,
        )
    };
    // Store before waiting so a slow or failed load reuses the same page.
    ACCOUNT_VERIFICATION_TABS
        .lock()
        .map_err(|error| error.to_string())?
        .insert(browser_endpoint.to_owned(), id.clone());
    {
        let start = Instant::now();
        let tab = loop {
            let tabs: Vec<Value> = client
                .get(format!("http://127.0.0.1:{port}/json/list"))
                .send()
                .and_then(|response| response.json())
                .map_err(|error| error.to_string())?;
            if let Some(tab) = tabs
                .into_iter()
                .find(|tab| tab["id"] == id && tab["webSocketDebuggerUrl"].is_string())
            {
                break tab;
            }
            if start.elapsed() > Duration::from_secs(10) {
                return Err("豆包账号核验页尚未就绪。".to_owned());
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        let mut cdp = Cdp::connect(
            tab["webSocketDebuggerUrl"]
                .as_str()
                .ok_or("账号标签页无效。")?,
        )?;
        let state = wait_for_account_page(&mut cdp)?;
        let current_url = state["url"].as_str().ok_or("无法核验账号页面地址。")?;
        if !homepage_url(current_url) {
            return Err(
                "账号核验页已进入其他对话，请保留任务页面并关闭账号核验页后重试。".to_owned(),
            );
        }
        if reused {
            // Refresh the dedicated page rather than trusting an old rendered
            // nickname after an account switch in another browser tab.
            reload_task_tab(&mut cdp, Some(current_url), Duration::from_secs(15))?;
        }
        action(&mut cdp)
    }
}

fn ensure_task_identity(cdp: &mut Cdp, delivery: &Delivery) -> Result<bool, String> {
    if delivery.browser_profile_id.is_none() {
        return switch_logged_account(cdp, delivery.account_identity.as_deref());
    }
    let state = wait_for_account_page(cdp)?;
    if state["login"] == true {
        return Err("此账号的独立浏览器登录已失效，请重新登录。".to_owned());
    }
    if delivery
        .account_identity
        .as_deref()
        .is_some_and(|expected| state["accountIdentity"] != expected)
    {
        return Err("当前账号与任务绑定账号不同，请在此独立浏览器登录正确账号后继续；不会自动切换或重复提交。".to_owned());
    }
    Ok(false)
}

fn switch_logged_account(cdp: &mut Cdp, identity: Option<&str>) -> Result<bool, String> {
    let Some(identity) = identity else {
        return Ok(false);
    };
    let state = wait_for_account_page(cdp)?;
    if state["accountIdentity"] == identity {
        return Ok(false);
    }
    if state["login"] == true {
        return Err("备用账号登录已失效，请重新登录。".to_owned());
    }
    account_menu(cdp)?;
    cdp.page("selectAccount", json!({"identity":identity}))?;
    let start = Instant::now();
    loop {
        if let Ok(state) = cdp.page("inspect", json!({})) {
            if state["accountIdentity"] == identity
                && state["editor"] == true
                && state["login"] != true
            {
                return Ok(true);
            }
        }
        if start.elapsed() > Duration::from_secs(30) {
            return Err("切换豆包账号后未能核验登录状态，未发送。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

pub(crate) fn read_delivery(directory: &Path) -> Result<Delivery, String> {
    let path = directory.join("发送记录.json");
    if !path.exists() {
        return Ok(Delivery {
            status: "pending".to_owned(),
            ..Default::default()
        });
    }
    let mut delivery: Delivery =
        serde_json::from_slice(&fs::read(path).map_err(|error| error.to_string())?)
            .map_err(|error| format!("无法读取发送记录：{error}"))?;
    migrate_resend_policy(&mut delivery);
    if delivery.started_at.is_none() {
        delivery.started_at = first_received_at(&delivery);
    }
    let binding = binding_path(directory, &delivery)?;
    if binding.exists() {
        let value: Value =
            serde_json::from_slice(&fs::read(binding).map_err(|error| error.to_string())?)
                .map_err(|error| format!("无法读取对话绑定：{error}"))?;
        let url = value["conversationUrl"].as_str().ok_or("对话绑定无效。")?;
        super::doubao_web::validated_web_url(url)?;
        if durable_conversation_url(url) && delivery.conversation_url.as_deref() != Some(url) {
            delivery.conversation_url = Some(url.to_owned());
            delivery.target_id = None;
        }
    }
    if ![
        "pending",
        "needs-login",
        "sending",
        "sent",
        "failed",
        "uncertain",
        "cancelled",
    ]
    .contains(&delivery.status.as_str())
    {
        return Err("发送记录状态无效，请先在网页核对该任务。".to_owned());
    }
    Ok(delivery)
}

fn write_delivery(directory: &Path, delivery: &Delivery) -> Result<(), String> {
    if delivery.status == "sent" {
        if let Some(url) = delivery.conversation_url.as_deref() {
            if !durable_conversation_url(url) {
                return super::project_storage::atomic_write(
                    &directory.join("发送记录.json"),
                    &serde_json::to_vec_pretty(delivery).map_err(|error| error.to_string())?,
                )
                .map_err(|error| error.to_string());
            }
            let binding = binding_path(directory, delivery)?;
            if binding.exists() {
                let value: Value =
                    serde_json::from_slice(&fs::read(&binding).map_err(|error| error.to_string())?)
                        .map_err(|error| error.to_string())?;
                if value["conversationUrl"].as_str() != Some(url) {
                    if value["conversationUrl"]
                        .as_str()
                        .is_some_and(durable_conversation_url)
                    {
                        return Err("任务对话已绑定，不能改为其他对话。".to_owned());
                    }
                    // Migrate only legacy temporary bindings after receipt verification.
                    fs::write(
                        &binding,
                        serde_json::to_vec_pretty(
                            &json!({"conversationUrl":url,"sentAt":delivery.sent_at}),
                        )
                        .map_err(|error| error.to_string())?,
                    )
                    .map_err(|error| error.to_string())?;
                }
            } else {
                fs::write(
                    binding,
                    serde_json::to_vec_pretty(
                        &json!({"conversationUrl":url,"sentAt":delivery.sent_at}),
                    )
                    .map_err(|error| error.to_string())?,
                )
                .map_err(|error| error.to_string())?;
            }
        }
    }
    super::project_storage::atomic_write(
        &directory.join("发送记录.json"),
        &serde_json::to_vec_pretty(delivery).map_err(|error| error.to_string())?,
    )
    .map_err(|error| format!("无法保存发送状态，操作已停止：{error}"))
}

fn accept_conversation_url(delivery: &mut Delivery, url: &str) -> Result<(), String> {
    super::doubao_web::validated_web_url(url)?;
    if !durable_conversation_url(url) {
        return Err("豆包尚未返回正式对话地址，等待网页保存；不会重复发送。".to_owned());
    }
    if delivery
        .conversation_url
        .as_deref()
        .is_some_and(|saved| durable_conversation_url(saved) && saved != url)
    {
        return Err("标签页已切换到其他对话，已停止检查；请打开此任务原对话。".to_owned());
    }
    delivery.conversation_url = Some(url.to_owned());
    Ok(())
}

fn durable_conversation_url(url: &str) -> bool {
    if super::doubao_web::validated_web_url(url).is_err() {
        return false;
    }
    reqwest::Url::parse(url).ok().is_some_and(|url| {
        url.path()
            .strip_prefix("/chat/")
            .is_some_and(|id| !id.is_empty() && !id.starts_with("local_") && !id.contains('/'))
    })
}

fn verified_payload(directory: &Path, delivery: &Delivery) -> Result<Value, String> {
    let raw =
        fs::read_to_string(directory.join("提示词.txt")).map_err(|error| error.to_string())?;
    Ok(
        json!({"prompt":delivery.sent_prompt.clone().unwrap_or_else(|| video_message(&raw)),
        "alternatePrompts":[raw.clone(),format!("请根据以下提示词和参考图生成视频。\n\n{raw}")],"confirmation":CONFIRMATION,
        "resendPrompt":delivery.resend_prompt,"resendPreviousPosted":delivery.resend_previous_posted}),
    )
}

// Only legacy provisional bindings can be promoted by a unique verified receipt.
// A durable binding is never searched by prompt or replaced.
fn repair_provisional_binding(
    client: &reqwest::blocking::Client,
    port: u16,
    directory: &Path,
    delivery: &mut Delivery,
) -> Result<(), String> {
    if !delivery
        .conversation_url
        .as_deref()
        .is_some_and(|url| !durable_conversation_url(url))
    {
        return Ok(());
    }
    let payload = verified_payload(directory, delivery)?;
    let tabs: Vec<Value> = client
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .send()
        .and_then(|response| response.json())
        .map_err(|error| error.to_string())?;
    let mut matches = Vec::new();
    for tab in tabs.iter().filter(|tab| {
        tab["type"] == "page" && tab["url"].as_str().is_some_and(durable_conversation_url)
    }) {
        let Some(endpoint) = tab["webSocketDebuggerUrl"].as_str() else {
            continue;
        };
        let Ok(mut cdp) = Cdp::connect(endpoint) else {
            continue;
        };
        let mut checked = payload.clone();
        checked["expectedConversationUrl"] = tab["url"].clone();
        let Ok(state) = cdp.page("verify", checked) else {
            continue;
        };
        if state["url"] == tab["url"]
            && state["taskMatched"] == true
            && state["accepted"] == true
            && state["login"] != true
            && delivery
                .reference_count
                .is_some_and(|count| state["matchedReferenceCount"].as_u64() == Some(count as u64))
        {
            matches.push(tab.clone());
        }
    }
    if matches.len() != 1 {
        return Err("旧任务仅保存了临时地址，尚未找到唯一匹配的正式对话；不会打开新标签页或重发。请打开原对话后再检查。".to_owned());
    }
    let tab = &matches[0];
    accept_conversation_url(delivery, tab["url"].as_str().ok_or("对话地址无效。")?)?;
    delivery.target_id = tab["id"].as_str().map(str::to_owned);
    write_delivery(directory, delivery)
}

fn reusable_restore_tab<'a>(
    tabs: &'a [Value],
    id: Option<&str>,
    expected: &str,
) -> Option<&'a Value> {
    tabs.iter().find(|tab| {
        tab["type"] == "page"
            && tab["id"].as_str() == id
            && tab["url"].as_str().is_some_and(|url| {
                url == expected
                    || url == "about:blank"
                    || matches!(
                        url,
                        "https://www.doubao.com/chat"
                            | "https://www.doubao.com/chat/"
                            | "https://doubao.com/chat"
                            | "https://doubao.com/chat/"
                    )
            })
    })
}

fn task_tab<'a>(tabs: &'a [Value], delivery: &Delivery) -> Option<&'a Value> {
    let matches = |tab: &&Value| {
        tab["type"] == "page"
            && tab["url"].as_str().is_some_and(|url| {
                super::doubao_web::validated_web_url(url).is_ok()
                    && delivery
                        .conversation_url
                        .as_deref()
                        .is_none_or(|saved| saved == url)
            })
    };
    tabs.iter()
        .filter(matches)
        .find(|tab| {
            delivery
                .target_id
                .as_deref()
                .is_some_and(|id| tab["id"].as_str() == Some(id))
        })
        .or_else(|| {
            tabs.iter().filter(matches).find(|tab| {
                delivery
                    .conversation_url
                    .as_deref()
                    .is_some_and(|url| tab["url"].as_str() == Some(url))
            })
        })
}

// Restore only the immutable conversation, leaving the user's current tab and
// focus alone. Target.createTarget supports background tabs; /json/new does not.
fn connect_task_tab(
    client: &reqwest::blocking::Client,
    port: u16,
    delivery: &mut Delivery,
    directory: Option<&Path>,
) -> Result<Cdp, String> {
    connect_task_tab_with_timeout(client, port, delivery, directory, Duration::from_secs(30))
}

fn connect_task_tab_with_timeout(
    client: &reqwest::blocking::Client,
    port: u16,
    delivery: &mut Delivery,
    directory: Option<&Path>,
    ready_timeout: Duration,
) -> Result<Cdp, String> {
    if delivery.conversation_url.is_none() {
        return Err("尚未记录本任务的原对话，无法自动恢复；请核对发送结果。".to_owned());
    }
    if delivery
        .conversation_url
        .as_deref()
        .is_some_and(|url| !durable_conversation_url(url))
    {
        return Err("旧任务保存的是临时对话地址，需先核验正式对话；不会打开空白页。".to_owned());
    }
    let session_switched = if delivery.account_identity.is_some() {
        with_fresh_account_page(client, port, |cdp| ensure_task_identity(cdp, delivery))?
    } else {
        false
    };
    let tabs: Vec<Value> = client
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .send()
        .and_then(|response| response.json())
        .map_err(|error| error.to_string())?;
    let restore_key = format!(
        "{port}:{}",
        delivery.conversation_url.as_deref().unwrap_or_default()
    );
    let cached_id = RESTORING_TABS
        .lock()
        .map_err(|error| error.to_string())?
        .get(&restore_key)
        .cloned()
        .or_else(|| delivery.recovery_target_id.clone());
    let (tab, restored) = if let Some(tab) = task_tab(&tabs, delivery) {
        (tab.clone(), false)
    } else if let Some(tab) = reusable_restore_tab(
        &tabs,
        cached_id.as_deref(),
        delivery.conversation_url.as_deref().unwrap_or_default(),
    ) {
        (tab.clone(), true)
    } else {
        let url = delivery
            .conversation_url
            .as_deref()
            .ok_or("尚未记录本任务的原对话，无法自动恢复；请核对发送结果。")?;
        super::doubao_web::validated_web_url(url)?;
        if !durable_conversation_url(url) {
            return Err(
                "旧任务保存的是临时对话地址，需先核验正式对话；不会打开空白页。".to_owned(),
            );
        }
        let version: Value = client
            .get(format!("http://127.0.0.1:{port}/json/version"))
            .send()
            .and_then(|response| response.json())
            .map_err(|error| error.to_string())?;
        let mut controller = Cdp::connect(
            version["webSocketDebuggerUrl"]
                .as_str()
                .ok_or("浏览器控制地址无效。")?,
        )?;
        let target =
            controller.call("Target.createTarget", json!({"url":url,"background":true}))?;
        let id = target["targetId"]
            .as_str()
            .ok_or("无法恢复豆包任务标签页。")?;
        RESTORING_TABS
            .lock()
            .map_err(|error| error.to_string())?
            .insert(restore_key, id.to_owned());
        delivery.recovery_target_id = Some(id.to_owned());
        if let Some(directory) = directory {
            write_delivery(directory, delivery)?;
        }
        let start = Instant::now();
        let tab = loop {
            let tabs: Vec<Value> = client
                .get(format!("http://127.0.0.1:{port}/json/list"))
                .send()
                .and_then(|response| response.json())
                .map_err(|error| error.to_string())?;
            if let Some(tab) = tabs.into_iter().find(|tab| {
                tab["id"].as_str() == Some(id) && tab["webSocketDebuggerUrl"].is_string()
            }) {
                break tab;
            }
            if start.elapsed() > Duration::from_secs(10) {
                return Err("原对话标签页尚未就绪，将在下次检查时继续。".to_owned());
            }
            std::thread::sleep(Duration::from_millis(200));
        };
        (tab, true)
    };
    let mut cdp = Cdp::connect(tab["webSocketDebuggerUrl"].as_str().ok_or("标签页无效。")?)?;
    cdp.cancellation_directory = directory.map(Path::to_path_buf);
    if restored {
        let start = Instant::now();
        loop {
            if cdp
                .evaluate("location.href".to_owned())
                .ok()
                .and_then(|value| value.as_str().map(str::to_owned))
                == delivery.conversation_url
            {
                let state = cdp.page("inspect", json!({}))?;
                if state["login"] == true || state["editor"] == true {
                    break;
                }
            }
            if start.elapsed() > ready_timeout {
                return Err("原对话仍在加载，将在下次检查时继续。".to_owned());
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    delivery.target_id = tab["id"].as_str().map(str::to_owned);
    if let Some(expected) = delivery.account_identity.clone() {
        let mut state = cdp.page("inspect", json!({}))?;
        // Old tabs may still render their previous account after the shared
        // session changes. Refresh only the app-owned original conversation.
        if !restored && (session_switched || state["accountIdentity"] != expected) {
            state = reload_task_tab(
                &mut cdp,
                delivery.conversation_url.as_deref(),
                ready_timeout,
            )?;
        }
        if state["accountIdentity"] != expected || state["login"] == true {
            return Err("未能核验任务绑定的豆包账号，请检查对应账号浏览器后继续。".to_owned());
        }
    }
    cdp.expected_conversation_url = delivery.conversation_url.clone();
    cdp.expected_account_identity = delivery.account_identity.clone();
    Ok(cdp)
}

fn reload_task_tab(
    cdp: &mut Cdp,
    expected_url: Option<&str>,
    ready_timeout: Duration,
) -> Result<Value, String> {
    let expected_url = expected_url.ok_or("尚未记录本任务的原对话，无法核验账号。")?;
    let state = cdp.page("inspect", json!({}))?;
    if state["text"].as_str().is_some_and(|text| !text.is_empty())
        || state["count"].as_u64().unwrap_or(0) > 0
    {
        return Err(
            "原对话有尚未发送的文字或参考图，请处理草稿后继续；未刷新该标签页。".to_owned(),
        );
    }
    cdp.evaluate("globalThis.__aidyAccountRefreshPending = true".to_owned())?;
    cdp.call("Page.reload", json!({"ignoreCache":true}))?;
    let start = Instant::now();
    loop {
        if cdp
            .evaluate("Boolean(globalThis.__aidyAccountRefreshPending)".to_owned())
            .ok()
            == Some(json!(false))
            && cdp
                .evaluate("location.href".to_owned())
                .ok()
                .and_then(|value| value.as_str().map(str::to_owned))
                .as_deref()
                == Some(expected_url)
        {
            if let Ok(state) = cdp.page("inspect", json!({})) {
                if state["login"] == true
                    || (state["editor"] == true && state["accountIdentity"].is_string())
                {
                    return Ok(state);
                }
            }
        }
        if start.elapsed() > ready_timeout {
            return Err("原对话刷新后仍未能核验豆包账号，将在下次检查时继续。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

fn task_page(
    app: &AppHandle,
    directory: &Path,
    cdp: &mut Cdp,
    delivery: &mut Delivery,
    action: &str,
    mut payload: Value,
) -> Result<Value, String> {
    stop::check(directory)?;
    payload["priorResendPrompts"] = json!(delivery.resend_prompts);
    let result = cdp.page(action, payload.clone());
    if result.is_ok() || delivery.conversation_url.is_none() {
        return result;
    }
    // A website error inside the correct conversation must not cause retries.
    if cdp
        .evaluate("location.href".to_owned())
        .ok()
        .and_then(|value| value.as_str().map(str::to_owned))
        == delivery.conversation_url
    {
        return result;
    }
    let profile = task_profile(app, delivery)?;
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|error| error.to_string())?;
    let port = browser_port(&profile, &client).ok_or("豆包浏览器已关闭，重新打开后任务将继续。")?;
    progress(app, directory, "正在后台恢复本任务的豆包原对话…");
    *cdp = connect_task_tab(&client, port, delivery, Some(directory))?;
    write_delivery(directory, delivery)?;
    cdp.page(action, payload)
}

fn progress(app: &AppHandle, directory: &Path, stage: &str) {
    let _ = app.emit("doubao-task-progress", json!({ "taskId": directory.file_name().and_then(|value| value.to_str()).unwrap_or_default(), "stage": stage }));
}

fn saved_images(directory: &Path) -> Result<Vec<String>, String> {
    let mut files = Vec::new();
    for entry in fs::read_dir(directory).map_err(|error| error.to_string())? {
        let path = entry.map_err(|error| error.to_string())?.path();
        if path.is_dir() {
            for image in fs::read_dir(path).map_err(|error| error.to_string())? {
                let image = image.map_err(|error| error.to_string())?.path();
                if image.is_file()
                    && image
                        .extension()
                        .and_then(|ext| ext.to_str())
                        .is_some_and(|ext| ["png", "jpg", "jpeg", "webp", "mp4"].contains(&ext))
                {
                    files.push(image.to_string_lossy().into_owned());
                }
            }
        }
    }
    files.sort();
    Ok(files)
}

// Manual resend is bound to the original account and conversation. A missing
// durable URL can use only the recorded original tab, never a new conversation.
fn connect_manual_resend_tab(
    client: &reqwest::blocking::Client,
    port: u16,
    delivery: &mut Delivery,
    directory: &Path,
) -> Result<Cdp, String> {
    if delivery
        .conversation_url
        .as_deref()
        .is_some_and(durable_conversation_url)
    {
        return connect_task_tab(client, port, delivery, Some(directory));
    }
    let id = delivery
        .target_id
        .as_deref()
        .ok_or("未保存原对话地址或原任务页面，无法在原对话重发；请手动核对。")?;
    let tabs: Vec<Value> = client
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .send()
        .and_then(|response| response.json())
        .map_err(|e| e.to_string())?;
    let tab = tabs
        .iter()
        .find(|tab| original_task_target(tab, id))
        .ok_or("原任务页面已关闭或离开豆包，且没有保存原对话地址；无法在原对话重发。")?;
    let mut cdp = Cdp::connect(
        tab["webSocketDebuggerUrl"]
            .as_str()
            .ok_or("无法连接原任务页面。")?,
    )?;
    cdp.cancellation_directory = Some(directory.to_owned());
    cdp.expected_conversation_url = tab["url"].as_str().map(str::to_owned);
    cdp.expected_account_identity = delivery.account_identity.clone();
    Ok(cdp)
}

pub(crate) fn resend_task(
    app: &AppHandle,
    directory: &Path,
    reference_count: usize,
    requested_duration: Option<f64>,
) -> Result<Delivery, String> {
    ensure_isolated_accounts(app)?;
    let task_lock = task_operation(directory)?;
    let _guard = task_lock
        .try_lock()
        .map_err(|_| "原任务正在处理，请稍后重发。".to_owned())?;
    let _running = pool::RunningTask::new(directory)?;
    let mut delivery = read_delivery(directory)?;
    let interrupted_manual_resend = delivery.manual_resend_count > 0
        && delivery.status == "uncertain"
        && delivery.generation_status.as_deref() == Some("retrying");
    if matches!(
        delivery.generation_status.as_deref(),
        Some("generating" | "complete" | "confirming" | "retrying")
    ) && !interrupted_manual_resend
    {
        return Err("原任务正在生成或已生成，请先检查原对话。".to_owned());
    }
    check_task_access(app, directory, &delivery)?;
    let profile_lock = profile_operation(app, &delivery)?;
    let _profile_guard = profile_lock.lock().map_err(|e| e.to_string())?;
    let files = saved_images(directory)?;
    if files.len() != reference_count {
        return Err("原任务参考图缺失或数量不符，未重新发送；请检查任务资料文件夹。".to_owned());
    }
    let mut payload = verified_payload(directory, &delivery)?;
    let prompt = payload["prompt"]
        .as_str()
        .filter(|prompt| !prompt.trim().is_empty())
        .ok_or("原任务没有保存提示词，无法重新发送。")?
        .to_owned();
    // No account reservation or fallback selection: use this task's saved profile.
    let (client, port) = if delivery
        .conversation_url
        .as_deref()
        .is_some_and(durable_conversation_url)
    {
        task_browser(
            app,
            delivery.conversation_url.as_deref().unwrap(),
            &delivery,
        )?
    } else {
        let profile = task_profile(app, &delivery)?;
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(4))
            .build()
            .map_err(|e| e.to_string())?;
        let port = browser_port(&profile, &client)
            .ok_or("原任务浏览器已关闭，且没有保存原对话地址；无法在原对话重发。")?;
        (client, port)
    };
    let mut cdp = connect_manual_resend_tab(&client, port, &mut delivery, directory)?;
    let url = cdp
        .evaluate("location.href".to_owned())?
        .as_str()
        .ok_or("无法读取原任务页面地址。")?
        .to_owned();
    super::doubao_web::validated_web_url(&url)?;
    payload["expectedUrl"] = json!(url);
    cdp.page("manualResendState", payload.clone())?;
    if durable_conversation_url(&url) {
        accept_conversation_url(&mut delivery, &url)?;
    } else {
        delivery.conversation_url = None;
    }
    progress(
        app,
        directory,
        "正在原对话选择 Fast、设置时长并重新上传参考图…",
    );
    cdp.page("focus", json!({}))?;
    select_fast_model(&mut cdp)?;
    let requested = cdp
        .page(
            "promptDuration",
            json!({"prompt":prompt,"fallback":requested_duration.or(delivery.requested_duration)}),
        )?
        .as_f64();
    configure_duration(app, directory, &mut cdp, &mut delivery, requested)?;
    cdp.page("manualResendState", payload.clone())?;
    prepare_message(app, directory, &mut cdp, &prompt, &files)?;
    payload["resendPrompt"] = json!(prompt);
    payload["referenceCount"] = json!(reference_count);
    payload["selectedDuration"] = json!(delivery.selected_duration);
    let baseline = cdp.page("beforeManualResend", payload.clone())?;
    let previous = baseline["resendPosted"]
        .as_u64()
        .ok_or("无法确认重发前消息数量，未重新发送。")? as usize;
    delivery.sent_prompt = Some(prompt.clone());
    delivery.reference_count = Some(reference_count);
    delivery.failure_code = None;
    delivery.quota_stopped_at = None;
    delivery.quota_status = cdp.page("quota", json!({}))?["status"]
        .as_str()
        .map(str::to_owned);
    commit_material_resend(&mut delivery, MaterialResend::Manual, prompt, previous);
    delivery.status = "uncertain".to_owned();
    // Persist the count before clicking. Recovery must observe a NEW receipt,
    // not the identical older message, and must never click again by itself.
    write_delivery(directory, &delivery)?;
    let result = (|| -> Result<(), String> {
        cdp.page("sendManualResend", payload.clone())?;
        if delivery.conversation_url.is_none() {
            cdp.expected_conversation_url = None;
        }
        payload["previousPosted"] = json!(previous);
        monitor_generation(app, directory, &mut cdp, &mut delivery, payload, false)
    })();
    if let Err(error) = result {
        delivery.detail = format!("原对话手动重发结果待核对：{error}");
        if !matches!(
            delivery.generation_status.as_deref(),
            Some("generating" | "complete" | "quota-exhausted")
        ) {
            delivery.generation_status = Some("unknown".to_owned());
        }
    }
    write_delivery(directory, &delivery)?;
    Ok(delivery)
}

pub(crate) fn send_task(
    app: &AppHandle,
    directory: &Path,
    url: &str,
    reference_count: usize,
    requested_duration: Option<f64>,
) -> Result<Delivery, String> {
    ensure_isolated_accounts(app)?;
    let task_lock = task_operation(directory)?;
    let _guard = task_lock.lock().map_err(|e| e.to_string())?;
    let mut delivery = read_delivery(directory)?;
    delivery.requested_duration = requested_duration.or(delivery.requested_duration);
    delivery.reference_count = Some(reference_count);
    let _running = pool::RunningTask::new(directory)?;

    if delivery.generation_status.as_deref() == Some("quota-exhausted")
        || retryable_account_failure(&delivery)
    {
        delivery.generation_status = Some("quota-exhausted".to_owned());
        continue_after_quota(app, directory, &mut delivery, url)?;
        return Ok(delivery);
    }
    if matches!(delivery.status.as_str(), "sent" | "uncertain" | "sending") {
        if delivery.status == "sending" {
            delivery.status = "uncertain".to_owned();
            delivery.detail = "上次发送被中断，请在豆包网页核对，避免重复发送。".to_owned();
            write_delivery(directory, &delivery)?;
        }
        return Ok(delivery);
    }
    {
        let settings = super::doubao_accounts::read(app)?;
        let mut candidates: Vec<_> = settings
            .accounts
            .iter()
            .filter(|a| !a.deleted && a.enabled && a.login_verified)
            .cloned()
            .collect();
        if !settings.auto_switch {
            candidates.truncate(1);
        }
        candidates.retain(|a| {
            a.exhausted_on.as_deref() != Some(super::doubao_accounts::today().as_str())
        });
        if candidates.is_empty() {
            fail_unavailable_accounts(&mut delivery, &settings);
            write_delivery(directory, &delivery)?;
            pool::release(app, directory)?;
            return Ok(delivery);
        }
        let Some(account) = pool::reserve(app, directory, "video", &candidates)? else {
            fail_account_task(
                &mut delivery,
                "accounts-busy",
                pool::busy_message(app, directory, &candidates)?,
            );
            write_delivery(directory, &delivery)?;
            pool::release(app, directory)?;
            return Ok(delivery);
        };
        select_account(&mut delivery, &account);
        write_delivery(directory, &delivery)?;
    }
    delivery.failure_code = None;
    delivery.generation_status = None;
    write_delivery(directory, &delivery)?;
    let prefer_current = delivery.sent_at.is_none() && delivery.account_attempts.is_empty();
    let result = send_impl(
        app,
        directory,
        url,
        reference_count,
        &mut delivery,
        prefer_current,
    );
    if let Err(error) = result {
        if error.contains("需要付费确认") {
            record_quota_stop(app, directory, &mut delivery, true)?;
        } else {
            delivery.status = match delivery.status.as_str() {
                "sending" => "uncertain",
                "sent" => "sent",
                _ if error.contains("当前账号与任务绑定账号不同") => "needs-login",
                _ => "failed",
            }
            .to_owned();
            if delivery.status == "failed" {
                record_generation_time(&mut delivery, "failed");
            }
            if delivery.status == "sent" {
                delivery.generation_status = Some("unknown".to_owned());
            }
            delivery.detail = error;
        }
    }
    continue_after_quota(app, directory, &mut delivery, url)?;
    write_delivery(directory, &delivery)?;
    Ok(delivery)
}

fn send_impl(
    app: &AppHandle,
    directory: &Path,
    url: &str,
    reference_count: usize,
    delivery: &mut Delivery,
    _prefer_current_account: bool,
) -> Result<(), String> {
    let profile_lock = profile_operation(app, delivery)?;
    let _profile_guard = profile_lock.lock().map_err(|e| e.to_string())?;
    let prompt = match &delivery.sent_prompt {
        Some(saved) => saved.clone(),
        None => video_message(
            &fs::read_to_string(directory.join("提示词.txt")).map_err(|error| error.to_string())?,
        ),
    };
    let files = saved_images(directory)?;
    if files.len() != reference_count {
        return Err("任务参考图数量与本地资料不一致，请重新准备任务。".to_owned());
    }
    progress(app, directory, "正在打开豆包浏览器…");
    let (client, port) = task_browser(app, url, delivery)?;
    if delivery.account_identity.is_some() {
        with_fresh_account_page(&client, port, |cdp| ensure_task_identity(cdp, delivery))?;
    }
    let tabs: Vec<Value> = client
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .send()
        .and_then(|response| response.json())
        .map_err(|error| error.to_string())?;
    // A known account gets a fresh task page after verifying its login.
    // Reusing a background homepage can expose stale account state.
    let tab = if delivery.account_identity.is_some() {
        new_tab(&client, port, url)?
    } else if delivery.status == "needs-login" {
        tabs.into_iter()
            .find(|tab| tab["id"].as_str() == delivery.target_id.as_deref())
            .map(Ok)
            .unwrap_or_else(|| new_tab(&client, port, url))?
    } else {
        empty_send_tab(&tabs, url)
            .map(Ok)
            .unwrap_or_else(|| new_tab(&client, port, url))?
    };
    delivery.target_id = tab["id"].as_str().map(str::to_owned);
    write_delivery(directory, delivery)?;
    let mut cdp = Cdp::connect(
        tab["webSocketDebuggerUrl"]
            .as_str()
            .ok_or("无法控制豆包标签页。")?,
    )?;
    cdp.cancellation_directory = Some(directory.to_owned());
    cdp.call("Page.enable", json!({}))?;
    cdp.call("Page.bringToFront", json!({}))?;
    let start = Instant::now();
    let mut account_menu_opened = false;
    loop {
        let current_url = cdp.evaluate("location.href".to_owned())?;
        if current_url == "about:blank" {
            if start.elapsed() > Duration::from_secs(30) {
                return Err("豆包页面加载超时，请在浏览器检查。".to_owned());
            }
            std::thread::sleep(Duration::from_millis(500));
            continue;
        }
        let state = cdp.page("inspect", json!({}))?;
        super::doubao_web::validated_web_url(state["url"].as_str().unwrap_or_default())?;
        if state["login"] == true {
            delivery.status = "needs-login".to_owned();
            delivery.detail = "请在已打开的豆包浏览器中登录，然后回到应用点击发送。".to_owned();
            return Ok(());
        }
        if state["editor"] == true {
            if state["accountIdentity"].as_str().is_none() {
                progress(app, directory, "正在核验当前登录账号…");
                if !account_menu_opened && start.elapsed() > Duration::from_secs(2) {
                    account_menu_opened = true;
                    let _ = cdp.page("openAccountMenu", json!({}));
                }
                if start.elapsed() > Duration::from_secs(15) {
                    delivery.status = "needs-login".to_owned();
                    delivery.detail = "等待账号核验：无法识别当前登录账号，请展开侧栏或账号菜单后重试；尚未发送。".to_owned();
                    return Ok(());
                }
                std::thread::sleep(Duration::from_millis(250));
                continue;
            }
            // All configured accounts share one browser profile. If a quota
            // fallback selected another identity, switch it in the account
            // menu before filling the composer.
            if delivery
                .account_identity
                .as_deref()
                .zip(state["accountIdentity"].as_str())
                .is_some_and(|(saved, actual)| saved != actual)
            {
                progress(
                    app,
                    directory,
                    &format!(
                        "正在切换到账号“{}”…",
                        delivery.account_identity.as_deref().unwrap_or_default()
                    ),
                );
                ensure_task_identity(&mut cdp, delivery)?;
                continue;
            }
            let identity = state["accountIdentity"].as_str();
            if delivery.account_identity.is_some() && identity.is_none() {
                return Err(
                    "无法核验当前登录账号名称，未发送。请检查此账号的独立浏览器后重试。".to_owned(),
                );
            }
            if delivery
                .account_identity
                .as_deref()
                .zip(identity)
                .is_some_and(|(saved, actual)| saved != actual)
            {
                return Err(
                    "当前登录账号与配置账号不一致，请在此账号的独立浏览器的账号菜单中切换后重试。"
                        .to_owned(),
                );
            }
            if delivery.account_identity.is_none() {
                delivery.account_identity = identity.map(str::to_owned);
            }
            if let Some(identity) = identity {
                super::doubao_accounts::update(app, |settings| {
                    if let Some(account) = settings
                        .accounts
                        .iter_mut()
                        .find(|account| account.id == account_id(delivery))
                    {
                        if account
                            .identity
                            .as_deref()
                            .is_some_and(|saved| saved != identity)
                        {
                            return Err("登录账号与账号配置不一致，未发送。".to_owned());
                        }
                        account.identity = Some(identity.to_owned());
                        account.login_verified = true;
                    }
                    Ok(())
                })?;
            }
            cdp.expected_account_identity = delivery.account_identity.clone();
            if account_menu_opened {
                let _ = cdp.page("closeAccountMenu", json!({}));
            }
            break;
        }
        if start.elapsed() > Duration::from_secs(30) {
            return Err("豆包页面未就绪，请在浏览器确认页面可用后重试。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    cdp.page("newConversation", json!({}))?;
    let start = Instant::now();
    let mut empty_checks = 0;
    loop {
        let state = cdp.page("inspect", json!({}))?;
        if state["editor"] == true
            && state["text"] == ""
            && state["count"] == 0
            && state["userMessageCount"] == 0
        {
            empty_checks += 1;
        } else {
            empty_checks = 0;
        }
        if empty_checks >= 3 {
            break;
        }
        if start.elapsed() > Duration::from_secs(10) {
            let reason = if state["editor"] != true {
                "未找到输入框".to_owned()
            } else if state["text"].as_str().is_some_and(|text| !text.is_empty()) {
                "输入框仍有未发送的文字".to_owned()
            } else {
                format!(
                    "仍检测到 {} 张参考图",
                    state["count"].as_u64().unwrap_or_default()
                )
            };
            return Err(format!(
                "未能准备空白对话（{reason}），未发送。请在浏览器检查。"
            ));
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    // Guard the draft page while filling. Doubao may assign its permanent
    // conversation URL only after submission, so the receipt binds that URL.
    let candidate_url = cdp
        .evaluate("location.href".to_owned())?
        .as_str()
        .map(str::to_owned)
        .ok_or("未读取到新对话地址，未发送。")?;
    super::doubao_web::validated_web_url(&candidate_url)?;
    cdp.expected_conversation_url = Some(candidate_url);
    progress(app, directory, "正在选择并核验 Seedance 2.0 Fast…");
    select_fast_model(&mut cdp)?;
    delivery.model = Some("Seedance 2.0 Fast".to_owned());
    let quota = cdp.page("quota", json!({}))?;
    delivery.quota_status = quota["status"].as_str().map(str::to_owned);
    if quota["status"] == "exhausted" {
        record_quota_stop(app, directory, delivery, quota["paidConfirmation"] == true)?;
        return Ok(());
    }
    let requested = cdp
        .page(
            "promptDuration",
            json!({ "prompt": prompt, "fallback": delivery.requested_duration }),
        )?
        .as_f64();
    configure_duration(app, directory, &mut cdp, delivery, requested)?;
    write_delivery(directory, delivery)?;
    progress(app, directory, "正在填写视频提示词…");
    let payload = json!({ "prompt": prompt, "referenceCount": reference_count, "requireFastModel": true, "selectedDuration": delivery.selected_duration });
    prepare_message(app, directory, &mut cdp, &prompt, &files)?;
    let quota = cdp.page("quota", json!({}))?;
    if quota["status"] == "exhausted" {
        record_quota_stop(app, directory, delivery, quota["paidConfirmation"] == true)?;
        return Ok(());
    }
    let baseline = cdp.page("beforeSend", payload.clone())?;
    progress(
        app,
        directory,
        "参考图与提示词已就绪，正在发送并确认网页接收…",
    );
    delivery.status = "sending".to_owned();
    delivery.detail = "已开始提交，等待网页确认。".to_owned();
    delivery.sent_prompt = Some(prompt.clone());
    delivery.reference_count = Some(reference_count);
    record_generation_time(delivery, "waiting");
    delivery.generation_status = Some("waiting".to_owned());
    write_delivery(directory, delivery)?; // Crash after this point is treated as uncertain, never automatically retried.
    cdp.page("send", payload.clone())?;
    cdp.expected_conversation_url = None;
    monitor_generation(
        app,
        directory,
        &mut cdp,
        delivery,
        json!({ "prompt": prompt, "previousPosted": baseline["posted"], "confirmation": CONFIRMATION }),
        false,
    )
}

fn open_upload(cdp: &mut Cdp, options: &Value) -> Result<(), String> {
    cdp.call("Page.bringToFront", json!({}))?;
    let state = cdp.page("upload", options.clone())?;
    if let Some(point) = state.get("click") {
        let x = point["x"]
            .as_f64()
            .filter(|value| value.is_finite())
            .ok_or("上传入口横坐标无效，未发送。")?;
        let y = point["y"]
            .as_f64()
            .filter(|value| value.is_finite())
            .ok_or("上传入口纵坐标无效，未发送。")?;
        cdp.call(
            "Input.dispatchMouseEvent",
            json!({ "type": "mouseMoved", "x": x, "y": y }),
        )?;
        cdp.call("Input.dispatchMouseEvent", json!({ "type": "mousePressed", "x": x, "y": y, "button": "left", "buttons": 1, "clickCount": 1 }))?;
        cdp.call("Input.dispatchMouseEvent", json!({ "type": "mouseReleased", "x": x, "y": y, "button": "left", "buttons": 0, "clickCount": 1 }))?;
    }
    Ok(())
}

fn prepare_message(
    app: &AppHandle,
    directory: &Path,
    cdp: &mut Cdp,
    prompt: &str,
    files: &[String],
) -> Result<(), String> {
    let video_names: Vec<String> = files.iter().filter_map(|file| {
        let path = Path::new(file);
        if path.extension().and_then(|value| value.to_str()) == Some("mp4") {
            path.file_name().and_then(|value| value.to_str()).map(str::to_owned)
        } else { None }
    }).collect();
    prepare_message_with_documents(app, directory, cdp, prompt, files, &video_names)
}

fn prepare_message_with_documents(
    app: &AppHandle,
    directory: &Path,
    cdp: &mut Cdp,
    prompt: &str,
    files: &[String],
    document_names: &[String],
) -> Result<(), String> {
    let options = json!({"documentNames": document_names, "imageCount": files.len().saturating_sub(document_names.len())});
    let focus_start = Instant::now();
    loop {
        if cdp.page("focusWhenReady", json!({}))? == true {
            break;
        }
        if focus_start.elapsed() >= Duration::from_secs(15) {
            return Err("豆包输入框在模式或设置切换后超过 15 秒仍未就绪，提示词未填写、未发送。请检查网页后继续原任务。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    cdp.call("Input.insertText", json!({ "text": prompt }))?;
    if !files.is_empty() {
        progress(app, directory, "正在上传附件，等待上传和解析完成…");
        cdp.call("Page.enable", json!({}))?;
        cdp.call("Page.bringToFront", json!({}))?;
        for _ in 0..4 {
            if cdp.page("uploadMenus", json!({}))?["open"] != true {
                break;
            }
            cdp.call("Input.dispatchKeyEvent", json!({ "type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27 }))?;
            cdp.call("Input.dispatchKeyEvent", json!({ "type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27 }))?;
            std::thread::sleep(Duration::from_millis(250));
        }
        if cdp.page("uploadMenus", json!({}))?["open"] == true {
            return Err("上传前无法关闭页面菜单，尚未上传参考图，提示词未发送。请关闭账号或设置菜单后重试。".to_owned());
        }
        cdp.chooser = None;
        cdp.call(
            "Page.setInterceptFileChooserDialog",
            json!({ "enabled": true }),
        )?;
        let uploaded = (|| -> Result<(), String> {
            open_upload(cdp, &options)?;
            let start = Instant::now();
            let mut attempts = 1;
            let mut menu_seen = false;
            let mut option_selected = false;
            loop {
                let menu = cdp.page("uploadMenu", options.clone())?;
                menu_seen |= menu["menu"] == true;
                option_selected |= menu["selected"] == true;
                if let Some(node) = cdp.chooser.take() {
                    cdp.call(
                        "DOM.setFileInputFiles",
                        json!({ "files": files, "backendNodeId": node }),
                    )?;
                    break;
                }
                let document = cdp.call("DOM.getDocument", json!({ "depth": 0 }))?;
                let input = cdp.call("DOM.querySelector", json!({ "nodeId": document["root"]["nodeId"], "selector": "input[data-aidy-file-input]" }))?;
                if input["nodeId"].as_i64().is_some_and(|id| id != 0) {
                    cdp.call(
                        "DOM.setFileInputFiles",
                        json!({ "files": files, "nodeId": input["nodeId"] }),
                    )?;
                    break;
                }
                if !menu_seen
                    && attempts < 3
                    && start.elapsed() >= Duration::from_secs(attempts * 3)
                {
                    attempts += 1;
                    progress(
                        app,
                        directory,
                        &format!("上传菜单尚未展开，正在重试（{attempts}/3）…"),
                    );
                    open_upload(cdp, &options)?;
                }
                if start.elapsed() > Duration::from_secs(10) {
                    let reason = if option_selected {
                        "已选择上传素材，但未出现文件上传控件"
                    } else if menu_seen {
                        "上传菜单已展开，但上传素材选项未就绪"
                    } else {
                        "尝试 3 次后上传菜单仍未展开"
                    };
                    return Err(format!(
                        "{reason}；待上传 {} 张参考图，提示词未发送。请在浏览器检查。",
                        files.len()
                    ));
                }
                std::thread::sleep(Duration::from_millis(250));
            }
            Ok(())
        })();
        let cleanup = cdp.call(
            "Page.setInterceptFileChooserDialog",
            json!({ "enabled": false }),
        );
        uploaded?;
        cleanup?;
    }
    let start = Instant::now();
    let mut stable = 0;
    loop {
        let state = cdp.page("inspect", options.clone())?;
        if state["failed"] == true {
            return Err("附件上传或解析失败，消息未发送。请在浏览器查看失败原因。".to_owned());
        }
        if state["count"].as_u64() == Some(files.len() as u64)
            && state["busy"] == false
            && state["sendReady"] == true
        {
            stable += 1;
        } else {
            stable = 0;
        }
        if stable >= 4 {
            break;
        }
        if start.elapsed() > Duration::from_secs(120) {
            return Err(format!("附件上传或解析等待超时：页面识别 {}/{} 个，处理中={}，发送按钮可用={}，未发送。请在浏览器检查。", state["count"], files.len(), state["busy"], state["sendReady"]));
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    Ok(())
}

pub(crate) fn video_message(prompt: &str) -> String {
    prompt
        .strip_prefix(VIDEO_INSTRUCTION)
        .map(|body| body.trim_start_matches(['\r', '\n']).to_owned())
        .unwrap_or_else(|| prompt.to_owned())
}

fn select_fast_model(cdp: &mut Cdp) -> Result<(), String> {
    let start = Instant::now();
    while cdp.page("selectVideoMode", json!({}))?["selected"] != true {
        if start.elapsed() > Duration::from_secs(10) {
            return Err("未找到豆包视频生成模式，未发送确认或素材。请在浏览器检查。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    while cdp.page("inspect", json!({}))?["videoModel"]
        .as_str()
        .unwrap_or_default()
        .is_empty()
    {
        if start.elapsed() > Duration::from_secs(10) {
            return Err("豆包视频生成模式未就绪，未发送。请在浏览器检查。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    cdp.page("openModel", json!({}))?;
    let start = Instant::now();
    loop {
        cdp.page("chooseModel", json!({}))?;
        if cdp.page("inspect", json!({}))?["videoModel"]
            .as_str()
            .is_some_and(|model| model.contains("Seedance 2.0 Fast"))
        {
            return Ok(());
        }
        if start.elapsed() > Duration::from_secs(10) {
            let current = cdp
                .page("inspect", json!({}))
                .ok()
                .and_then(|state| state["videoModel"].as_str().map(str::to_owned))
                .unwrap_or_else(|| "未识别".to_owned());
            return Err(format!("豆包未提供 Seedance 2.0 Fast（当前模型：{current}），未发送。请在浏览器模型菜单中确认该账号是否有 Fast。"));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

fn duration_choice(requested: f64, options: &[f64]) -> Result<f64, String> {
    if !requested.is_finite() || requested <= 0.0 {
        return Err("本镜时长无效，请检查总时长。".to_owned());
    }
    options
        .iter()
        .copied()
        .filter(|value| value.is_finite() && *value >= requested)
        .min_by(f64::total_cmp)
        .ok_or_else(|| format!("本镜总时长 {requested} 秒超过网页可选时长，请拆分镜头；未发送。"))
}

fn configure_duration(
    app: &AppHandle,
    directory: &Path,
    cdp: &mut Cdp,
    delivery: &mut Delivery,
    requested: Option<f64>,
) -> Result<(), String> {
    delivery.requested_duration = requested;
    let Some(requested) = requested else {
        delivery.selected_duration = cdp.page("inspect", json!({}))?["videoDuration"].as_f64();
        return Ok(());
    };
    cdp.page("openDuration", json!({}))?;
    let start = Instant::now();
    let controls = loop {
        let controls = cdp.page("durationControls", json!({}))?;
        if controls["ready"] == true {
            break controls;
        }
        if start.elapsed() > Duration::from_secs(10) {
            return Err("网页时长选项未就绪，未发送。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    let durations: Vec<f64> = controls["durations"]
        .as_array()
        .ok_or("无法读取网页时长档位，未发送。")?
        .iter()
        .filter_map(Value::as_f64)
        .collect();
    let selected = duration_choice(requested, &durations)?;
    if controls["slider"] == true {
        let index = durations
            .iter()
            .position(|value| *value == selected)
            .ok_or("无法定位网页时长，未发送。")?;
        cdp.page("focusDuration", json!({}))?;
        // Use real CDP keyboard input for Radix sliders; ARIA values are indices,
        // so 13 seconds is not necessarily aria-valuenow=13.
        cdp.call("Input.dispatchKeyEvent", json!({ "type": "keyDown", "key": "Home", "code": "Home", "windowsVirtualKeyCode": 36 }))?;
        cdp.call(
            "Input.dispatchKeyEvent",
            json!({ "type": "keyUp", "key": "Home", "code": "Home", "windowsVirtualKeyCode": 36 }),
        )?;
        for _ in 0..index {
            cdp.call("Input.dispatchKeyEvent", json!({ "type": "keyDown", "key": "ArrowRight", "code": "ArrowRight", "windowsVirtualKeyCode": 39 }))?;
            cdp.call("Input.dispatchKeyEvent", json!({ "type": "keyUp", "key": "ArrowRight", "code": "ArrowRight", "windowsVirtualKeyCode": 39 }))?;
        }
    } else {
        cdp.page("chooseDuration", json!({ "seconds": selected }))?;
    }
    let start = Instant::now();
    loop {
        let actual = cdp.page("inspect", json!({}))?["videoDuration"].as_f64();
        if actual == Some(selected) {
            break;
        }
        if start.elapsed() > Duration::from_secs(5) {
            return Err("网页视频时长未设置成功，未发送。请检查网页控件。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    cdp.page("closeDuration", json!({}))?;
    delivery.selected_duration = Some(selected);
    progress(
        app,
        directory,
        &format!(
            "分镜时长：{requested} 秒 / 网页时长：{selected} 秒{}",
            if selected > requested {
                "（已选择不短于分镜的最近档位）"
            } else {
                ""
            }
        ),
    );
    Ok(())
}

fn monitor_generation(
    app: &AppHandle,
    directory: &Path,
    cdp: &mut Cdp,
    delivery: &mut Delivery,
    mut payload: Value,
    background: bool,
) -> Result<(), String> {
    payload["resendPrompt"] = json!(delivery.resend_prompt);
    payload["resendPreviousPosted"] = json!(delivery.resend_previous_posted);
    payload["priorResendPrompts"] = json!(delivery.resend_prompts);
    let mut start = Instant::now();
    let mut stable_reply = String::new();
    let mut stable_checks = 0;
    loop {
        payload["expectedConversationUrl"] = json!(delivery.conversation_url);
        let state = task_page(app, directory, cdp, delivery, "verify", payload.clone())?;
        if delivery
            .conversation_url
            .as_deref()
            .is_some_and(|saved| state["url"].as_str() != Some(saved))
        {
            return Err("标签页已切换到其他对话，已停止检查；请打开此任务原对话。".to_owned());
        }
        if state["login"] == true {
            return Err("豆包登录失效，请在网页核对发送和生成状态。".to_owned());
        }
        if state["accepted"] == true {
            let first_receipt = delivery.status != "sent";
            if delivery.status != "sent" {
                delivery.status = "sent".to_owned();
                record_receipt_time(delivery);
                delivery.detail = "消息已送达，正在等待豆包回复。".to_owned();
                delivery.generation_status = Some("waiting".to_owned());
                progress(app, directory, &delivery.detail);
            }
            let receipt_url = state["url"].as_str().ok_or("未读取到对话地址。")?;
            if !durable_conversation_url(receipt_url) {
                delivery.detail = "消息已送达，正在等待豆包保存正式对话地址。".to_owned();
                if first_receipt {
                    write_delivery(directory, delivery)?;
                }
                if start.elapsed() > Duration::from_secs(120) {
                    return Ok(());
                }
                std::thread::sleep(Duration::from_millis(500));
                continue;
            }
            let first_binding = !delivery
                .conversation_url
                .as_deref()
                .is_some_and(durable_conversation_url);
            accept_conversation_url(delivery, receipt_url)?;
            cdp.expected_conversation_url = delivery.conversation_url.clone();
            // Persist the receipt immediately so a later page error cannot allow a retry.
            if first_receipt || first_binding {
                write_delivery(directory, delivery)?;
            }
            if quota_requires_switch(delivery, &state) {
                record_quota_stop(app, directory, delivery, state["paidConfirmation"] == true)?;
                return Ok(());
            }
            if state["generationStarted"] == true && resend_received(delivery, &state) {
                update_generation_result(delivery, &state);
                return Ok(());
            }
            if delivery.reference_resend_attempted
                && state["resendAccepted"] == true
                && (delivery.generation_status.as_deref() == Some("confirming")
                    || (delivery.generation_status.as_deref() == Some("retrying")
                        && !delivery.detail.starts_with("失败后原样重发已送达")))
            {
                let retrying = delivery.generation_status.as_deref() == Some("retrying");
                delivery.detail = if retrying {
                    "失败后原样重发已送达，正在等待视频生成结果。"
                } else {
                    "完整提示词和参考图已在原对话补发送达，正在等待视频任务。"
                }
                .to_owned();
                progress(app, directory, &delivery.detail);
                if !retrying {
                    delivery.generation_status = Some("waiting".to_owned());
                }
                write_delivery(directory, delivery)?;
            }
            let resend = material_resend(delivery, &state);
            if state["replyComplete"] == true && state["generationFailed"] == true
                // Until the identical resend appears, the old failure notice is
                // still visible. It must not end monitoring for the new attempt.
                && resend_received(delivery, &state) && resend != Some(MaterialResend::Failure)
            {
                record_generation_time(delivery, "failed");
                delivery.generation_status = Some("failed".to_owned());
                delivery.detail = if delivery.failure_retry_attempted {
                    "已原样自动重试一次，但豆包仍提示生成失败或限制；已停止重试，请在网页查看原因。"
                } else {
                    "消息已送达，但豆包提示无法自动重试的生成失败或限制，请在网页查看原因。"
                }
                .to_owned();
                return Ok(());
            }
            if resend_received(delivery, &state)
                && delivery.confirmation_reference_attempted
                && state["replyComplete"] == true
                && state["confirmationRequested"] == true
            {
                delivery.generation_status = Some("needs-confirmation".to_owned());
                delivery.detail =
                    "完整素材已补发，但豆包仍要求确认。请在网页检查；应用不会再次补发。".to_owned();
                return Ok(());
            }
            let reply = state["reply"].as_str().unwrap_or_default();
            if state["canResend"] == true && resend.is_some() {
                if stable_reply == reply {
                    stable_checks += 1;
                } else {
                    stable_reply = reply.to_owned();
                    stable_checks = 1;
                }
                if stable_checks >= 4 {
                    let files = saved_images(directory)?;
                    let expected_count = delivery
                        .reference_count
                        .ok_or("缺少任务参考图数量，未补发。请在网页检查任务资料。")?;
                    if files.len() != expected_count {
                        return Err("任务参考图数量与本地资料不一致，未补发。".to_owned());
                    }
                    let original_prompt = delivery
                        .sent_prompt
                        .as_deref()
                        .unwrap_or(payload["prompt"].as_str().unwrap_or_default());
                    let kind = resend.unwrap();
                    let retry = kind == MaterialResend::Failure;
                    // Confirmation state stays internal; resend the original prompt without a wrapper.
                    let resend_prompt = original_prompt.to_owned();
                    let expected_url = state["url"].clone();
                    progress(
                        app,
                        directory,
                        if retry {
                            "豆包已明确回复生成失败，正在原对话准备原样重试一次完整素材…"
                        } else {
                            "豆包要求确认，正在原对话重新选择 Fast 并准备完整素材…"
                        },
                    );
                    // Check the draft before switching mode and again afterwards.
                    cdp.page("focus", json!({}))?;
                    select_fast_model(cdp)?;
                    let requested = cdp.page("promptDuration", json!({ "prompt": original_prompt, "fallback": delivery.requested_duration }))?.as_f64();
                    configure_duration(app, directory, cdp, delivery, requested)?;
                    write_delivery(directory, delivery)?;
                    cdp.page("confirmGeneration", payload.clone())?;
                    prepare_message(app, directory, cdp, &resend_prompt, &files)?;
                    let mut resend_payload = payload.clone();
                    resend_payload["priorResendPrompts"] = json!(delivery.resend_prompts);
                    resend_payload["resendPrompt"] = json!(resend_prompt);
                    resend_payload["referenceCount"] = json!(expected_count);
                    resend_payload["expectedUrl"] = expected_url;
                    resend_payload["selectedDuration"] = json!(delivery.selected_duration);
                    let baseline = cdp.page("beforeResend", resend_payload.clone())?;
                    // Each independent budget is persisted before clicking; a crash cannot submit it twice.
                    let previous = baseline["resendPosted"]
                        .as_u64()
                        .ok_or("无法确认补发前的消息数量，未补发。")?
                        as usize;
                    commit_material_resend(delivery, kind, resend_prompt.clone(), previous);
                    write_delivery(directory, delivery)?;
                    cdp.page("sendResend", resend_payload)?;
                    payload["resendPrompt"] = json!(resend_prompt);
                    payload["resendPreviousPosted"] = json!(delivery.resend_previous_posted);
                    payload["priorResendPrompts"] = json!(delivery.resend_prompts);
                    progress(app, directory, &delivery.detail);
                    start = Instant::now();
                    stable_checks = 0;
                }
            } else {
                stable_checks = 0;
            }
        }
        if delivery.status != "sent" && start.elapsed() > Duration::from_secs(20) {
            return Err(
                "未能确认网页是否收到消息，请在豆包对话中核对；应用不会自动重复发送。".to_owned(),
            );
        }
        if background && start.elapsed() > Duration::from_secs(5) {
            return Ok(());
        }
        if start.elapsed() > Duration::from_secs(120) {
            delivery.generation_status = Some(
                if state["needsConfirmation"] == true {
                    "needs-confirmation"
                } else {
                    "unknown"
                }
                .to_owned(),
            );
            delivery.detail = if delivery.failure_retry_attempted {
                "已原样自动重试一次，尚未检测到视频任务；继续监听网页回复，请在网页核对。"
            } else if delivery.reference_resend_attempted {
                "确认补发已尝试，尚未检测到视频任务；继续监听网页回复。"
            } else {
                "消息已送达，但尚未检测到视频任务。可检查网页状态或在豆包中处理。"
            }
            .to_owned();
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

// Background refresh restores missing conversations in background tabs of the
// running browser. Confirmation and explicit failure each have one persisted resend budget.
pub(crate) fn refresh_task(app: &AppHandle, directory: &Path) -> Result<Option<Delivery>, String> {
    let task_lock = task_operation(directory)?;
    let Ok(_guard) = task_lock.try_lock() else {
        return Ok(None);
    };
    let _running = pool::RunningTask::new(directory)?;
    let mut delivery = read_delivery(directory)?;
    let settings = super::doubao_accounts::read(app)?;
    pool::check_access(
        app,
        directory,
        delivery
            .browser_profile_id
            .as_deref()
            .unwrap_or(settings.shared_profile_id.as_deref().unwrap_or("default")),
    )?;
    if delivery.generation_status.as_deref() == Some("quota-exhausted") {
        // Old waiting tasks become terminal too. Background polling must never
        // restart them after a new login or a quota reset.
        finish_legacy_quota_wait(&mut delivery);
        write_delivery(directory, &delivery)?;
        return Ok(Some(delivery));
    }
    if !matches!(delivery.status.as_str(), "sent" | "uncertain") {
        return Ok(None);
    }
    if delivery.generation_status.as_deref() == Some("complete")
        && delivery.completion_evidence_version == Some(2)
    {
        return Ok(Some(delivery));
    }
    let profile_lock = profile_operation(app, &delivery)?;
    let _profile_guard = profile_lock.lock().map_err(|e| e.to_string())?;
    let profile = task_profile(app, &delivery)?;
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|error| error.to_string())?;
    let Some(port) = browser_port(&profile, &client) else {
        return Ok(None);
    };
    repair_provisional_binding(&client, port, directory, &mut delivery)?;
    let mut cdp = connect_task_tab(&client, port, &mut delivery, Some(directory))?;
    let raw_prompt =
        fs::read_to_string(directory.join("提示词.txt")).map_err(|error| error.to_string())?;
    let prompt = delivery
        .sent_prompt
        .clone()
        .unwrap_or_else(|| video_message(&raw_prompt));
    let legacy = format!("请根据以下提示词和参考图生成视频。\n\n{raw_prompt}");
    let payload = json!({ "prompt": prompt, "alternatePrompts": [raw_prompt, legacy], "confirmation": CONFIRMATION, "previousPosted":0,
        "resendPrompt": delivery.resend_prompt, "resendPreviousPosted": delivery.resend_previous_posted, "expectedConversationUrl":delivery.conversation_url });
    let state = task_page(
        app,
        directory,
        &mut cdp,
        &mut delivery,
        "verify",
        payload.clone(),
    )?;
    if state["login"] == true || state["taskMatched"] != true {
        return Ok(None);
    }
    if quota_requires_switch(&delivery, &state) {
        record_quota_stop(
            app,
            directory,
            &mut delivery,
            state["paidConfirmation"] == true,
        )?;
        drop(_profile_guard);
        continue_after_quota(
            app,
            directory,
            &mut delivery,
            "https://www.doubao.com/chat/",
        )?;
        return Ok(Some(delivery));
    }
    if (state["canResend"] == true && material_resend(&delivery, &state).is_some())
        || !resend_received(&delivery, &state)
    {
        if let Err(error) =
            monitor_generation(app, directory, &mut cdp, &mut delivery, payload, true)
        {
            if error.contains("需要付费确认")
                && !matches!(
                    delivery.generation_status.as_deref(),
                    Some("generating" | "complete")
                )
            {
                record_quota_stop(app, directory, &mut delivery, true)?;
                drop(_profile_guard);
                continue_after_quota(
                    app,
                    directory,
                    &mut delivery,
                    "https://www.doubao.com/chat/",
                )?;
                return Ok(Some(delivery));
            } else {
                delivery.detail = error;
                delivery.generation_status = Some("unknown".to_owned());
            }
        }
    } else if state["generationFailed"] == true
        && resend_received(&delivery, &state)
        && delivery.failure_retry_attempted
    {
        record_generation_time(&mut delivery, "failed");
        delivery.generation_status = Some("failed".to_owned());
        delivery.detail =
            "已原样自动重试一次，但豆包仍提示生成失败或限制；已停止重试，请在网页查看原因。"
                .to_owned();
    } else {
        update_generation_result(&mut delivery, &state);
    }
    accept_conversation_url(
        &mut delivery,
        state["url"].as_str().ok_or("未读取到对话地址。")?,
    )?;
    write_delivery(directory, &delivery)?;
    Ok(Some(delivery))
}

pub(crate) fn completed_video_urls(
    app: &AppHandle,
    directory: &Path,
) -> Result<Vec<String>, String> {
    ensure_isolated_accounts(app)?;
    let task_lock = task_operation(directory)?;
    let _guard = task_lock.lock().map_err(|e| e.to_string())?;
    let _running = pool::RunningTask::new(directory)?;
    let mut delivery = read_delivery(directory)?;
    let settings = super::doubao_accounts::read(app)?;
    pool::check_access(
        app,
        directory,
        delivery
            .browser_profile_id
            .as_deref()
            .unwrap_or(settings.shared_profile_id.as_deref().unwrap_or("default")),
    )?;
    let profile_lock = profile_operation(app, &delivery)?;
    let _profile_guard = profile_lock.lock().map_err(|e| e.to_string())?;
    let profile = task_profile(app, &delivery)?;
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|error| error.to_string())?;
    let port =
        browser_port(&profile, &client).ok_or("请保留或重新打开对应豆包对话，再重试自动导入。")?;
    repair_provisional_binding(&client, port, directory, &mut delivery)?;
    if delivery.conversation_url.is_none() {
        return Err("缺少本任务原对话地址，无法自动下载。".to_owned());
    }
    let mut cdp = connect_task_tab(&client, port, &mut delivery, Some(directory))?;
    write_delivery(directory, &delivery)?;
    let raw_prompt =
        fs::read_to_string(directory.join("提示词.txt")).map_err(|error| error.to_string())?;
    let payload = json!({"prompt": delivery.sent_prompt.clone().unwrap_or_else(|| video_message(&raw_prompt)),
        "alternatePrompts": [raw_prompt.clone(), format!("请根据以下提示词和参考图生成视频。\n\n{raw_prompt}")],
        "resendPrompt": delivery.resend_prompt, "resendPreviousPosted": delivery.resend_previous_posted, "expectedConversationUrl":delivery.conversation_url});
    let start = Instant::now();
    loop {
        let state = task_page(
            app,
            directory,
            &mut cdp,
            &mut delivery,
            "prepareVideoDownload",
            payload.clone(),
        )?;
        if state["login"] == true {
            return Err("豆包登录已失效，请重新登录后重试自动导入。".to_owned());
        }
        // Restored SPA pages may show the composer before message history loads.
        if state["taskMatched"] != true && start.elapsed() < Duration::from_secs(20) {
            std::thread::sleep(Duration::from_millis(250));
            continue;
        }
        if state["taskMatched"] != true || state["generationComplete"] != true {
            return Err("当前对话尚未检测到本任务的完整视频结果，未自动下载。".to_owned());
        }
        let urls: Vec<String> = state["resultVideoUrls"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect();
        if !urls.is_empty() {
            return Ok(urls);
        }
        if start.elapsed() > Duration::from_secs(10) {
            return Err("无法读取视频下载地址，可重试自动导入或在网页下载后手动导入。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

fn update_generation_result(delivery: &mut Delivery, state: &Value) -> bool {
    // Preserve verified results when the page is unavailable or changes later,
    // but revalidate completions stored by the older, permissive detector.
    if delivery.generation_status.as_deref() == Some("complete")
        && delivery.completion_evidence_version == Some(2)
    {
        return false;
    }
    let (status, detail) = if state["generationComplete"] == true {
        ("complete", "视频已生成完成，应用会自动下载并导入项目。")
    } else if state["generationStarted"] == true {
        ("generating", "消息已送达，网页已显示视频排队或生成状态。")
    } else if state["generationFailed"] == true {
        (
            "failed",
            "豆包提示生成失败或限制，请在网页查看原因；可点击“检查并继续网页任务”处理。",
        )
    } else if delivery.generation_status.as_deref() == Some("complete")
        && state["taskMatched"] == true
        && state["replyComplete"] == true
    {
        (
            "unknown",
            "已重新核对网页，尚未检测到可播放的视频结果，请在网页查看生成进度。",
        )
    } else {
        return false;
    };
    let evidence_version = (status == "complete").then_some(2);
    if delivery.generation_status.as_deref() == Some(status)
        && delivery.detail == detail
        && delivery.completion_evidence_version == evidence_version
    {
        return false;
    }
    record_generation_time(delivery, status);
    delivery.completion_evidence_version = evidence_version;
    delivery.status = "sent".to_owned();
    record_receipt_time(delivery);
    delivery.generation_status = Some(status.to_owned());
    delivery.detail = detail.to_owned();
    true
}

pub(crate) fn check_task(
    app: &AppHandle,
    directory: &Path,
    url: &str,
    reference_count: Option<usize>,
    requested_duration: Option<f64>,
) -> Result<Delivery, String> {
    ensure_isolated_accounts(app)?;
    let task_lock = task_operation(directory)?;
    let _guard = task_lock.lock().map_err(|e| e.to_string())?;
    let _running = pool::RunningTask::new(directory)?;
    let mut delivery = read_delivery(directory)?;
    let settings = super::doubao_accounts::read(app)?;
    pool::check_access(
        app,
        directory,
        delivery
            .browser_profile_id
            .as_deref()
            .unwrap_or(settings.shared_profile_id.as_deref().unwrap_or("default")),
    )?;
    if delivery.requested_duration.is_none() {
        delivery.requested_duration = requested_duration;
    }
    if delivery.reference_count.is_none() {
        delivery.reference_count = reference_count;
    }
    if delivery.generation_status.as_deref() == Some("quota-exhausted") {
        continue_after_quota(app, directory, &mut delivery, url)?;
        return Ok(delivery);
    }
    if delivery.status == "sending" {
        delivery.status = "uncertain".to_owned();
    }
    if matches!(delivery.status.as_str(), "uncertain" | "sent") {
        let profile_lock = profile_operation(app, &delivery)?;
        let _profile_guard = profile_lock.lock().map_err(|e| e.to_string())?;
        let (client, port) = task_browser(
            app,
            delivery.conversation_url.as_deref().unwrap_or(url),
            &delivery,
        )?;
        repair_provisional_binding(&client, port, directory, &mut delivery)?;
        let mut cdp = connect_task_tab(&client, port, &mut delivery, Some(directory))?;
        let raw_prompt =
            fs::read_to_string(directory.join("提示词.txt")).map_err(|error| error.to_string())?;
        let prompt = delivery
            .sent_prompt
            .clone()
            .unwrap_or_else(|| video_message(&raw_prompt));
        let legacy = format!("请根据以下提示词和参考图生成视频。\n\n{raw_prompt}");
        if let Err(error) = monitor_generation(
            app,
            directory,
            &mut cdp,
            &mut delivery,
            json!({ "prompt": prompt, "alternatePrompts": [raw_prompt, legacy], "previousPosted": 0, "confirmation": CONFIRMATION }),
            false,
        ) {
            if error.contains("需要付费确认")
                && !matches!(
                    delivery.generation_status.as_deref(),
                    Some("generating" | "complete")
                )
            {
                record_quota_stop(app, directory, &mut delivery, true)?;
            } else {
                delivery.detail = error;
                delivery.generation_status = Some("unknown".to_owned());
            }
        }
        if delivery.status == "uncertain"
            && delivery.generation_status.as_deref() != Some("quota-exhausted")
        {
            delivery.detail =
                "暂未能确认发送结果，请打开对应豆包对话核对；不会自动重复发送。".to_owned();
        }
    }
    continue_after_quota(app, directory, &mut delivery, url)?;
    write_delivery(directory, &delivery)?;
    Ok(delivery)
}

pub(crate) fn inspect_account(
    app: &AppHandle,
    id: &str,
) -> Result<super::doubao_accounts::Accounts, String> {
    ensure_isolated_accounts(app)?;
    inspect_open_account(app, id, true)?;
    super::doubao_accounts::read(app)
}
fn inspect_open_account(app: &AppHandle, id: &str, explicit: bool) -> Result<(), String> {
    let settings = super::doubao_accounts::read(app)?;
    let account = settings
        .accounts
        .iter()
        .find(|a| a.id == id && !a.deleted)
        .ok_or("账号不存在。")?
        .clone();
    let profile = super::doubao_accounts::profile(app, id)?;
    let lock = pool::operation(&profile)?;
    let _guard = lock
        .try_lock()
        .map_err(|_| "此账号正在操作浏览器，请稍后检查。")?;
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|e| e.to_string())?;
    let Some(port) = browser_port(&profile, &client) else {
        return if explicit {
            Err("请先打开此账号的独立浏览器并登录。".to_owned())
        } else {
            Ok(())
        };
    };
    with_fresh_account_page(&client, port, |cdp| {
        let state = wait_for_account_page(cdp)?;
        let identity = state["accountIdentity"].as_str().map(str::to_owned);
        let invalid = state["login"] == true
            || identity.is_none()
            || account
                .identity
                .as_ref()
                .is_some_and(|saved| Some(saved) != identity.as_ref());
        if invalid {
            super::doubao_accounts::update(app, |settings| {
                if let Some(a) = settings.accounts.iter_mut().find(|a| a.id == id) {
                    a.login_verified = false;
                }
                Ok(())
            })?;
            return Err(if state["login"] == true {
                "此账号尚未登录，请在它的独立浏览器完成登录。".to_owned()
            } else {
                format!("账号不一致：此配置绑定“{}”，独立浏览器当前为“{}”。请登录对应账号；不会自动切换网页账号。", account.identity.as_deref().unwrap_or(&account.name), identity.as_deref().unwrap_or("未知"))
            });
        }
        cdp.expected_account_identity = identity.clone();
        let quota = cdp.page("quota", json!({}))?;
        super::doubao_accounts::update(app, |settings| {
            if settings
                .accounts
                .iter()
                .any(|a| a.id != id && !a.deleted && a.identity == identity)
            {
                return Err("此身份已绑定另一个账号，请勿重复添加。".to_owned());
            }
            let a = settings
                .accounts
                .iter_mut()
                .find(|a| a.id == id && !a.deleted)
                .ok_or("账号已移除。")?;
            a.identity = identity;
            a.login_verified = true;
            a.checked_at = Some(Utc::now().to_rfc3339());
            a.quota_status = quota["status"].as_str().unwrap_or("unknown").to_owned();
            a.remaining = quota["remaining"].as_u64();
            if a.quota_status == "exhausted" {
                a.exhausted_on = Some(super::doubao_accounts::today());
            } else if a.quota_status == "available" {
                a.exhausted_on = None;
            }
            Ok(())
        })
    })
}

pub(crate) fn account_view(app: &AppHandle) -> Result<Value, String> {
    ensure_isolated_accounts(app)?;
    let settings = super::doubao_accounts::read(app)?;
    let mut value = serde_json::to_value(&settings).map_err(|e| e.to_string())?;
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(500))
        .build()
        .map_err(|e| e.to_string())?;
    for (row, account) in value["accounts"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .zip(&settings.accounts)
    {
        let profile_id = account.profile_id.as_deref().unwrap_or(&account.id);
        row["runtimeStatus"] = json!(pool::status(app, profile_id)?.unwrap_or_else(|| if account
            .login_verified
        {
            "空闲"
        } else {
            "待登录"
        }
        .to_owned()));
        let path = super::doubao_accounts::profile_path(app, profile_id)?;
        let port = browser_port(&path, &client);
        if let Some(port) = port {
            windows::attach(&path, port, &client)?;
        }
        row["browserOpen"] = json!(port.is_some());
        row["browserVisible"] = json!(port.is_some() && windows::visible(&path));
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn manual_resend_persists_the_same_task_binding_and_requires_a_new_receipt() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-manual-receipt-{}",
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&directory).unwrap();
        let mut delivery = Delivery {
            status: "sent".into(),
            sent_prompt: Some("原完整提示词".into()),
            conversation_url: Some("https://www.doubao.com/chat/original".into()),
            target_id: Some("original-tab".into()),
            account_id: Some("original-account".into()),
            account_identity: Some("原账号".into()),
            browser_profile_id: Some("original-profile".into()),
            started_at: Some("2026-11-12T01:00:00Z".into()),
            confirmation_reference_attempted: true,
            failure_retry_attempted: true,
            ..Default::default()
        };
        commit_material_resend(
            &mut delivery,
            MaterialResend::Manual,
            "原完整提示词".into(),
            3,
        );
        write_delivery(&directory, &delivery).unwrap();
        let saved = read_delivery(&directory).unwrap();
        assert_eq!(saved.conversation_url, delivery.conversation_url);
        assert_eq!(saved.target_id, delivery.target_id);
        assert_eq!(saved.browser_profile_id, delivery.browser_profile_id);
        assert_eq!(saved.account_identity, delivery.account_identity);
        assert_eq!(saved.started_at.as_deref(), Some("2026-11-12T01:00:00Z"));
        assert_eq!(saved.manual_resend_count, 1);
        assert!(saved.manual_resend_at.is_some());
        assert_eq!(saved.resend_previous_posted, Some(3));
        assert_eq!(saved.resend_prompt, saved.sent_prompt);
        assert!(saved.confirmation_reference_attempted && saved.failure_retry_attempted);
        assert!(!resend_received(&saved, &json!({"resendAccepted":false})));
        assert!(resend_received(&saved, &json!({"resendAccepted":true})));
        commit_material_resend(
            &mut delivery,
            MaterialResend::Manual,
            "原完整提示词".into(),
            4,
        );
        assert_eq!(delivery.manual_resend_count, 2);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn manual_resend_without_a_saved_url_connects_only_the_recorded_original_tab() {
        let browser = FixtureBrowser::new(true);
        let directory = std::env::temp_dir().join("aidy-manual-original-tab-fixture");
        let mut delivery = Delivery {
            target_id: Some("restored".into()),
            ..Default::default()
        };
        let cdp = connect_manual_resend_tab(&browser.client(), browser.port, &mut delivery, &directory)
            .unwrap();
        assert_eq!(
            cdp.expected_conversation_url.as_deref(),
            Some("https://www.doubao.com/chat/original")
        );
        drop(cdp);
        delivery.target_id = Some("closed-tab".into());
        assert!(
            connect_manual_resend_tab(&browser.client(), browser.port, &mut delivery, &directory)
                .is_err()
        );
        delivery.target_id = None;
        assert!(
            connect_manual_resend_tab(&browser.client(), browser.port, &mut delivery, &directory)
                .is_err()
        );
        assert!(!browser
            .commands
            .lock()
            .unwrap()
            .iter()
            .any(|command| matches!(
                command["method"].as_str(),
                Some("Target.createTarget" | "Page.navigate")
            )));
    }

    #[test]
    fn temporary_task_open_uses_only_the_recorded_original_tab() {
        let tab = json!({"type":"page","id":"original","url":"https://www.doubao.com/chat/local_pending"});
        assert!(original_task_target(&tab, "original"));
        assert!(!original_task_target(&tab, "other"));
        for url in [
            "https://evil.test/chat/local_pending",
            "https://doubao.com.evil.test",
            "file:///C:/test",
        ] {
            let mut other = tab.clone();
            other["url"] = json!(url);
            assert!(!original_task_target(&other, "original"));
        }
        let mut worker = tab;
        worker["type"] = json!("worker");
        assert!(!original_task_target(&worker, "original"));
    }
    #[test]
    fn task_browser_stays_pinned_after_account_migration_or_removal() {
        let mut settings = super::super::doubao_accounts::Accounts::default();
        settings.shared_profile_id = Some("legacy".into());
        settings.accounts[0].profile_id = Some("isolated-default".into());
        let mut delivery = Delivery {
            account_id: Some("default".into()),
            ..Default::default()
        };
        assert_eq!(task_profile_id(&delivery, &settings), "legacy");
        delivery.browser_profile_id = Some("original-isolated".into());
        settings.accounts.clear();
        assert_eq!(task_profile_id(&delivery, &settings), "original-isolated");
    }
    #[test]
    fn exhausted_accounts_end_the_task_and_manual_retry_preserves_materials() {
        let mut settings = super::super::doubao_accounts::Accounts::default();
        let first = &mut settings.accounts[0];
        first.name = "账号一".to_owned();
        first.exhausted_on = Some(super::super::doubao_accounts::today());
        let mut second = first.clone();
        second.id = "backup".to_owned();
        second.name = "账号二".to_owned();
        settings.accounts.push(second);
        let mut delivery = Delivery {
            status: "sent".to_owned(),
            sent_prompt: Some("原始提示词".to_owned()),
            reference_count: Some(5),
            generation_status: Some("quota-exhausted".to_owned()),
            attempted_accounts: vec!["default".to_owned(), "backup".to_owned()],
            quota_attempt_day: Some(super::super::doubao_accounts::today()),
            ..Default::default()
        };
        fail_unavailable_accounts(&mut delivery, &settings);
        assert_eq!(delivery.status, "failed");
        assert_eq!(delivery.generation_status.as_deref(), Some("failed"));
        assert_eq!(delivery.failure_code.as_deref(), Some("quota-exhausted"));
        assert!(delivery.detail.contains("账号一、账号二"));
        assert!(delivery.failed_at.is_some());
        assert!(retryable_account_failure(&delivery));
        assert!(super::super::doubao_accounts::next(
            &settings,
            &quota_attempts(&delivery, &settings)
        )
        .is_none());
        // A new enabled login is eligible only on a manual retry.
        let mut fresh = settings.accounts[0].clone();
        fresh.id = "fresh".to_owned();
        fresh.exhausted_on = None;
        settings.accounts.push(fresh.clone());
        assert_eq!(
            super::super::doubao_accounts::next(&settings, &quota_attempts(&delivery, &settings))
                .unwrap()
                .id,
            "fresh"
        );
        move_to_account(&mut delivery, &fresh);
        assert_eq!(delivery.sent_prompt.as_deref(), Some("原始提示词"));
        assert_eq!(delivery.reference_count, Some(5));
        assert!(delivery.failed_at.is_none());
        assert!(delivery.failure_code.is_none());
        assert_eq!(delivery.account_attempts.len(), 1);
    }
    #[test]
    fn unsent_busy_attempt_can_retry_without_a_selected_account_or_auto_switch() {
        let mut settings = super::super::doubao_accounts::Accounts::default();
        settings.accounts[0].enabled = true;
        settings.accounts[0].login_verified = true;
        settings.auto_switch = false;
        let mut delivery = Delivery::default();
        fail_account_task(&mut delivery, "accounts-busy", pool::ACCOUNTS_BUSY.into());
        assert!(delivery.failed_at.is_some());
        assert!(retryable_account_failure(&delivery));
        assert_eq!(retry_candidates(&delivery, &settings).len(), 1);
        for status in ["sent", "sending", "uncertain"] {
            delivery.status = status.into();
            assert!(!retryable_account_failure(&delivery));
        }
        settings.accounts[0].enabled = false;
        assert!(retry_candidates(&delivery, &settings).is_empty());
    }
    #[test]
    fn unavailable_logins_and_disabled_switching_have_distinct_failure_details() {
        let mut settings = super::super::doubao_accounts::Accounts::default();
        settings.accounts[0].login_verified = false;
        let mut delivery = Delivery::default();
        fail_unavailable_accounts(&mut delivery, &settings);
        assert_eq!(
            delivery.failure_code.as_deref(),
            Some("no-available-account")
        );
        assert!(!delivery.detail.contains("均不足"));
        settings.accounts[0].login_verified = true;
        settings.auto_switch = false;
        fail_unavailable_accounts(&mut delivery, &settings);
        assert!(delivery.detail.contains("自动切换账号已关闭"));
        assert!(!delivery.detail.contains("所有可用账号"));
    }
    #[test]
    fn legacy_quota_wait_ends_at_the_original_stop_time_without_sending() {
        let mut delivery = Delivery {
            status: "sent".to_owned(),
            generation_status: Some("quota-exhausted".to_owned()),
            quota_stopped_at: Some("2026-10-18T10:44:38Z".to_owned()),
            ..Default::default()
        };
        finish_legacy_quota_wait(&mut delivery);
        assert_eq!(delivery.failed_at, delivery.quota_stopped_at);
        assert_eq!(delivery.status, "failed");
        assert!(retryable_account_failure(&delivery));
        let failed_at = delivery.failed_at.clone();
        record_generation_time(&mut delivery, "failed");
        assert_eq!(delivery.failed_at, failed_at);
    }
    #[test]
    fn generation_times_freeze_survive_restart_and_keep_the_first_receipt_through_switches() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-timing-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&directory).unwrap();
        let mut delivery = Delivery {
            status: "sent".to_owned(),
            sent_at: Some("2026-10-11T06:12:05Z".to_owned()),
            ..Default::default()
        };
        record_receipt_time(&mut delivery);
        let first = delivery.started_at.clone();
        assert_eq!(first, delivery.sent_at);
        assert!(update_generation_result(
            &mut delivery,
            &json!({"generationComplete":true,"generationStarted":true})
        ));
        let completion = delivery.completed_at.clone();
        assert!(completion.is_some());
        assert!(!update_generation_result(
            &mut delivery,
            &json!({"generationComplete":true,"generationStarted":true})
        ));
        assert_eq!(delivery.completed_at, completion);
        write_delivery(&directory, &delivery).unwrap();
        let mut resumed = read_delivery(&directory).unwrap();
        assert_eq!(resumed.started_at, first);
        assert_eq!(resumed.completed_at, completion);
        let mut backup = super::super::doubao_accounts::Accounts::default()
            .accounts
            .remove(0);
        backup.id = "backup".to_owned();
        move_to_account(&mut resumed, &backup);
        assert_eq!(resumed.started_at, first);
        assert!(resumed.completed_at.is_none());
        record_receipt_time(&mut resumed);
        assert_eq!(resumed.started_at, first);
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn final_failure_time_freezes_and_retry_resumes_the_original_clock() {
        let mut delivery = Delivery {
            started_at: Some("2026-10-11T06:12:05Z".to_owned()),
            generation_status: Some("generating".to_owned()),
            ..Default::default()
        };
        record_generation_time(&mut delivery, "failed");
        delivery.generation_status = Some("failed".to_owned());
        let failure = delivery.failed_at.clone();
        assert!(failure.is_some());
        record_generation_time(&mut delivery, "failed");
        assert_eq!(delivery.failed_at, failure);
        commit_material_resend(
            &mut delivery,
            MaterialResend::Failure,
            "prompt".to_owned(),
            1,
        );
        assert!(delivery.failed_at.is_none());
        assert_eq!(delivery.started_at.as_deref(), Some("2026-10-11T06:12:05Z"));
        let mut historical = Delivery {
            generation_status: Some("complete".to_owned()),
            completion_evidence_version: Some(2),
            ..Default::default()
        };
        update_generation_result(&mut historical, &json!({"generationComplete":true}));
        assert!(historical.completed_at.is_none()); // A later check cannot invent a past completion.
    }
    #[test]
    fn confirmation_and_failure_have_independent_budgets_with_receipt_and_restart_guards() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-resend-policy-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&directory).unwrap();
        let mut delivery = Delivery {
            status: "sent".to_owned(),
            sent_prompt: Some("original prompt".to_owned()),
            reference_count: Some(5),
            requested_duration: Some(14.0),
            selected_duration: Some(14.0),
            ..Default::default()
        };
        let confirmation = json!({"taskMatched":true,"replyComplete":true,"confirmationRequested":true,"resendAccepted":true});
        let failure = json!({"taskMatched":true,"replyComplete":true,"generationFailed":true,"retryRequested":true,"resendAccepted":true});
        assert_eq!(
            material_resend(&delivery, &confirmation),
            Some(MaterialResend::Confirmation)
        );
        let confirmation_prompt = "original prompt";
        commit_material_resend(
            &mut delivery,
            MaterialResend::Confirmation,
            confirmation_prompt.to_owned(),
            0,
        );
        write_delivery(&directory, &delivery).unwrap();
        let mut restarted = read_delivery(&directory).unwrap();
        assert_eq!(restarted.resend_prompt, restarted.sent_prompt);
        assert!(restarted.confirmation_reference_attempted);
        assert!(!restarted.failure_retry_attempted);
        assert_eq!(material_resend(&restarted, &confirmation), None);
        assert_eq!(
            material_resend(&restarted, &failure),
            Some(MaterialResend::Failure)
        );
        assert_eq!(
            material_resend(
                &restarted,
                &json!({"taskMatched":true,"replyComplete":true,"retryRequested":true,"resendAccepted":false})
            ),
            None
        );
        // A prior queue acknowledgement does not block retry after an explicit ended failure.
        restarted.generation_status = Some("generating".to_owned());
        assert_eq!(
            material_resend(&restarted, &failure),
            Some(MaterialResend::Failure)
        );
        commit_material_resend(
            &mut restarted,
            MaterialResend::Failure,
            "original prompt".to_owned(),
            1,
        );
        write_delivery(&directory, &restarted).unwrap();
        let reopened = read_delivery(&directory).unwrap();
        assert!(reopened.confirmation_reference_attempted && reopened.failure_retry_attempted);
        assert_eq!(reopened.generation_status.as_deref(), Some("retrying"));
        assert_eq!(reopened.resend_prompts, vec![confirmation_prompt]);
        assert_eq!(reopened.resend_previous_posted, Some(1));
        assert_eq!(reopened.sent_prompt.as_deref(), Some("original prompt"));
        assert_eq!(reopened.reference_count, Some(5));
        assert_eq!(reopened.selected_duration, Some(14.0));
        assert_eq!(material_resend(&reopened, &failure), None);
        assert_eq!(material_resend(&reopened, &confirmation), None);
        // Failure first still leaves one confirmation, without creating another failure allowance.
        let mut other = Delivery::default();
        commit_material_resend(
            &mut other,
            MaterialResend::Failure,
            "original prompt".to_owned(),
            1,
        );
        assert_eq!(
            material_resend(&other, &confirmation),
            Some(MaterialResend::Confirmation)
        );
        assert_eq!(material_resend(&other, &failure), None);
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn failure_retry_does_not_process_quota_streaming_unrelated_or_active_results() {
        let delivery = Delivery::default();
        let failure = json!({"taskMatched":true,"replyComplete":true,"retryRequested":true});
        for (key, value) in [
            ("taskMatched", false),
            ("replyComplete", false),
            ("generationStarted", true),
            ("generationComplete", true),
            ("quotaExhausted", true),
        ] {
            let mut blocked = failure.clone();
            blocked[key] = json!(value);
            assert_eq!(material_resend(&delivery, &blocked), None, "{key}");
        }
    }
    #[test]
    fn legacy_confirmation_keeps_one_failure_retry_and_unknown_records_stop() {
        let mut delivery = Delivery {
            reference_resend_attempted: true,
            sent_prompt: Some("original prompt".to_owned()),
            resend_prompt: Some(
                "确认，按以下提示词和本次上传的参考图直接生成视频。 original prompt".to_owned(),
            ),
            ..Default::default()
        };
        migrate_resend_policy(&mut delivery);
        assert!(delivery.confirmation_reference_attempted);
        assert!(!delivery.failure_retry_attempted);
        assert_eq!(delivery.resend_prompts.len(), 1);
        migrate_resend_policy(&mut delivery);
        assert_eq!(delivery.resend_prompts.len(), 1);
        let mut original_retry = Delivery {
            reference_resend_attempted: true,
            sent_prompt: Some("original prompt".to_owned()),
            resend_prompt: Some("original prompt".to_owned()),
            ..Default::default()
        };
        migrate_resend_policy(&mut original_retry);
        assert!(original_retry.failure_retry_attempted);
        assert!(!original_retry.confirmation_reference_attempted);
        let mut unknown = Delivery {
            reference_resend_attempted: true,
            ..Default::default()
        };
        migrate_resend_policy(&mut unknown);
        assert!(unknown.confirmation_reference_attempted && unknown.failure_retry_attempted);
    }
    #[test]
    fn quota_switch_preserves_materials_and_uses_a_new_binding_after_restart() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-accounts-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&directory).unwrap();
        let mut delivery = Delivery {
            status: "sent".to_owned(),
            conversation_url: Some("https://www.doubao.com/chat/original".to_owned()),
            sent_at: Some("first-time".to_owned()),
            sent_prompt: Some("original snapshot".to_owned()),
            reference_count: Some(3),
            requested_duration: Some(13.0),
            selected_duration: Some(15.0),
            reference_resend_attempted: true,
            generation_status: Some("quota-exhausted".to_owned()),
            ..Default::default()
        };
        write_delivery(&directory, &delivery).unwrap();
        let mut backup = super::super::doubao_accounts::Accounts::default()
            .accounts
            .remove(0);
        backup.id = "backup".to_owned();
        backup.name = "备用账号".to_owned();
        backup.identity = Some("backup identity".to_owned());
        move_to_account(&mut delivery, &backup);
        write_delivery(&directory, &delivery).unwrap();
        let mut resumed = read_delivery(&directory).unwrap();
        assert_eq!(resumed.account_id.as_deref(), Some("backup"));
        assert!(resumed.conversation_url.is_none()); // Original binding cannot reclaim ownership.
        assert!(resumed.target_id.is_none());
        assert_eq!(resumed.sent_prompt.as_deref(), Some("original snapshot"));
        assert_eq!(resumed.reference_count, Some(3));
        assert_eq!(resumed.requested_duration, Some(13.0));
        assert!(!resumed.reference_resend_attempted);
        assert!(resumed.selected_duration.is_none());
        assert_eq!(
            resumed.account_attempts[0].conversation_url.as_deref(),
            Some("https://www.doubao.com/chat/original")
        );
        resumed.status = "sent".to_owned();
        accept_conversation_url(&mut resumed, "https://www.doubao.com/chat/backup-result").unwrap();
        write_delivery(&directory, &resumed).unwrap();
        let first_backup_binding = binding_path(&directory, &resumed).unwrap();
        move_to_account(&mut resumed, &backup); // Next-day retry on the same account is another attempt.
        assert_ne!(
            binding_path(&directory, &resumed).unwrap(),
            first_backup_binding
        );
        write_delivery(&directory, &resumed).unwrap();
        assert!(read_delivery(&directory)
            .unwrap()
            .conversation_url
            .is_none());
        assert!(directory.join("绑定对话.json").exists());
        assert!(first_backup_binding.exists());
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn quota_notice_never_reroutes_a_started_or_completed_task() {
        let mut delivery = Delivery::default();
        let notice = json!({"taskMatched":true,"quotaExhausted":true});
        assert!(quota_requires_switch(&delivery, &notice));
        for status in ["generating", "complete"] {
            delivery.generation_status = Some(status.to_owned());
            assert!(!quota_requires_switch(&delivery, &notice));
        }
        delivery.generation_status = None;
        assert!(!quota_requires_switch(
            &delivery,
            &json!({"taskMatched":false,"quotaExhausted":true})
        ));
        assert!(!quota_requires_switch(
            &delivery,
            &json!({"taskMatched":true,"quotaExhausted":true,"generationStarted":true})
        ));
        delivery.generation_status = Some("unknown".to_owned());
        assert!(quota_requires_switch(
            &delivery,
            &json!({"taskMatched":true,"paidConfirmation":true})
        ));
        assert!(!quota_requires_switch(
            &delivery,
            &json!({"taskMatched":true,"paidConfirmation":true,"generationComplete":true})
        ));
    }
    #[test]
    fn quota_retry_requires_a_new_day_or_a_new_positive_check() {
        let mut settings = super::super::doubao_accounts::Accounts::default();
        let delivery = Delivery {
            attempted_accounts: vec!["default".to_owned()],
            quota_attempt_day: Some(super::super::doubao_accounts::today()),
            quota_stopped_at: Some("2026-10-11T01:00:00Z".to_owned()),
            ..Default::default()
        };
        assert_eq!(quota_attempts(&delivery, &settings).len(), 1);
        settings.accounts[0].quota_status = "available".to_owned();
        settings.accounts[0].checked_at = Some("2026-10-11T00:00:00Z".to_owned());
        assert_eq!(quota_attempts(&delivery, &settings).len(), 1);
        settings.accounts[0].checked_at = Some("2026-10-11T02:00:00Z".to_owned());
        assert!(quota_attempts(&delivery, &settings).is_empty());
        settings.accounts[0].quota_status = "unknown".to_owned();
        let tomorrow = Delivery {
            quota_attempt_day: Some("2000-01-01".to_owned()),
            ..delivery
        };
        assert!(quota_attempts(&tomorrow, &settings).is_empty());
    }
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        },
    };

    struct FixtureBrowser {
        port: u16,
        commands: Arc<Mutex<Vec<Value>>>,
        page_url: Arc<Mutex<String>>,
        other_matches: Arc<AtomicBool>,
        shared_identity: Arc<Mutex<Option<String>>>,
        page_identity: Arc<Mutex<Option<String>>>,
        has_draft: Arc<AtomicBool>,
        stopped: Arc<AtomicBool>,
        server: Option<std::thread::JoinHandle<()>>,
    }

    impl FixtureBrowser {
        fn new(existing_original: bool) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            listener.set_nonblocking(true).unwrap();
            let stopped = Arc::new(AtomicBool::new(false));
            let commands = Arc::new(Mutex::new(Vec::new()));
            let page_url = Arc::new(Mutex::new(
                "https://www.doubao.com/chat/original".to_owned(),
            ));
            let created = Arc::new(AtomicBool::new(existing_original));
            let other_matches = Arc::new(AtomicBool::new(false));
            let shared_identity = Arc::new(Mutex::new(None::<String>));
            let page_identity = Arc::new(Mutex::new(None::<String>));
            let has_draft = Arc::new(AtomicBool::new(false));
            let control_created = Arc::new(AtomicBool::new(false));
            let (shared, rendered, draft) = (
                shared_identity.clone(),
                page_identity.clone(),
                has_draft.clone(),
            );
            let other_receipt = other_matches.clone();
            let (stop, log, location) = (stopped.clone(), commands.clone(), page_url.clone());
            let server = std::thread::spawn(move || {
                let mut workers = Vec::new();
                while !stop.load(Ordering::Relaxed) {
                    let Ok((mut stream, _)) = listener.accept() else {
                        std::thread::sleep(Duration::from_millis(10));
                        continue;
                    };
                    let (created, log, location, other_receipt) = (
                        created.clone(),
                        log.clone(),
                        location.clone(),
                        other_receipt.clone(),
                    );
                    let (shared, rendered, draft, control_created) = (
                        shared.clone(),
                        rendered.clone(),
                        draft.clone(),
                        control_created.clone(),
                    );
                    workers.push(std::thread::spawn(move || {
                        stream.set_nonblocking(false).unwrap();
                        stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                        let mut peek = [0u8; 4096];
                        let size = stream.peek(&mut peek).unwrap();
                        let header = String::from_utf8_lossy(&peek[..size]);
                        if header.starts_with("GET /browser ") || header.starts_with("GET /page ") || header.starts_with("GET /other ") || header.starts_with("GET /control ") {
                            let other = header.starts_with("GET /other ");
                            let control = header.starts_with("GET /control ");
                            let mut socket = tungstenite::accept(stream).unwrap();
                            loop {
                                let raw = match socket.read() { Ok(Message::Text(raw)) => raw, Ok(Message::Close(_)) | Err(_) => break, Ok(_) => continue };
                                let request: Value = serde_json::from_str(&raw).unwrap();
                                log.lock().unwrap().push(request.clone());
                                let result = match request["method"].as_str().unwrap() {
                                    "Target.createTarget" => {
                                        if request["params"]["url"] == ACCOUNT_PAGE_URL {
                                            control_created.store(true, Ordering::Relaxed); json!({"targetId":"control"})
                                        } else { created.store(true, Ordering::Relaxed); json!({"targetId":"restored"}) }
                                    },
                                    "Target.closeTarget" => { control_created.store(false, Ordering::Relaxed); json!({"success":true}) },
                                    "Page.reload" => { if !control { *rendered.lock().unwrap() = shared.lock().unwrap().clone(); } json!({}) },
                                    "Runtime.evaluate" => {
                                        let url = if control { ACCOUNT_PAGE_URL.to_owned() } else if other { "https://www.doubao.com/chat/other".to_owned() } else { location.lock().unwrap().clone() };
                                        let matched = !other || other_receipt.load(Ordering::Relaxed);
                                        let expression = request["params"]["expression"].as_str().unwrap();
                                        let value = if expression == "location.href" { json!(url) }
                                            else if expression == "Boolean(globalThis.__aidyAccountRefreshPending)" { json!(false) }
                                            else if expression.contains(")(\"accountMenu\", ") { json!([{"identity":"橙光"},{"identity":"橙光1号"}]) }
                                            else if let Some((_, argument)) = expression.split_once(")(\"selectAccount\", ") {
                                                let payload = serde_json::Deserializer::from_str(argument).into_iter::<Value>().next().unwrap().unwrap();
                                                let name = payload["identity"].as_str().unwrap();
                                                if !["橙光", "橙光1号"].contains(&name) {
                                                    let result = json!({"exceptionDetails":{"exception":{"description":"未找到唯一的已登录备用账号，未切换。"}}});
                                                    socket.send(Message::Text(json!({"id":request["id"],"result":result}).to_string().into())).unwrap();
                                                    continue;
                                                }
                                                *shared.lock().unwrap() = Some(name.to_owned());
                                                json!(true)
                                            }
                                            else { json!({"url":url,"editor":true,"login":false,"accountIdentity":if control { shared.lock().unwrap().clone() } else { rendered.lock().unwrap().clone() },"taskMatched":matched,"accepted":matched,"matchedReferenceCount":2,"text":if !control && draft.load(Ordering::Relaxed) {"用户草稿"} else {""},"count":0,"userMessageCount":0}) };
                                        json!({"result":{"value":value}})
                                    },
                                    _ => json!({}),
                                };
                                if socket.send(Message::Text(json!({"id":request["id"],"result":result}).to_string().into())).is_err() { break; }
                            }
                        } else {
                            let mut raw = Vec::new();
                            loop { let mut byte = [0]; if stream.read_exact(&mut byte).is_err() { return; } raw.push(byte[0]); if raw.ends_with(b"\r\n\r\n") { break; } }
                            let mut tabs = vec![json!({"id":"user-tab","type":"page","url":"https://www.doubao.com/chat/other","webSocketDebuggerUrl":format!("ws://127.0.0.1:{port}/other")})];
                            if created.load(Ordering::Relaxed) { tabs.push(json!({"id":"restored","type":"page","url":*location.lock().unwrap(),"webSocketDebuggerUrl":format!("ws://127.0.0.1:{port}/page")})); }
                            if control_created.load(Ordering::Relaxed) { tabs.push(json!({"id":"control","type":"page","url":ACCOUNT_PAGE_URL,"webSocketDebuggerUrl":format!("ws://127.0.0.1:{port}/control")})); }
                            let value = if raw.starts_with(b"GET /json/version ") { json!({"webSocketDebuggerUrl":format!("ws://127.0.0.1:{port}/browser")}) } else { json!(tabs) };
                            let body = value.to_string();
                            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
                        }
                    }));
                }
                for worker in workers {
                    worker.join().unwrap();
                }
            });
            Self {
                port,
                commands,
                page_url,
                other_matches,
                shared_identity,
                page_identity,
                has_draft,
                stopped,
                server: Some(server),
            }
        }
        fn client(&self) -> reqwest::blocking::Client {
            reqwest::blocking::Client::builder()
                .no_proxy()
                .build()
                .unwrap()
        }
    }

    impl Drop for FixtureBrowser {
        fn drop(&mut self) {
            self.stopped.store(true, Ordering::Relaxed);
            self.server.take().unwrap().join().unwrap();
        }
    }

    #[test]
    fn repeated_account_verification_reuses_one_page_and_preserves_task_drafts() {
        let browser = FixtureBrowser::new(true);
        *browser.shared_identity.lock().unwrap() = Some("橙光".to_owned());
        browser.has_draft.store(true, Ordering::Relaxed);
        let client = browser.client();
        for expected in ["橙光", "橙光1号", "橙光"] {
            *browser.shared_identity.lock().unwrap() = Some(expected.to_owned());
            let identity = with_fresh_account_page(&client, browser.port, |cdp| {
                Ok(cdp.page("inspect", json!({}))?["accountIdentity"].clone())
            })
            .unwrap();
            assert_eq!(identity, expected);
            // Simulate the process losing its in-memory cache. The URL marker
            // must recover the existing page rather than opening another one.
            ACCOUNT_VERIFICATION_TABS
                .lock()
                .unwrap()
                .remove(&format!("ws://127.0.0.1:{}/browser", browser.port));
        }
        assert!(browser.has_draft.load(Ordering::Relaxed));
        assert_eq!(
            *browser.page_url.lock().unwrap(),
            "https://www.doubao.com/chat/original"
        );
        let commands = browser.commands.lock().unwrap();
        assert_eq!(
            commands
                .iter()
                .filter(|cmd| cmd["method"] == "Target.createTarget")
                .count(),
            1
        );
        assert_eq!(
            commands
                .iter()
                .filter(|cmd| cmd["method"] == "Page.reload")
                .count(),
            2
        );
        assert!(!commands.iter().any(|cmd| matches!(
            cmd["method"].as_str(),
            Some(
                "Target.closeTarget"
                    | "Page.navigate"
                    | "Page.bringToFront"
                    | "Input.insertText"
                    | "DOM.setFileInputFiles"
            )
        )));
        let tabs = vec![
            json!({"id":"control","type":"page","url":ACCOUNT_PAGE_URL,"webSocketDebuggerUrl":format!("ws://127.0.0.1:{}/control", browser.port)}),
        ];
        assert!(empty_send_tab(&tabs, "https://www.doubao.com/chat/").is_none());
    }

    #[test]
    fn shared_session_switches_back_before_reusing_a_stale_original_task_tab() {
        let browser = FixtureBrowser::new(true);
        *browser.shared_identity.lock().unwrap() = Some("橙光1号".to_owned());
        *browser.page_identity.lock().unwrap() = Some("橙光".to_owned());
        let mut delivery = Delivery {
            status: "sent".to_owned(),
            account_identity: Some("橙光".to_owned()),
            conversation_url: Some("https://www.doubao.com/chat/original".to_owned()),
            reference_count: Some(2),
            sent_prompt: Some("完整原提示词".to_owned()),
            ..Default::default()
        };
        let cdp = connect_task_tab(&browser.client(), browser.port, &mut delivery, None).unwrap();
        assert_eq!(
            browser.shared_identity.lock().unwrap().as_deref(),
            Some("橙光")
        );
        assert_eq!(cdp.expected_account_identity.as_deref(), Some("橙光"));
        assert_eq!(
            cdp.expected_conversation_url.as_deref(),
            Some("https://www.doubao.com/chat/original")
        );
        assert_eq!(delivery.reference_count, Some(2));
        assert_eq!(delivery.sent_prompt.as_deref(), Some("完整原提示词"));
        drop(cdp);
        let commands = browser.commands.lock().unwrap();
        assert_eq!(
            commands
                .iter()
                .filter(|cmd| cmd["method"] == "Target.createTarget")
                .count(),
            1
        );
        assert!(!commands
            .iter()
            .any(|cmd| cmd["method"] == "Target.closeTarget"
                && cmd["params"]["targetId"] == "control"));
        assert!(commands.iter().any(|cmd| cmd["method"] == "Page.reload"));
        assert!(!commands
            .iter()
            .any(|cmd| cmd["method"].as_str().is_some_and(
                |method| method.starts_with("Input.") || method == "DOM.setFileInputFiles"
            )));
    }

    #[test]
    fn unavailable_shared_account_keeps_verification_page_without_operating_task() {
        let browser = FixtureBrowser::new(true);
        *browser.shared_identity.lock().unwrap() = Some("橙光".to_owned());
        let mut delivery = Delivery {
            account_identity: Some("已失效账号".to_owned()),
            conversation_url: Some("https://www.doubao.com/chat/original".to_owned()),
            ..Default::default()
        };
        assert!(
            connect_task_tab(&browser.client(), browser.port, &mut delivery, None)
                .err()
                .unwrap()
                .contains("未找到唯一")
        );
        assert_eq!(
            browser.shared_identity.lock().unwrap().as_deref(),
            Some("橙光")
        );
        let commands = browser.commands.lock().unwrap();
        assert!(!commands
            .iter()
            .any(|cmd| cmd["method"] == "Target.closeTarget"));
        assert!(!commands
            .iter()
            .any(|cmd| cmd["method"] == "Page.reload" || cmd["method"] == "Page.navigate"));
    }

    #[test]
    fn shared_account_recovery_preserves_an_unsent_draft() {
        let browser = FixtureBrowser::new(true);
        *browser.shared_identity.lock().unwrap() = Some("橙光1号".to_owned());
        *browser.page_identity.lock().unwrap() = Some("橙光".to_owned());
        browser.has_draft.store(true, Ordering::Relaxed);
        let mut delivery = Delivery {
            account_identity: Some("橙光".to_owned()),
            conversation_url: Some("https://www.doubao.com/chat/original".to_owned()),
            ..Default::default()
        };
        assert!(
            connect_task_tab(&browser.client(), browser.port, &mut delivery, None)
                .err()
                .unwrap()
                .contains("草稿")
        );
        assert!(browser.has_draft.load(Ordering::Relaxed));
        assert!(!browser
            .commands
            .lock()
            .unwrap()
            .iter()
            .any(|cmd| cmd["method"] == "Page.reload"));
    }

    #[test]
    fn temporary_receipts_do_not_create_bindings_or_restore_homepages() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-provisional-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&directory).unwrap();
        let browser = FixtureBrowser::new(false);
        let mut delivery = Delivery {
            status: "sent".to_owned(),
            ..Default::default()
        };
        for url in [
            "https://www.doubao.com/chat",
            "https://www.doubao.com/chat/local_123",
        ] {
            assert!(accept_conversation_url(&mut delivery, url).is_err());
            assert!(delivery.conversation_url.is_none());
            delivery.conversation_url = Some(url.to_owned());
            write_delivery(&directory, &delivery).unwrap();
            assert!(!directory.join("绑定对话.json").exists());
            assert!(connect_task_tab(
                &browser.client(),
                browser.port,
                &mut delivery,
                Some(&directory)
            )
            .is_err());
            delivery.conversation_url = None;
        }
        assert!(browser.commands.lock().unwrap().is_empty());
        accept_conversation_url(
            &mut delivery,
            "https://www.doubao.com/chat/38446616209621762",
        )
        .unwrap();
        write_delivery(&directory, &delivery).unwrap();
        assert_eq!(
            read_delivery(&directory).unwrap().conversation_url,
            delivery.conversation_url
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn loading_restore_is_reused_across_retries_and_restart() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-restoring-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&directory).unwrap();
        let browser = FixtureBrowser::new(false);
        *browser.page_url.lock().unwrap() = "about:blank".to_owned();
        let mut delivery = Delivery {
            status: "sent".to_owned(),
            conversation_url: Some("https://www.doubao.com/chat/original".to_owned()),
            ..Default::default()
        };
        assert!(connect_task_tab_with_timeout(
            &browser.client(),
            browser.port,
            &mut delivery,
            Some(&directory),
            Duration::from_millis(50)
        )
        .is_err());
        let mut resumed = read_delivery(&directory).unwrap();
        RESTORING_TABS.lock().unwrap().remove(&format!(
            "{}:https://www.doubao.com/chat/original",
            browser.port
        ));
        assert!(connect_task_tab_with_timeout(
            &browser.client(),
            browser.port,
            &mut resumed,
            Some(&directory),
            Duration::from_millis(50)
        )
        .is_err());
        *browser.page_url.lock().unwrap() = "https://www.doubao.com/chat/original".to_owned();
        drop(
            connect_task_tab(
                &browser.client(),
                browser.port,
                &mut resumed,
                Some(&directory),
            )
            .unwrap(),
        );
        assert_eq!(resumed.target_id.as_deref(), Some("restored"));
        assert_eq!(
            browser
                .commands
                .lock()
                .unwrap()
                .iter()
                .filter(|cmd| cmd["method"] == "Target.createTarget")
                .count(),
            1
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn legacy_temporary_binding_promotes_only_a_verified_unique_receipt() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-promote-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("提示词.txt"), "fixture prompt").unwrap();
        fs::write(
            directory.join("绑定对话.json"),
            br#"{"conversationUrl":"https://www.doubao.com/chat/local_123"}"#,
        )
        .unwrap();
        let browser = FixtureBrowser::new(true);
        // Both conversations have the same mock receipt: ambiguity must stop.
        browser.other_matches.store(true, Ordering::Relaxed);
        let mut delivery = Delivery {
            status: "sent".to_owned(),
            conversation_url: Some("https://www.doubao.com/chat/local_123".to_owned()),
            reference_count: Some(2),
            ..Default::default()
        };
        assert!(repair_provisional_binding(
            &browser.client(),
            browser.port,
            &directory,
            &mut delivery
        )
        .is_err());
        assert!(delivery
            .conversation_url
            .as_deref()
            .unwrap()
            .contains("local_"));
        // A mismatched reference count is never sufficient for migration.
        delivery.reference_count = Some(3);
        assert!(repair_provisional_binding(
            &browser.client(),
            browser.port,
            &directory,
            &mut delivery
        )
        .is_err());
        delivery.reference_count = Some(2);
        browser.other_matches.store(false, Ordering::Relaxed);
        repair_provisional_binding(&browser.client(), browser.port, &directory, &mut delivery)
            .unwrap();
        assert_eq!(
            delivery.conversation_url.as_deref(),
            Some("https://www.doubao.com/chat/original")
        );
        assert_eq!(
            read_delivery(&directory).unwrap().conversation_url,
            delivery.conversation_url
        );
        assert!(
            accept_conversation_url(&mut delivery, "https://www.doubao.com/chat/other").is_err()
        );
        assert!(!browser
            .commands
            .lock()
            .unwrap()
            .iter()
            .any(|cmd| cmd["method"] == "Target.createTarget"));
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn startup_homepage_can_be_reused_for_a_single_send() {
        let browser = FixtureBrowser::new(true);
        *browser.page_url.lock().unwrap() = "https://www.doubao.com/chat".to_owned();
        let tabs = vec![
            json!({"id":"homepage","type":"page","url":"https://www.doubao.com/chat","webSocketDebuggerUrl":format!("ws://127.0.0.1:{}/page", browser.port)}),
        ];
        assert_eq!(
            empty_send_tab(&tabs, "https://www.doubao.com/chat").unwrap()["id"],
            "homepage"
        );
        assert_eq!(
            empty_send_tab(&tabs, "https://www.doubao.com/chat/").unwrap()["id"],
            "homepage"
        );
        assert!(empty_send_tab(&tabs, "https://www.doubao.com/chat/original").is_none());
    }

    #[test]
    fn navigated_or_closed_task_tab_is_restored_in_background_without_touching_user_tab() {
        let browser = FixtureBrowser::new(false);
        let mut delivery = Delivery {
            status: "sent".to_owned(),
            target_id: Some("user-tab".to_owned()),
            conversation_url: Some("https://www.doubao.com/chat/original".to_owned()),
            reference_resend_attempted: true,
            ..Default::default()
        };
        let cdp = connect_task_tab(&browser.client(), browser.port, &mut delivery, None).unwrap();
        assert_eq!(delivery.target_id.as_deref(), Some("restored"));
        assert_eq!(
            delivery.conversation_url.as_deref(),
            Some("https://www.doubao.com/chat/original")
        );
        assert!(delivery.reference_resend_attempted);
        assert_eq!(cdp.expected_conversation_url, delivery.conversation_url);
        drop(cdp);
        let commands = browser.commands.lock().unwrap();
        let created = commands
            .iter()
            .find(|cmd| cmd["method"] == "Target.createTarget")
            .unwrap();
        assert_eq!(
            created["params"],
            json!({"url":"https://www.doubao.com/chat/original","background":true})
        );
        assert!(!commands.iter().any(|cmd| matches!(
            cmd["method"].as_str(),
            Some("Page.navigate" | "Page.bringToFront" | "Target.activateTarget")
        )));
    }

    #[test]
    fn original_tab_is_reused_and_unbound_tasks_never_guess_a_conversation() {
        let browser = FixtureBrowser::new(true);
        let mut delivery = Delivery {
            status: "sent".to_owned(),
            target_id: Some("user-tab".to_owned()),
            conversation_url: Some("https://www.doubao.com/chat/original".to_owned()),
            ..Default::default()
        };
        drop(connect_task_tab(&browser.client(), browser.port, &mut delivery, None).unwrap());
        assert_eq!(delivery.target_id.as_deref(), Some("restored"));
        let commands = std::mem::take(&mut *browser.commands.lock().unwrap());
        assert_eq!(commands.len(), 1);
        assert_eq!(commands[0]["method"], "Emulation.setFocusEmulationEnabled");
        let mut unbound = Delivery {
            status: "uncertain".to_owned(),
            ..Default::default()
        };
        assert!(
            connect_task_tab(&browser.client(), browser.port, &mut unbound, None)
                .err()
                .unwrap()
                .contains("原对话")
        );
        assert!(browser.commands.lock().unwrap().is_empty());
    }

    #[test]
    fn background_page_connections_keep_rendering_without_activating_windows() {
        let browser = FixtureBrowser::new(true);
        drop(Cdp::connect(&format!("ws://127.0.0.1:{}/page", browser.port)).unwrap());
        drop(Cdp::connect(&format!("ws://127.0.0.1:{}/browser", browser.port)).unwrap());
        let commands = browser.commands.lock().unwrap();
        assert_eq!(commands.len(), 1);
        assert_eq!(commands[0]["method"], "Emulation.setFocusEmulationEnabled");
        assert_eq!(commands[0]["params"]["enabled"], true);
    }

    #[test]
    fn bound_cdp_blocks_input_and_upload_after_navigation() {
        let browser = FixtureBrowser::new(true);
        let mut delivery = Delivery {
            conversation_url: Some("https://www.doubao.com/chat/original".to_owned()),
            ..Default::default()
        };
        let mut cdp =
            connect_task_tab(&browser.client(), browser.port, &mut delivery, None).unwrap();
        *browser.page_url.lock().unwrap() = "https://www.doubao.com/chat/other".to_owned();
        assert!(cdp
            .call("Input.insertText", json!({"text":"prompt"}))
            .is_err());
        assert!(cdp
            .call("DOM.setFileInputFiles", json!({"files":["reference.png"]}))
            .is_err());
        drop(cdp);
        assert!(browser.commands.lock().unwrap().iter().all(|cmd| matches!(
            cmd["method"].as_str(),
            Some("Runtime.evaluate" | "Emulation.setFocusEmulationEnabled")
        )));
    }

    #[test]
    fn reused_tabs_cannot_rebind_a_task_to_another_conversation() {
        let mut delivery = Delivery {
            status: "sent".to_owned(),
            target_id: Some("reused-tab".to_owned()),
            conversation_url: Some("https://www.doubao.com/chat/original".to_owned()),
            ..Default::default()
        };
        assert!(
            accept_conversation_url(&mut delivery, "https://www.doubao.com/chat/other").is_err()
        );
        assert_eq!(
            delivery.conversation_url.as_deref(),
            Some("https://www.doubao.com/chat/original")
        );
        let tabs = vec![
            json!({"id":"reused-tab","type":"page","url":"https://www.doubao.com/chat/other"}),
            json!({"id":"original-new-tab","type":"page","url":"https://www.doubao.com/chat/original"}),
        ];
        assert_eq!(
            task_tab(&tabs, &delivery).unwrap()["id"],
            "original-new-tab"
        );
        assert!(task_tab(&tabs[..1], &delivery).is_none());
        assert!(
            accept_conversation_url(&mut delivery, "https://www.doubao.com/chat/original").is_ok()
        );
    }

    #[test]
    fn immutable_binding_restores_legacy_overwrites_and_rejects_new_ones() {
        let directory = std::env::temp_dir().join(format!("aidy-binding-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let original = Delivery {
            status: "sent".to_owned(),
            conversation_url: Some("https://www.doubao.com/chat/original".to_owned()),
            ..Default::default()
        };
        write_delivery(&directory, &original).unwrap();
        let wrong = Delivery {
            conversation_url: Some("https://www.doubao.com/chat/other".to_owned()),
            ..original
        };
        assert!(write_delivery(&directory, &wrong).is_err());
        fs::write(
            directory.join("发送记录.json"),
            serde_json::to_vec(&wrong).unwrap(),
        )
        .unwrap();
        assert_eq!(
            read_delivery(&directory)
                .unwrap()
                .conversation_url
                .as_deref(),
            Some("https://www.doubao.com/chat/original")
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn generation_result_refresh_handles_late_completion_and_preserves_it() {
        let mut delivery = Delivery {
            status: "uncertain".to_owned(),
            generation_status: Some("unknown".to_owned()),
            reference_resend_attempted: true,
            ..Default::default()
        };
        assert!(!update_generation_result(&mut delivery, &json!({})));
        assert!(update_generation_result(
            &mut delivery,
            &json!({"generationStarted": true})
        ));
        assert_eq!(delivery.status, "sent");
        assert_eq!(delivery.generation_status.as_deref(), Some("generating"));
        assert!(delivery.reference_resend_attempted);
        assert!(!update_generation_result(
            &mut delivery,
            &json!({"generationStarted": true})
        ));
        assert!(update_generation_result(
            &mut delivery,
            &json!({"generationStarted": true, "generationComplete": true})
        ));
        assert_eq!(delivery.generation_status.as_deref(), Some("complete"));
        assert_eq!(delivery.completion_evidence_version, Some(2));
        assert!(!update_generation_result(
            &mut delivery,
            &json!({"generationFailed": true})
        ));
        assert_eq!(delivery.generation_status.as_deref(), Some("complete"));
    }

    #[test]
    fn legacy_completions_are_revalidated_without_resubmitting() {
        let mut delivery = Delivery {
            status: "sent".to_owned(),
            generation_status: Some("complete".to_owned()),
            reference_resend_attempted: true,
            ..Default::default()
        };
        assert!(!update_generation_result(&mut delivery, &json!({})));
        assert!(update_generation_result(
            &mut delivery,
            &json!({"taskMatched": true, "generationStarted": true})
        ));
        assert_eq!(delivery.generation_status.as_deref(), Some("generating"));
        assert_eq!(delivery.completion_evidence_version, None);
        assert!(delivery.reference_resend_attempted);
        delivery.generation_status = Some("complete".to_owned());
        assert!(update_generation_result(
            &mut delivery,
            &json!({"generationComplete": true})
        ));
        assert_eq!(delivery.completion_evidence_version, Some(2));
        assert!(!update_generation_result(
            &mut delivery,
            &json!({"generationStarted": true})
        ));
        delivery.completion_evidence_version = None;
        assert!(update_generation_result(
            &mut delivery,
            &json!({"taskMatched": true, "replyComplete": true})
        ));
        assert_eq!(delivery.generation_status.as_deref(), Some("unknown"));
    }

    #[test]
    fn webpage_duration_never_shortens_a_shot() {
        assert_eq!(
            duration_choice(13.0, &[4.0, 10.0, 13.0, 15.0]).unwrap(),
            13.0
        );
        assert_eq!(duration_choice(13.0, &[15.0, 5.0, 10.0]).unwrap(), 15.0);
        assert_eq!(duration_choice(12.5, &[12.0, 13.0, 14.0]).unwrap(), 13.0);
        assert!(duration_choice(16.0, &[4.0, 10.0, 15.0])
            .unwrap_err()
            .contains("拆分"));
        assert!(duration_choice(13.0, &[]).is_err());
        assert!(duration_choice(f64::NAN, &[15.0]).is_err());
    }

    #[test]
    fn delivery_record_survives_restart_and_corruption_does_not_allow_resubmit() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-delivery-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        fs::create_dir_all(&directory).unwrap();
        assert_eq!(read_delivery(&directory).unwrap().status, "pending");
        let sent = Delivery {
            status: "sent".to_owned(),
            target_id: Some("original-tab".to_owned()),
            sent_at: Some("test-time".to_owned()),
            ..Default::default()
        };
        write_delivery(&directory, &sent).unwrap();
        let reopened = read_delivery(&directory).unwrap();
        assert_eq!(reopened.status, "sent");
        assert_eq!(reopened.target_id, sent.target_id);
        let confirming = Delivery {
            status: "sent".to_owned(),
            confirmation_attempted: true,
            generation_status: Some("confirming".to_owned()),
            sent_prompt: Some("actual sent prompt".to_owned()),
            ..Default::default()
        };
        write_delivery(&directory, &confirming).unwrap();
        let restarted = read_delivery(&directory).unwrap();
        assert!(restarted.confirmation_attempted);
        assert_eq!(restarted.sent_prompt, confirming.sent_prompt);
        assert_eq!(restarted.generation_status.as_deref(), Some("confirming"));
        assert!(!restarted.reference_resend_attempted); // Legacy text confirmation permits one material resend.
        let resent = Delivery {
            reference_resend_attempted: true,
            resend_prompt: restarted.sent_prompt.clone(),
            resend_previous_posted: Some(1),
            reference_count: Some(4),
            requested_duration: Some(13.0),
            selected_duration: Some(15.0),
            ..restarted
        };
        write_delivery(&directory, &resent).unwrap();
        let reopened = read_delivery(&directory).unwrap();
        assert!(reopened.reference_resend_attempted);
        assert_eq!(reopened.resend_prompt, resent.resend_prompt);
        assert_eq!(reopened.resend_previous_posted, Some(1));
        assert_eq!(reopened.reference_count, Some(4));
        assert_eq!(reopened.requested_duration, Some(13.0));
        assert_eq!(reopened.selected_duration, Some(15.0));
        let interrupted = Delivery {
            status: "sending".to_owned(),
            ..Default::default()
        };
        write_delivery(&directory, &interrupted).unwrap();
        assert_eq!(read_delivery(&directory).unwrap().status, "sending");
        fs::write(directory.join("发送记录.json"), b"{").unwrap();
        assert!(read_delivery(&directory).is_err());
        fs::write(
            directory.join("发送记录.json"),
            br#"{"status":"unknown","detail":""}"#,
        )
        .unwrap();
        assert!(read_delivery(&directory).is_err());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn detects_missing_references_and_orders_exported_images() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-upload-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        let images = directory.join("镜号01");
        fs::create_dir_all(&images).unwrap();
        fs::write(images.join("02-reference.png"), b"fixture").unwrap();
        fs::write(images.join("01-reference.jpg"), b"fixture").unwrap();
        fs::write(images.join("ignore.txt"), b"fixture").unwrap();
        let files = saved_images(&directory).unwrap();
        assert_eq!(files.len(), 2);
        assert!(files[0].ends_with("01-reference.jpg"));
        assert!(files[1].ends_with("02-reference.png"));
        fs::remove_dir_all(directory).unwrap();
    }
}
