use super::*;
use base64::Engine;

const SCRIPT: &str = include_str!("doubao_image_page.js");
const MODEL: &str = "Seedream 5.5";
const RATIOS: &[&str] = &[
    "", "自动", "9:16", "2:3", "3:4", "1:1", "4:3", "3:2", "16:9",
];

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImageTask {
    prompt: String,
    ratio: String,
    files: Vec<String>,
    project_id: Option<String>,
    #[serde(default)]
    paths: Vec<String>,
    #[serde(default)]
    result_keys: Vec<String>,
}

pub(super) struct ImageViewport {
    pub(super) scale: f64,
    insets: (f64, f64),
    window_size: (f64, f64),
}

fn image_window_size(window: &Value) -> Result<(f64, f64), String> {
    let bounds = &window["bounds"];
    match (bounds["width"].as_f64(), bounds["height"].as_f64()) {
        (Some(width), Some(height)) if width > 0.0 && height > 0.0 => Ok((width, height)),
        _ => Err("无法读取豆包窗口尺寸，未改变页面布局。".to_owned()),
    }
}

impl Cdp {
    fn prepare_image_viewport(&mut self) -> Result<(), String> {
        if self.image_viewport.is_none() {
            let window = self.call("Browser.getWindowForTarget", json!({}))?;
            let size = image_window_size(&window)?;
            let dimensions = self
                .evaluate("({outerWidth,outerHeight,innerWidth,innerHeight})".to_owned())?;
            let inset = |outer: &str, inner: &str| -> Result<f64, String> {
                let outer = dimensions[outer].as_f64().ok_or("豆包页面尺寸尚未就绪。")?;
                let inner = dimensions[inner].as_f64().ok_or("豆包页面尺寸尚未就绪。")?;
                Ok((outer - inner).max(0.0))
            };
            self.fit_image_viewport(
                size,
                (
                    inset("outerWidth", "innerWidth")?,
                    inset("outerHeight", "innerHeight")?,
                ),
            )?;
        }
        Ok(())
    }

    fn fit_image_viewport(&mut self, size: (f64, f64), insets: (f64, f64)) -> Result<(), String> {
        // Preserve the toolbar layout, but fit the whole page in the native
        // content area. Do not enlarge the visible widget beyond its window.
        let scale = ((size.0 - insets.0).max(1.0) / 1440.0)
            .min((size.1 - insets.1).max(1.0) / 900.0)
            .min(1.0);
        if self.image_viewport.as_ref().is_none_or(|v| v.scale != scale) {
            self.call(
                "Emulation.setDeviceMetricsOverride",
                json!({"width":1440,"height":900,"deviceScaleFactor":0,"mobile":false,
                    "scale":scale,"dontSetVisibleSize":true}),
            )?;
        }
        self.image_viewport = Some(ImageViewport {
            scale,
            insets,
            window_size: size,
        });
        Ok(())
    }

    pub(super) fn image_page(&mut self, action: &str, mut payload: Value) -> Result<Value, String> {
        if let Some(viewport) = &self.image_viewport {
            let previous_size = viewport.window_size;
            let insets = viewport.insets;
            let window = self.call("Browser.getWindowForTarget", json!({}))?;
            let size = image_window_size(&window)?;
            if size != previous_size {
                self.fit_image_viewport(size, insets)?;
            }
        }
        if let Some(url) = &self.expected_conversation_url {
            payload["expectedConversationUrl"] = json!(url);
        }
        if let Some(identity) = &self.expected_account_identity {
            payload["expectedAccountIdentity"] = json!(identity);
        }
        self.evaluate(format!("(() => {{ if(location.protocol!=='https:'||!['www.doubao.com','doubao.com'].includes(location.hostname))throw Error('豆包标签页地址不符，已停止。');return ({SCRIPT})({}, {}, ({PAGE_SCRIPT})); }})()",json!(action),payload))
    }
}

fn notify(app: &AppHandle, id: &str, message: &str) {
    let _ = app.emit(
        "doubao-image-progress",
        json!({"requestId":id,"message":message}),
    );
}
fn save_task(directory: &Path, task: &ImageTask) -> Result<(), String> {
    super::super::project_storage::atomic_write(
        &directory.join("图片任务.json"),
        &serde_json::to_vec_pretty(task).map_err(|e| e.to_string())?,
    )
}
pub(crate) fn directory(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if id.is_empty()
        || id.len() > 100
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err("豆包图片任务编号无效。".to_owned());
    }
    Ok(app_data_directory(app)?
        .join("doubao-image-requests")
        .join(id))
}
fn prepare(app: &AppHandle, input: &ImageGenerationInput, id: &str) -> Result<PathBuf, String> {
    let dir = directory(app, id)?;
    if dir.join("图片任务.json").exists() {
        let task: ImageTask = serde_json::from_slice(
            &fs::read(dir.join("图片任务.json")).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        if input.project_id != task.project_id {
            return Err("图片任务不属于当前项目。".to_owned());
        }
        return Ok(dir);
    }
    if input.prompt.trim().is_empty() {
        return Err("请填写图片提示词。".to_owned());
    }
    if input.reference_images.len() > MAX_REFERENCE_IMAGES {
        return Err("图片参考素材数量过多。".to_owned());
    }
    if !RATIOS.contains(&input.ratio.as_deref().unwrap_or("")) {
        return Err("豆包网页不支持该图片比例。".to_owned());
    }
    if input
        .image_size
        .as_deref()
        .is_some_and(|value| !value.is_empty())
    {
        return Err("豆包图片质量请设为自动。".to_owned());
    }
    let refs = dir.join("references");
    fs::create_dir_all(&refs).map_err(|e| e.to_string())?;
    let mut files = Vec::new();
    for (index, data) in input.reference_images.iter().enumerate() {
        let (mime, bytes) = decode_image_data_url(data)?;
        let ext = generated_image_extension(&mime, &bytes)?;
        let path = refs.join(format!("{:02}.{ext}", index + 1));
        fs::write(&path, bytes).map_err(|e| e.to_string())?;
        files.push(path.to_string_lossy().into_owned());
    }
    let task = ImageTask {
        prompt: input.prompt.clone(),
        ratio: input
            .ratio
            .clone()
            .filter(|r| !r.is_empty())
            .unwrap_or_else(|| "自动".to_owned()),
        files,
        project_id: input.project_id.clone(),
        paths: vec![],
        result_keys: vec![],
    };
    save_task(&dir, &task)?;
    Ok(dir)
}
fn read_task(dir: &Path) -> Result<ImageTask, String> {
    serde_json::from_slice(&fs::read(dir.join("图片任务.json")).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

fn account_available(account: &super::super::doubao_accounts::Account) -> bool {
    !account.deleted
        && account.enabled
        && account.login_verified
        && account.image_exhausted_on.as_deref()
            != Some(super::super::doubao_accounts::today().as_str())
}
fn record_quota(app: &AppHandle, id: &str, state: &Value) -> Result<(), String> {
    super::super::doubao_accounts::update(app, |settings| {
        if let Some(account) = settings.accounts.iter_mut().find(|a| a.id == id) {
            account.image_quota_status = state["status"].as_str().map(str::to_owned);
            account.image_remaining = state["remaining"].as_u64();
            if state["status"] == "exhausted" {
                account.image_exhausted_on = Some(super::super::doubao_accounts::today());
            } else if state["status"] == "available" {
                account.image_exhausted_on = None;
            }
        }
        Ok(())
    })
}
fn choose(cdp: &mut Cdp, action: &str, payload: Value, timeout: u64) -> Result<(), String> {
    let start = Instant::now();
    while cdp.image_page(action, payload.clone())? != true {
        if start.elapsed() > Duration::from_secs(timeout) {
            return Err(format!(
                "豆包图片设置未就绪（{action}），未发送。请检查网页。"
            ));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    Ok(())
}

fn save_mode_diagnostics(
    cdp: &mut Cdp,
    dir: &Path,
    id: &str,
    attempt: &str,
    elapsed: Duration,
) -> Result<PathBuf, String> {
    let directory = dir.join("diagnostics");
    fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    let page = cdp
        .image_page("modeDiagnostics", json!({}))
        .unwrap_or_else(|error| json!({"inspectionError":error}));
    let screenshot = directory.join(format!("image-mode-{attempt}.png"));
    let screenshot_result = cdp
        .call(
            "Page.captureScreenshot",
            json!({"format":"png","captureBeyondViewport":false}),
        )
        .and_then(|result| {
            let data = result["data"].as_str().ok_or("截图未返回图片数据。")?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(data)
                .map_err(|e| e.to_string())?;
            super::super::project_storage::atomic_write(&screenshot, &bytes)
        });
    let record = json!({"requestId":id,"stage":"image-mode","capturedAt":Utc::now().to_rfc3339(),
        "waitLimitSeconds":30,"elapsedMs":elapsed.as_millis(),"page":page,
        "screenshot":if screenshot_result.is_ok() {Some(screenshot.to_string_lossy().into_owned())} else {None},
        "screenshotError":screenshot_result.err()});
    let path = directory.join(format!("image-mode-{attempt}.json"));
    super::super::project_storage::atomic_write(
        &path,
        &serde_json::to_vec_pretty(&record).map_err(|e| e.to_string())?,
    )?;
    Ok(path)
}

fn prepare_image_mode(cdp: &mut Cdp, dir: &Path, id: &str) -> Result<(), String> {
    cdp.prepare_image_viewport()?;
    let attempt = Utc::now()
        .timestamp_nanos_opt()
        .unwrap_or_default()
        .to_string();
    let start = Instant::now();
    loop {
        if cdp.image_page("mode", json!({"modeAttempt":attempt}))? == true {
            return Ok(());
        }
        if start.elapsed() >= Duration::from_secs(30) {
            let diagnostic = match save_mode_diagnostics(cdp, dir, id, &attempt, start.elapsed()) {
                Ok(path) => format!("\n页面诊断：{}", path.display()),
                Err(error) => format!("\n页面诊断保存失败：{error}"),
            };
            return Err(format!("豆包图片准备失败：等待图像生成模式就绪超过 30 秒，未发送。可重新准备并发送原任务。{diagnostic}"));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

// false means no account slot is available yet; keep the task pending for the next poll.
fn submit(app: &AppHandle, dir: &Path, id: &str, url: &str) -> Result<bool, String> {
    ensure_isolated_accounts(app)?;
    let task = read_task(dir)?;
    let mut delivery = read_delivery(dir)?;
    if ["sent", "sending", "uncertain"].contains(&delivery.status.as_str()) {
        return Ok(true);
    }
    if delivery.generation_status.as_deref() == Some("failed")
        && !retryable_account_failure(&delivery)
    {
        return Err(delivery.detail);
    }
    if retryable_account_failure(&delivery) {
        delivery.status = "pending".to_owned();
        delivery.generation_status = None;
        delivery.failure_code = None;
        delivery.failed_at = None;
    }

    let settings = super::super::doubao_accounts::read(app)?;
    let today = super::super::doubao_accounts::today();
    if delivery.quota_attempt_day.as_deref() != Some(&today) {
        delivery.attempted_accounts.clear();
        delivery.quota_attempt_day = Some(today);
    }
    let eligible: Vec<_> = settings
        .accounts
        .iter()
        .filter(|a| !a.deleted && a.enabled && a.login_verified)
        .collect();
    let eligible = if settings.auto_switch {
        eligible
    } else {
        eligible.into_iter().take(1).collect()
    };
    let mut candidates: Vec<_> = eligible
        .into_iter()
        .filter(|a| account_available(a) && !delivery.attempted_accounts.contains(&a.id))
        .cloned()
        .collect();
    if candidates.is_empty() {
        return stop_allocation(
            app,
            dir,
            id,
            &mut delivery,
            "no-available-account",
            pool::unavailable_message(&settings, "image"),
        );
    }
    while !candidates.is_empty() {
        let Some(account) = pool::reserve(app, dir, "image", &candidates)? else {
            notify(
                app,
                id,
                "正在等待账号生图名额，每个账号最多同时处理 20 个图片任务…",
            );
            return Ok(false);
        };
        candidates.retain(|candidate| candidate.id != account.id);
        // Only exhausted accounts are skipped. A pre-send interruption may retry
        // the same account without accidentally exhausting the candidate list.
        delivery.account_id = Some(account.id.clone());
        delivery.account_name = Some(account.name.clone());
        delivery.account_identity = account.identity.clone();
        delivery.browser_profile_id = Some(
            account
                .profile_id
                .clone()
                .unwrap_or_else(|| account.id.clone()),
        );
        delivery.generation_status = None;
        notify(
            app,
            id,
            &format!("正在使用账号“{}”打开图像生成…", account.name),
        );
        let result = submit_account(app, dir, id, url, &task, &mut delivery);
        if let Err(error) = result {
            if delivery.status == "sending" {
                delivery.status = "uncertain".to_owned();
            } else if delivery.status != "sent" {
                delivery.status = "failed".to_owned();
            }
            delivery.detail = error.clone();
            write_delivery(dir, &delivery)?;
            if !matches!(delivery.status.as_str(), "sent" | "sending" | "uncertain") {
                pool::release(app, dir)?;
            }
            return Err(error);
        }
        if delivery.generation_status.as_deref() != Some("quota-exhausted") {
            return Ok(true);
        }
        if !delivery.attempted_accounts.contains(&account.id) {
            delivery.attempted_accounts.push(account.id.clone());
        }
        delivery.status = "pending".to_owned();
        delivery.target_id = None;
        delivery.conversation_url = None;
        write_delivery(dir, &delivery)?;
        pool::release(app, dir)?;
    }
    stop_allocation(
        app,
        dir,
        id,
        &mut delivery,
        "no-available-account",
        pool::unavailable_message(&settings, "image"),
    )
}

fn stop_allocation(
    app: &AppHandle,
    dir: &Path,
    id: &str,
    delivery: &mut Delivery,
    code: &str,
    message: String,
) -> Result<bool, String> {
    fail_account_task(delivery, code, message);
    write_delivery(dir, delivery)?;
    pool::release(app, dir)?;
    notify(app, id, &delivery.detail);
    Err(delivery.detail.clone())
}

fn submit_account(
    app: &AppHandle,
    dir: &Path,
    id: &str,
    url: &str,
    task: &ImageTask,
    delivery: &mut Delivery,
) -> Result<(), String> {
    let profile_lock = profile_operation(app, delivery)?;
    let _profile_guard = pool::image_operation_guard(&profile_lock, dir)?;
    let (client, port) = task_browser(app, url, delivery)?;
    if delivery.account_identity.is_some() {
        with_fresh_account_page(&client, port, |cdp| ensure_task_identity(cdp, delivery))?;
    }
    let tab = new_tab(&client, port, url)?;
    delivery.target_id = tab["id"].as_str().map(str::to_owned);
    write_delivery(dir, delivery)?;
    let mut cdp = Cdp::connect(
        tab["webSocketDebuggerUrl"]
            .as_str()
            .ok_or("无法控制图片任务标签页。")?,
    )?;
    cdp.cancellation_directory = Some(dir.to_owned());
    cdp.call("Page.enable", json!({}))?;
    cdp.call("Page.bringToFront", json!({}))?;
    let start = Instant::now();
    loop {
        let href = cdp.evaluate("location.href".to_owned())?;
        if href != "about:blank" {
            let state = cdp.page("inspect", json!({}))?;
            if state["login"] == true {
                delivery.status = "needs-login".to_owned();
                delivery.detail = "请在此账号的独立浏览器登录后继续原任务。".to_owned();
                write_delivery(dir, delivery)?;
                return Err(delivery.detail.clone());
            }
            if state["editor"] == true && state["accountIdentity"].is_string() {
                if delivery
                    .account_identity
                    .as_ref()
                    .is_some_and(|name| state["accountIdentity"] != *name)
                {
                    ensure_task_identity(&mut cdp, delivery)?;
                    continue;
                }
                delivery.account_identity = state["accountIdentity"].as_str().map(str::to_owned);
                cdp.expected_account_identity = delivery.account_identity.clone();
                break;
            }
        }
        if start.elapsed() > Duration::from_secs(30) {
            return Err("豆包图片页面或登录身份未就绪，请检查网页后继续任务。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(500));
    }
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
        if start.elapsed() > Duration::from_secs(10) {
            return Err("未能准备空白图片对话，未发送。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    cdp.expected_conversation_url = cdp
        .evaluate("location.href".to_owned())?
        .as_str()
        .map(str::to_owned);
    notify(
        app,
        id,
        "正在准备图像生成模式，等待模型和比例控件稳定（最多 30 秒）…",
    );
    prepare_image_mode(&mut cdp, dir, id)?;
    notify(app, id, "正在选择并核验 Seedream 5.5…");
    cdp.image_page("openModel", json!({}))?;
    choose(&mut cdp, "chooseModel", json!({}), 10)?;
    cdp.image_page("openRatio", json!({"ratio":task.ratio}))?;
    choose(&mut cdp, "chooseRatio", json!({"ratio":task.ratio}), 10)?;
    let q = cdp.image_page("inspect", json!({}))?["imageQuota"].clone();
    record_quota(app, account_id(delivery), &q)?;
    if q["status"] == "exhausted" {
        delivery.generation_status = Some("quota-exhausted".to_owned());
        write_delivery(dir, delivery)?;
        return Ok(());
    }
    notify(app, id, "正在填写提示词并上传参考图…");
    prepare_message(app, dir, &mut cdp, &task.prompt, &task.files)?;
    let payload =
        json!({"prompt":task.prompt,"referenceCount":task.files.len(),"ratio":task.ratio});
    cdp.cancellation_directory = Some(dir.to_owned());
    let ready = cdp.image_page("beforeSend", payload.clone())?;
    if ready["quotaExhausted"] == true {
        record_quota(
            app,
            account_id(delivery),
            &json!({"status":"exhausted","remaining":0}),
        )?;
        delivery.generation_status = Some("quota-exhausted".to_owned());
        write_delivery(dir, delivery)?;
        return Ok(());
    }
    delivery.status = "sending".to_owned();
    delivery.model = Some(MODEL.to_owned());
    delivery.sent_prompt = Some(task.prompt.clone());
    delivery.started_at = Some(Utc::now().to_rfc3339());
    delivery.generation_status = Some("waiting".to_owned());
    write_delivery(dir, delivery)?;
    let sent = cdp.image_page("send", payload.clone())?;
    if sent["quotaExhausted"] == true {
        record_quota(
            app,
            account_id(delivery),
            &json!({"status":"exhausted","remaining":0}),
        )?;
        delivery.status = "pending".to_owned();
        delivery.generation_status = Some("quota-exhausted".to_owned());
        write_delivery(dir, delivery)?;
        return Ok(());
    }
    cdp.expected_conversation_url = None;
    let start = Instant::now();
    loop {
        let state = cdp.image_page("verify", payload.clone())?;
        if state["received"] == true {
            let href = state["url"].as_str().ok_or("任务对话地址缺失。")?;
            if durable_conversation_url(href) {
                accept_conversation_url(delivery, href)?;
                delivery.sent_at = Some(Utc::now().to_rfc3339());
                delivery.status = "sent".to_owned();
                delivery.generation_status = Some("generating".to_owned());
                delivery.detail = "图片任务已送达，正在等待生成。".to_owned();
                write_delivery(dir, delivery)?;
                notify(app, id, &delivery.detail);
                return Ok(());
            }
        }
        if start.elapsed() > Duration::from_secs(30) {
            return Err(
                "发送结果尚未确认，请在日志中继续查询原任务；不会自动重复发送。".to_owned(),
            );
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

fn downloaded_data(path: &Path) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() == 0 || meta.len() > 30 * 1024 * 1024 {
        return Err("生成图片为空或超过 30MB。".to_owned());
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let format = ::image::guess_format(&bytes).map_err(|_| "下载结果不是有效图片。")?;
    let mut reader = ::image::ImageReader::with_format(Cursor::new(&bytes), format);
    reader.limits(::image::Limits::default());
    reader.decode().map_err(|_| "原图解码失败，请重新下载。")?;
    Ok(format!(
        "data:{};base64,{}",
        format.to_mime_type(),
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}
fn download_one(
    cdp: &mut Cdp,
    controller: &mut Cdp,
    dir: &Path,
    mut payload: Value,
) -> Result<PathBuf, String> {
    cdp.prepare_image_viewport()?;
    controller.download_events.clear();
    let frame = cdp.call("Page.getFrameTree", json!({}))?["frameTree"]["frame"]["id"]
        .as_str()
        .ok_or("图片任务页面编号缺失。")?
        .to_owned();
    let target = cdp.image_page("prepareDownload", payload.clone())?;
    payload["expectedKey"] = target["key"].clone();
    if !target["x"].is_number() || !target["y"].is_number() {
        return Err("原图悬停位置无效，请继续原任务重试下载。".to_owned());
    }
    cdp.call(
        "Input.dispatchMouseEvent",
        json!({"type":"mouseMoved","x":target["x"],"y":target["y"],"button":"none","buttons":0}),
    )?;
    let hover_started = Instant::now();
    loop {
        let ready = cdp.image_page("downloadReady", payload.clone())?;
        if ready["ready"] == true && ready["key"] == target["key"] {
            break;
        }
        if hover_started.elapsed() > Duration::from_secs(10) {
            return Err(
                "原图已生成，但悬停后未出现“下载原图”按钮；请继续原任务重试下载。".to_owned(),
            );
        }
        if ready["hasMore"] == true && ready["menuOpen"] != true {
            cdp.image_page("openDownloadMenu", payload.clone())?;
        }
        if ready["menuOpen"] == true || ready["hasMore"] == true {
            std::thread::sleep(Duration::from_millis(200));
            continue;
        }
        let point = cdp.image_page("prepareDownload", payload.clone())?;
        cdp.call(
            "Input.dispatchMouseEvent",
            json!({"type":"mouseMoved","x":point["x"],"y":point["y"]}),
        )?;
        std::thread::sleep(Duration::from_millis(200));
    }
    let button = cdp.image_page("download", payload)?;
    if button["key"] != target["key"] {
        return Err("悬停期间原图列表发生变化，已停止以避免下载错图。".to_owned());
    }
    let start = Instant::now();
    let mut guid = None;
    let result = (|| loop {
        controller.call("Browser.getVersion", json!({}))?;
        for event in &controller.download_events {
            if event["method"] == "Browser.downloadWillBegin" {
                if event["params"]["frameId"] != frame {
                    continue;
                }
                let value = event["params"]["guid"]
                    .as_str()
                    .ok_or("原图下载编号缺失。")?;
                if guid.as_ref().is_some_and(|saved| saved != value) {
                    return Err("检测到同时发生的其他下载，未导入不确定结果，请重试。".to_owned());
                }
                guid = Some(value.to_owned());
            }
            if event["method"] == "Browser.downloadProgress"
                && event["params"]["guid"].as_str() == guid.as_deref()
            {
                if event["params"]["state"] == "canceled" {
                    return Err("豆包原图下载中断，请继续原任务重试下载。".to_owned());
                }
                if event["params"]["state"] == "completed" {
                    let path = dir.join(guid.as_deref().ok_or("下载编号缺失。")?);
                    downloaded_data(&path)?;
                    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
                    let format = ::image::guess_format(&bytes).map_err(|e| e.to_string())?;
                    let named = path.with_extension(format.extensions_str()[0]);
                    fs::rename(&path, &named).map_err(|e| e.to_string())?;
                    return Ok(named);
                }
            }
        }
        if start.elapsed() > Duration::from_secs(120) {
            return Err("等待原图下载超时，请在日志中继续原任务。".to_owned());
        }
        std::thread::sleep(Duration::from_millis(200));
    })();
    if controller
        .cancellation_directory
        .as_ref()
        .is_some_and(|dir| stop::check(dir).is_err())
    {
        controller.cancellation_directory = None;
        let ids: Vec<String> = controller
            .download_events
            .iter()
            .filter(|event| {
                event["method"] == "Browser.downloadWillBegin"
                    && event["params"]["frameId"] == frame
            })
            .filter_map(|event| event["params"]["guid"].as_str().map(str::to_owned))
            .chain(guid)
            .collect();
        for id in ids {
            let _ = controller.call("Browser.cancelDownload", json!({"guid":id}));
        }
    }
    result
}

fn valid_saved_paths(paths: &[String]) -> Vec<String> {
    paths
        .iter()
        .map(|p| {
            if downloaded_data(Path::new(p)).is_ok() {
                p.clone()
            } else {
                String::new()
            }
        })
        .collect()
}

fn stable_result_key(key: &str) -> &str {
    let Some(start) = key.find("tos-") else {
        return key;
    };
    let candidate = key[start..].split(['~', '?', '#']).next().unwrap_or(key);
    let Some((bucket, object)) = candidate.split_once("/rc_gen_image/") else {
        return key;
    };
    let Some((id, extension)) = object.rsplit_once('.') else {
        return key;
    };
    if bucket
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        && id.len() == 32
        && id.bytes().all(|b| b.is_ascii_hexdigit())
        && ["jpeg", "jpg", "png", "webp"].contains(&extension)
    {
        candidate
    } else {
        key
    }
}

// Reading an already-bound tab only touches that task's page. Do not queue
// these checks behind other tasks' uploads, receipt waits or downloads.
fn existing_poll_connection(
    app: &AppHandle,
    dir: &Path,
    delivery: &Delivery,
) -> Result<Option<(reqwest::blocking::Client, u16, Cdp)>, String> {
    if !delivery
        .conversation_url
        .as_deref()
        .is_some_and(durable_conversation_url)
        || !super::super::doubao_accounts::read(app)?.isolated_profiles
    {
        return Ok(None);
    }
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|e| e.to_string())?;
    let Some(port) = browser_port(&task_profile(app, delivery)?, &client) else {
        return Ok(None);
    };
    let tabs: Vec<Value> = client
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .send()
        .and_then(|r| r.json())
        .map_err(|e| e.to_string())?;
    let Some(tab) = task_tab(&tabs, delivery) else {
        return Ok(None);
    };
    let mut cdp = Cdp::connect(
        tab["webSocketDebuggerUrl"]
            .as_str()
            .ok_or("图片任务标签页无法连接。")?,
    )?;
    cdp.cancellation_directory = Some(dir.to_owned());
    cdp.expected_conversation_url = delivery.conversation_url.clone();
    cdp.expected_account_identity = delivery.account_identity.clone();
    // Verify identity without switching accounts, refreshing tabs or touching drafts.
    cdp.page("inspect", json!({}))?;
    Ok(Some((client, port, cdp)))
}

fn poll_connection(
    app: &AppHandle,
    dir: &Path,
    id: &str,
    delivery: &mut Delivery,
) -> Result<(reqwest::blocking::Client, u16, Cdp), String> {
    if let Some(connection) = existing_poll_connection(app, dir, delivery)? {
        return Ok(connection);
    }
    notify(app, id, "正在等待恢复本任务原对话，随后检查生成结果…");
    let profile_lock = profile_operation(app, delivery)?;
    let _profile_guard = pool::image_result_guard(&profile_lock, dir)?;
    let (client, port) = task_browser(app, "https://www.doubao.com/chat/", delivery)?;
    let cdp = if delivery.conversation_url.is_none() {
        let tabs: Vec<Value> = client
            .get(format!("http://127.0.0.1:{port}/json/list"))
            .send()
            .and_then(|r| r.json())
            .map_err(|e| e.to_string())?;
        let tab = tabs
            .iter()
            .find(|t| t["id"].as_str() == delivery.target_id.as_deref())
            .ok_or("发送结果待确认且原标签页已关闭，请在豆包核对结果；不会重复提交。")?;
        let mut cdp = Cdp::connect(
            tab["webSocketDebuggerUrl"]
                .as_str()
                .ok_or("原标签页不可用。")?,
        )?;
        cdp.expected_account_identity = delivery.account_identity.clone();
        cdp.cancellation_directory = Some(dir.to_owned());
        cdp
    } else {
        connect_task_tab(&client, port, delivery, Some(dir))?
    };
    Ok((client, port, cdp))
}

fn poll(app: &AppHandle, dir: &Path, id: &str) -> Result<Option<Vec<String>>, String> {
    let mut task = read_task(dir)?;
    let mut delivery = read_delivery(dir)?;
    let valid_paths = valid_saved_paths(&task.paths);
    if valid_paths != task.paths {
        task.paths = valid_paths;
        save_task(dir, &task)?;
    }
    if !task.result_keys.is_empty()
        && task.paths.len() == task.result_keys.len()
        && task.paths.iter().all(|p| !p.is_empty())
    {
        delivery.generation_status = Some("complete".to_owned());
        write_delivery(dir, &delivery)?;
        return task
            .paths
            .iter()
            .map(|p| downloaded_data(Path::new(p)))
            .collect::<Result<Vec<_>, _>>()
            .map(Some);
    }
    if delivery.status == "needs-login" {
        return Err(delivery.detail);
    }
    if delivery.generation_status.as_deref() == Some("failed") {
        return Err(delivery.detail);
    }
    if !matches!(delivery.status.as_str(), "sent" | "sending" | "uncertain") {
        return Ok(None);
    }
    check_task_access(app, dir, &delivery)?;
    let (client, port, mut cdp) = poll_connection(app, dir, id, &mut delivery)?;
    let payload =
        json!({"prompt":task.prompt,"referenceCount":task.files.len(),"ratio":task.ratio});
    let start = Instant::now();
    let state = loop {
        let state = cdp.image_page("verify", payload.clone())?;
        if state["received"] == true || start.elapsed() > Duration::from_secs(20) {
            break state;
        }
        std::thread::sleep(Duration::from_millis(250));
    };
    if state["received"] != true {
        return Err("原对话尚未核验到完整提示词，请检查本任务网页；不会重复提交。".to_owned());
    }
    accept_conversation_url(
        &mut delivery,
        state["url"].as_str().ok_or("图片对话地址缺失。")?,
    )?;
    delivery.status = "sent".to_owned();
    write_delivery(dir, &delivery)?;
    if pool::quota_rejected(&state, delivery.generation_observed) {
        record_quota(app, account_id(&delivery), &state["quota"])?;
        delivery.account_attempts.push(AccountAttempt {
            account_id: account_id(&delivery).to_owned(),
            account_name: delivery.account_name.clone().unwrap_or_default(),
            browser_profile_id: delivery.browser_profile_id.clone(),
            conversation_url: delivery.conversation_url.clone(),
            sent_at: delivery.sent_at.clone(),
            reason: "图片免费额度不足".to_owned(),
        });
        delivery.generation_status = Some("quota-exhausted".to_owned());
        delivery.status = "pending".to_owned();
        delivery
            .attempted_accounts
            .push(account_id(&delivery).to_owned());
        delivery.target_id = None;
        delivery.conversation_url = None;
        write_delivery(dir, &delivery)?;
        return Ok(None);
    }
    if state["hasResults"] == true {
        delivery.generation_observed = true;
        write_delivery(dir, &delivery)?;
    }
    if state["generationFailed"] == true {
        delivery.generation_status = Some("failed".to_owned());
        delivery.detail = format!(
            "豆包图片生成失败：{}",
            state["reply"].as_str().unwrap_or_default()
        );
        write_delivery(dir, &delivery)?;
        return Err(delivery.detail);
    }
    if state["complete"] != true {
        cdp.image_page("loadResults", payload.clone())?;
        notify(app, id, "图片任务已送达，正在等待本任务图片全部生成…");
        return Ok(None);
    }
    let keys: Vec<String> =
        serde_json::from_value(state["keys"].clone()).map_err(|e| e.to_string())?;
    if !task.result_keys.is_empty()
        && (task.result_keys.len() != keys.len()
            || !task
                .result_keys
                .iter()
                .zip(&keys)
                .all(|(old, new)| stable_result_key(old) == stable_result_key(new)))
    {
        return Err("原对话结果已变化，未混入其他图片，请手动核对。".to_owned());
    }
    task.result_keys = keys;
    // Keep one slot per result key so an interrupted or deleted file is
    // resumed by its original image index, without downloading other images.
    task.paths.resize(task.result_keys.len(), String::new());
    save_task(dir, &task)?;
    delivery.generation_status = Some("downloading".to_owned());
    delivery.detail = "图片已生成，正在等待下载原图；下载优先于新任务发送。".to_owned();
    write_delivery(dir, &delivery)?;
    notify(app, id, &delivery.detail);
    // Browser download routing is shared by the account. Keep it exclusive,
    // while independent page checks continue outside this lock.
    let profile_lock = profile_operation(app, &delivery)?;
    let _profile_guard = pool::image_result_guard(&profile_lock, dir)?;
    let version: Value = client
        .get(format!("http://127.0.0.1:{port}/json/version"))
        .send()
        .and_then(|r| r.json())
        .map_err(|e| e.to_string())?;
    let mut controller = Cdp::connect(
        version["webSocketDebuggerUrl"]
            .as_str()
            .ok_or("浏览器控制地址缺失。")?,
    )?;
    controller.cancellation_directory = Some(dir.to_owned());
    let output = dir.join("originals");
    fs::create_dir_all(&output).map_err(|e| e.to_string())?;
    controller.call(
        "Browser.setDownloadBehavior",
        json!({"behavior":"allowAndName","downloadPath":output,"eventsEnabled":true}),
    )?;
    let result = (|| {
        for index in 0..task.result_keys.len() {
            if !task.paths[index].is_empty() {
                continue;
            }
            notify(
                app,
                id,
                &format!("正在下载原图 {}/{}…", index + 1, task.result_keys.len()),
            );
            let mut p = payload.clone();
            p["index"] = json!(index);
            let path = download_one(&mut cdp, &mut controller, &output, p)?;
            task.paths[index] = path.to_string_lossy().into_owned();
            save_task(dir, &task)?;
        }
        delivery.generation_status = Some("complete".to_owned());
        delivery.completed_at = Some(Utc::now().to_rfc3339());
        delivery.detail = "全部原图已下载，正在保存到项目。".to_owned();
        write_delivery(dir, &delivery)?;
        task.paths
            .iter()
            .map(|p| downloaded_data(Path::new(p)))
            .collect::<Result<Vec<_>, _>>()
            .map(Some)
    })();
    controller.cancellation_directory = None;
    let _ = controller.call(
        "Browser.setDownloadBehavior",
        json!({"behavior":"default","eventsEnabled":false}),
    );
    if let Err(error) = &result {
        delivery.generation_status = Some("download-failed".to_owned());
        delivery.detail = format!(
            "已生成 · 下载失败：{error}；已保存 {} / {} 张，继续原任务仅补下载。",
            task.paths.iter().filter(|p| !p.is_empty()).count(),
            task.result_keys.len()
        );
        write_delivery(dir, &delivery)?;
        return Err(delivery.detail);
    }
    result
}

pub(crate) fn download_receipt(
    app: &AppHandle,
    id: &str,
    project: Option<&str>,
) -> Result<Value, String> {
    let dir = directory(app, id)?;
    let task = read_task(&dir)?;
    if task.project_id.as_deref() != project {
        return Err("图片任务不属于当前项目。".to_owned());
    }
    let root = dir.canonicalize().map_err(|e| e.to_string())?;
    let paths: Vec<String> = task
        .paths
        .iter()
        .filter(|p| {
            Path::new(p)
                .canonicalize()
                .is_ok_and(|p| p.starts_with(&root))
                && downloaded_data(Path::new(p)).is_ok()
        })
        .cloned()
        .collect();
    Ok(
        json!({"directory":dir.join("originals"),"paths":paths,"total":task.result_keys.len(),"generated":!task.result_keys.is_empty()}),
    )
}

pub(crate) async fn generate(
    app: AppHandle,
    input: ImageGenerationInput,
) -> Result<Vec<String>, String> {
    let id = input.request_id.clone().unwrap_or_else(|| {
        format!(
            "doubao-image-{}-{}",
            Utc::now().timestamp_millis(),
            NEXT_GENERATED_IMAGE_ID.fetch_add(1, Ordering::Relaxed)
        )
    });
    let url = super::super::doubao_web::validated_web_url(&input.config.base_url)?;
    let task_app = app.clone();
    let request_id = id.clone();
    let dir = tauri::async_runtime::spawn_blocking(move || prepare(&task_app, &input, &request_id))
        .await
        .map_err(|e| e.to_string())??;
    let start = Instant::now();
    let _running = pool::RunningTask::new(&dir)?;
    loop {
        let task_app = app.clone();
        let task_dir = dir.clone();
        let request_id = id.clone();
        let task_url = url.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let task_lock = task_operation(&task_dir)?;
            let _guard = task_lock.lock().map_err(|e| e.to_string())?;
            let _running = pool::RunningTask::new(&task_dir)?;
            if !submit(&task_app, &task_dir, &request_id, &task_url)? {
                return Ok(None);
            }
            poll(&task_app, &task_dir, &request_id)
        })
        .await
        .map_err(|e| e.to_string())?;
        match result {
            Ok(Some(images)) => {
                notify(&app, &id, "图片原图已下载完成。");
                return Ok(images);
            }
            Err(error) => {
                let next = if error.starts_with("未发送：") {
                    "账号可用后，可从请求日志手动重试原任务。"
                } else {
                    "请从请求日志继续原任务，避免重复生成。"
                };
                let message = format!("{error}\n豆包图片任务号：{id}。{next}");
                notify(&app, &id, &message);
                return Err(message);
            }
            Ok(None) => {}
        }
        if start.elapsed() > Duration::from_secs(60 * 60) {
            return Err(format!("豆包图片仍在生成，等待已超过 60 分钟。豆包图片任务号：{id}。可在请求日志继续查询。"));
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_image_cdp(evaluation: Value) -> (Cdp, std::thread::JoinHandle<Vec<Value>>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut socket = tungstenite::accept(stream).unwrap();
            let mut commands = Vec::new();
            while let Ok(Message::Text(raw)) = socket.read() {
                let request: Value = serde_json::from_str(&raw).unwrap();
                let result = match request["method"].as_str().unwrap() {
                    "Browser.getWindowForTarget" => json!({"bounds":{"width":1068,"height":667}}),
                    "Runtime.evaluate" if request["params"]["expression"] == "({outerWidth,outerHeight,innerWidth,innerHeight})" =>
                        json!({"result":{"value":{"outerWidth":1068,"outerHeight":667,"innerWidth":1044,"innerHeight":576}}}),
                    "Runtime.evaluate" => evaluation.clone(),
                    "Page.getFrameTree" => json!({"frameTree":{"frame":{"id":"image-frame"}}}),
                    _ => json!({}),
                };
                socket
                    .send(Message::Text(
                        json!({"id":request["id"],"result":result})
                            .to_string()
                            .into(),
                    ))
                    .unwrap();
                commands.push(request);
            }
            commands
        });
        let cdp = Cdp::connect(&format!("ws://127.0.0.1:{port}/page")).unwrap();
        (cdp, server)
    }

    #[test]
    fn repeated_image_status_queries_do_not_resize_or_restore_the_viewport() {
        let state = json!({"received":true,"complete":false});
        for _ in 0..2 {
            let (mut cdp, server) = mock_image_cdp(json!({"result":{"value":state}}));
            cdp.expected_conversation_url = Some("https://www.doubao.com/chat/original".to_owned());
            cdp.expected_account_identity = Some("original-account".to_owned());
            for action in [
                "inspect",
                "verify",
                "verify",
                "modeDiagnostics",
                "loadResults",
            ] {
                assert_eq!(
                    cdp.image_page(action, json!({"prompt":"original-prompt"}))
                        .unwrap(),
                    state
                );
            }
            drop(cdp);
            let commands = server.join().unwrap();
            assert_eq!(commands.len(), 6);
            assert_eq!(commands[0]["method"], "Emulation.setFocusEmulationEnabled");
            for command in &commands[1..] {
                assert_eq!(command["method"], "Runtime.evaluate");
                let expression = command["params"]["expression"].as_str().unwrap();
                assert!(expression.contains(
                    "\"expectedConversationUrl\":\"https://www.doubao.com/chat/original\""
                ));
                assert!(expression.contains("\"expectedAccountIdentity\":\"original-account\""));
                assert!(expression.contains("\"prompt\":\"original-prompt\""));
            }
        }
    }

    #[test]
    fn image_submission_prepares_the_viewport_once_and_restores_it() {
        let (mut cdp, server) = mock_image_cdp(json!({"result":{"value":true}}));
        for _ in 0..2 {
            prepare_image_mode(&mut cdp, Path::new("unused"), "image-request").unwrap();
        }
        drop(cdp);
        let commands = server.join().unwrap();
        let metrics: Vec<_> = commands
            .iter()
            .filter(|c| c["method"] == "Emulation.setDeviceMetricsOverride")
            .collect();
        assert_eq!(metrics.len(), 1);
        assert_eq!(
            metrics[0]["params"],
            json!({"width":1440,"height":900,"deviceScaleFactor":0,"mobile":false,
                "scale":0.64,"dontSetVisibleSize":true})
        );
        assert_eq!(
            commands.last().unwrap()["method"],
            "Emulation.clearDeviceMetricsOverride"
        );
    }

    #[test]
    fn image_submission_and_download_failures_restore_the_viewport() {
        for download in [false, true] {
            let (mut cdp, server) = mock_image_cdp(
                json!({"exceptionDetails":{"exception":{"description":"page unavailable"}}}),
            );
            let error = if download {
                let (mut controller, controller_server) = mock_image_cdp(json!({}));
                let error = download_one(&mut cdp, &mut controller, Path::new("unused"), json!({}))
                    .unwrap_err();
                drop(controller);
                controller_server.join().unwrap();
                error
            } else {
                prepare_image_mode(&mut cdp, Path::new("unused"), "image-request").unwrap_err()
            };
            assert_eq!(error, "page unavailable");
            drop(cdp);
            let commands = server.join().unwrap();
            assert!(commands.iter().any(|c| c["method"] == "Emulation.setDeviceMetricsOverride"));
            assert_eq!(
                commands.last().unwrap()["method"],
                "Emulation.clearDeviceMetricsOverride"
            );
        }
    }

    #[test]
    fn fitted_image_viewport_tracks_window_sizes_and_transforms_mouse_coordinates() {
        let (mut cdp, server) = mock_image_cdp(json!({"result":{"value":true}}));
        cdp.prepare_image_viewport().unwrap();
        cdp.call("Input.dispatchMouseEvent", json!({"type":"mouseMoved","x":1000,"y":800})).unwrap();
        // A larger window displays the full layout at its original scale.
        cdp.fit_image_viewport((1700.0, 1100.0), (24.0, 91.0)).unwrap();
        cdp.call("Input.dispatchMouseEvent", json!({"type":"mousePressed","x":1000,"y":800})).unwrap();
        // The next page operation detects resizing and fits back into the window.
        cdp.image_page("inspect", json!({})).unwrap();
        cdp.call("Input.dispatchMouseEvent", json!({"type":"mouseReleased","x":1000,"y":800})).unwrap();
        drop(cdp);
        let commands = server.join().unwrap();
        let metrics: Vec<_> = commands.iter().filter(|c| c["method"] == "Emulation.setDeviceMetricsOverride").collect();
        assert_eq!(metrics.iter().map(|c| c["params"]["scale"].as_f64().unwrap()).collect::<Vec<_>>(), vec![0.64, 1.0, 0.64]);
        let mouse: Vec<_> = commands.iter().filter(|c| c["method"] == "Input.dispatchMouseEvent").collect();
        assert_eq!(mouse[0]["params"]["x"], 640.0);
        assert_eq!(mouse[0]["params"]["y"], 512.0);
        assert_eq!(mouse[1]["params"]["x"], 1000.0);
        assert_eq!(mouse[2]["params"]["y"], 512.0);
        assert_eq!(commands.last().unwrap()["method"], "Emulation.clearDeviceMetricsOverride");
    }

    #[test]
    fn original_object_identity_survives_reopened_cdn_thumbnail_without_accepting_another_image() {
        let key = "tos-cn-i-a9rns2rl98/rc_gen_image/4bd33e0fcbb94ef184d21399cd41758f.jpeg";
        assert_eq!(
            stable_result_key(&format!("59184148711519746_40469042273112834_{key}")),
            key
        );
        assert_eq!(stable_result_key(&format!("https://p11-flow-imagex-sign.byteimg.com/{key}~tplv-thumbnail.png?signature=changed")), key);
        assert_ne!(
            stable_result_key(
                "tos-cn-i-a9rns2rl98/rc_gen_image/0cf1ea2b253a4c1c861a4645fced46c5.jpeg"
            ),
            key
        );
        assert_eq!(stable_result_key("arbitrary-image"), "arbitrary-image");
    }

    #[test]
    fn mode_diagnostics_save_page_and_screenshot_and_survive_screenshot_errors() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut output = Cursor::new(Vec::new());
        ::image::DynamicImage::new_rgb8(2, 2)
            .write_to(&mut output, ::image::ImageFormat::Png)
            .unwrap();
        let png = output.into_inner();
        let encoded = base64::engine::general_purpose::STANDARD.encode(&png);
        let server = std::thread::spawn(move || {
            for screenshot_fails in [false, true] {
                let (stream, _) = listener.accept().unwrap();
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut socket = tungstenite::accept(stream).unwrap();
                while let Ok(Message::Text(raw)) = socket.read() {
                    let request: Value = serde_json::from_str(&raw).unwrap();
                    let result = match request["method"].as_str().unwrap() {
                        "Emulation.setFocusEmulationEnabled"
                        | "Emulation.setDeviceMetricsOverride"
                        | "Emulation.clearDeviceMetricsOverride" => json!({}),
                        "Runtime.evaluate" => {
                            assert!(request["params"]["expression"]
                                .as_str()
                                .unwrap()
                                .contains(")(\"modeDiagnostics\", "));
                            json!({"result":{"value":{"editor":true,"model":null,"ratio":null,"modeClicked":true,"userMessageCount":0}}})
                        }
                        "Page.captureScreenshot" if screenshot_fails => {
                            socket.send(Message::Text(json!({"id":request["id"],"error":{"message":"capture unavailable"}}).to_string().into())).unwrap();
                            continue;
                        }
                        "Page.captureScreenshot" => json!({"data":encoded}),
                        method => panic!("Unexpected operation during diagnostics: {method}"),
                    };
                    socket
                        .send(Message::Text(
                            json!({"id":request["id"],"result":result})
                                .to_string()
                                .into(),
                        ))
                        .unwrap();
                }
            }
        });
        let dir = std::env::temp_dir().join(format!(
            "aidy-image-mode-diagnostics-{}",
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        for attempt in ["0", "1"] {
            let mut cdp = Cdp::connect(&format!("ws://127.0.0.1:{port}/page")).unwrap();
            let path = save_mode_diagnostics(
                &mut cdp,
                &dir,
                "original-task",
                attempt,
                Duration::from_secs(30),
            )
            .unwrap();
            let saved: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
            assert_eq!(saved["requestId"], "original-task");
            assert_eq!(saved["page"]["modeClicked"], true);
            assert_eq!(saved["page"]["userMessageCount"], 0);
            assert_eq!(saved["waitLimitSeconds"], 30);
            if attempt == "0" {
                assert_eq!(
                    fs::read(saved["screenshot"].as_str().unwrap()).unwrap(),
                    png
                );
                assert!(saved["screenshotError"].is_null());
            } else {
                assert!(saved["screenshot"].is_null());
                assert!(saved["screenshotError"]
                    .as_str()
                    .unwrap()
                    .contains("capture unavailable"));
            }
        }
        server.join().unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn image_rotation_ignores_video_exhaustion_and_preserves_legacy_account_settings() {
        let mut account = super::super::super::doubao_accounts::Accounts::default()
            .accounts
            .remove(0);
        account.exhausted_on = Some(super::super::super::doubao_accounts::today());
        account.quota_status = "exhausted".to_owned();
        assert!(account_available(&account));
        account.image_exhausted_on = Some(super::super::super::doubao_accounts::today());
        assert!(!account_available(&account));
        account.image_exhausted_on = Some("2020-01-01".to_owned());
        assert!(account_available(&account));
        account.enabled = false;
        assert!(!account_available(&account));
        let mut legacy = serde_json::to_value(&account).unwrap();
        for field in ["imageQuotaStatus", "imageRemaining", "imageExhaustedOn"] {
            legacy.as_object_mut().unwrap().remove(field);
        }
        let restored: super::super::super::doubao_accounts::Account =
            serde_json::from_value(legacy).unwrap();
        assert_eq!(restored.quota_status, "exhausted");
        assert!(restored.image_quota_status.is_none());
    }

    #[test]
    fn originals_keep_their_bytes_and_non_image_downloads_are_rejected() {
        let path = std::env::temp_dir().join(format!(
            "aidy-doubao-image-{}-{}.png",
            std::process::id(),
            NEXT_GENERATED_IMAGE_ID.fetch_add(1, Ordering::Relaxed)
        ));
        let mut output = Cursor::new(Vec::new());
        ::image::DynamicImage::new_rgb8(2, 2)
            .write_to(&mut output, ::image::ImageFormat::Png)
            .unwrap();
        let bytes = output.into_inner();
        fs::write(&path, &bytes).unwrap();
        let result = downloaded_data(&path).unwrap();
        let missing = path.with_extension("missing");
        assert_eq!(
            valid_saved_paths(&[
                path.to_string_lossy().into_owned(),
                missing.to_string_lossy().into_owned(),
                path.to_string_lossy().into_owned()
            ]),
            vec![
                path.to_string_lossy().into_owned(),
                String::new(),
                path.to_string_lossy().into_owned()
            ],
            "a missing middle image keeps later downloads in their original slots"
        );
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(result.split_once(',').unwrap().1)
                .unwrap(),
            bytes
        );
        fs::write(&path, b"<html>login required</html>").unwrap();
        assert!(downloaded_data(&path).is_err());
        fs::remove_file(&path).unwrap();
    }
}
