//! Language and music use the unified GPU queue, never the model's private port.
use super::*;
use serde_json::{json, Value};
use std::sync::{atomic::AtomicBool, Arc, OnceLock};

pub(crate) fn root_url(value: &str) -> Result<String, String> {
    let mut url = reqwest::Url::parse(value.trim()).map_err(|_| "请填写有效的统一服务地址。")?;
    if !["http", "https"].contains(&url.scheme()) || url.host_str().is_none() {
        return Err("统一服务地址必须以 http:// 或 https:// 开头。".into());
    }
    let path = url.path().trim_end_matches('/');
    let path = path.strip_suffix("/chat/completions").unwrap_or(path);
    let path = path.strip_suffix("/v1").unwrap_or(path).to_owned();
    url.set_path(&path);
    url.set_query(None);
    url.set_fragment(None);
    Ok(url.to_string().trim_end_matches('/').to_owned())
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

async fn read_json(response: reqwest::Response) -> Result<Value, String> {
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|e| format!("读取统一服务响应失败：{e}"))?;
    if !status.is_success() {
        return Err(format!(
            "统一服务 HTTP {}：{}",
            status.as_u16(),
            text.chars().take(500).collect::<String>()
        ));
    }
    serde_json::from_str(&text).map_err(|_| "统一服务返回了无效的 JSON。".into())
}

fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| {
            if [8, 13, 18, 23].contains(&i) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

fn task_url(base: &str, id: &str) -> Result<String, String> {
    if !valid_id(id) {
        return Err("统一任务 ID 无效。".into());
    }
    Ok(format!("{}/api/v1/tasks/{id}", root_url(base)?))
}

#[tauri::command]
pub async fn test_local_service(base_url: String, capability: String) -> Result<Value, String> {
    let root = root_url(&base_url)?;
    let client = client()?;
    let health = read_json(
        client
            .get(format!("{root}/api/v1/health"))
            .send()
            .await
            .map_err(|e| {
                format!("无法连接统一服务，请先运行“开始_统一语言音乐图片视频.bat”，核对端口：{e}")
            })?,
    )
    .await?;
    if health["protocol"] != "unified-comfy-v1" {
        return Err("此地址不是统一语言音乐图片视频服务。".into());
    }
    match capability.as_str() {
        "language" => {
            if health["language"].is_null() {
                return Err("统一服务尚未启用语言功能。".into());
            }
            let models = read_json(
                client
                    .get(format!("{root}/v1/models"))
                    .send()
                    .await
                    .map_err(|e| e.to_string())?,
            )
            .await?;
            let model = models
                .pointer("/data/0/id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .ok_or("语言服务未提供模型名称。")?;
            Ok(json!({"model":model,"message":"连接成功 · 语言服务可用，首次对话将按需加载模型"}))
        }
        "music" | "yue2_song" | "yue2_instrumental" | "yue2_cover" => {
            let available: Vec<&str> = ["yue2_song", "yue2_instrumental", "yue2_cover"]
                .into_iter()
                .filter(|key| health["workflows"][*key]["available"] == true)
                .collect();
            if available.is_empty()
                || capability != "music" && !available.contains(&capability.as_str())
            {
                return Err(format!(
                    "统一服务的 YuE2 工作流 {capability} 不可用，请检查模型和节点。"
                ));
            }
            Ok(
                json!({"model":"YuE2","workflows":available,"message":"连接成功 · YuE2 音乐工作流可用，生成时按需加载模型"}),
            )
        }
        _ => Err("未知服务类型。".into()),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicInput {
    base_url: String,
    #[serde(default = "default_music_mode")]
    mode: String,
    style: String,
    #[serde(default)]
    lyrics: String,
    audio_path: Option<String>,
    seed: i64,
    max_duration: f64,
    steps: u32,
    max_abc_tokens: u32,
}

fn default_music_mode() -> String {
    "instrumental".into()
}

fn music_workflow(mode: &str) -> Result<&'static str, String> {
    match mode {
        "song" => Ok("yue2_song"),
        "instrumental" => Ok("yue2_instrumental"),
        "cover" => Ok("yue2_cover"),
        _ => Err("未知音乐生成模式。".into()),
    }
}

fn music_source(path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(path);
    let extension = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !["wav", "flac", "mp3", "ogg", "m4a", "opus", "aac"].contains(&extension.as_str()) {
        return Err("请选择 WAV、FLAC、MP3、OGG、M4A、OPUS 或 AAC 音频。".into());
    }
    let metadata = fs::metadata(&path).map_err(|e| format!("无法读取翻唱原音频：{e}"))?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > 200 * 1024 * 1024 {
        return Err("翻唱原音频必须是非空文件，且不超过 200 MB。".into());
    }
    Ok(path)
}

#[tauri::command]
pub fn prepare_music_source(app: AppHandle, path: String) -> Result<(), String> {
    let path = music_source(&path)?;
    app.asset_protocol_scope()
        .allow_file(path)
        .map_err(|e| format!("无法开放音频试听权限：{e}"))
}

fn music_payload(input: &MusicInput) -> Result<Value, String> {
    let workflow = music_workflow(&input.mode)?;
    if input.style.trim().is_empty() {
        return Err("请填写音乐风格。".into());
    }
    if !(-1..=2147483647).contains(&input.seed)
        || !input.max_duration.is_finite()
        || !(1.0..=600.0).contains(&input.max_duration)
        || !(1..=100).contains(&input.steps)
        || !(1..=20000).contains(&input.max_abc_tokens)
    {
        return Err("音乐参数超出允许范围。".into());
    }
    if input.mode != "instrumental" && input.lyrics.trim().is_empty() {
        return Err("歌曲创作和歌曲翻唱需要填写歌词。".into());
    }
    if input.mode == "cover" {
        music_source(
            input
                .audio_path
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or("请选择翻唱原音频。")?,
        )?;
    }
    let mut payload = json!({"workflow":workflow,"params":{"style":input.style.trim(),"seed":input.seed,"max_duration":input.max_duration,"steps":input.steps,"max_abc_tokens":input.max_abc_tokens}});
    if input.mode != "instrumental" {
        payload["params"]["lyrics"] = json!(input.lyrics.trim());
    }
    Ok(payload)
}

#[tauri::command]
pub async fn submit_local_music(input: MusicInput) -> Result<Value, String> {
    let mut payload = music_payload(&input)?;
    test_local_service(input.base_url.clone(), music_workflow(&input.mode)?.into()).await?;
    let root = root_url(&input.base_url)?;
    let client = client()?;
    if input.mode == "cover" {
        let path = music_source(input.audio_path.as_deref().unwrap_or(""))?;
        let name = path
            .file_name()
            .ok_or("原音频文件名无效。")?
            .to_string_lossy()
            .into_owned();
        let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
            let mut bytes = Vec::new();
            fs::File::open(path)
                .map_err(|e| e.to_string())?
                .take(200 * 1024 * 1024 + 1)
                .read_to_end(&mut bytes)
                .map_err(|e| e.to_string())?;
            if bytes.is_empty() || bytes.len() > 200 * 1024 * 1024 {
                return Err("原音频为空或超过 200 MB。".into());
            }
            Ok(bytes)
        })
        .await
        .map_err(|e| e.to_string())??;
        let form = reqwest::multipart::Form::new().part(
            "file",
            reqwest::multipart::Part::bytes(bytes).file_name(name),
        );
        let uploaded = read_json(
            client
                .post(format!("{root}/api/v1/uploads"))
                .timeout(Duration::from_secs(120))
                .multipart(form)
                .send()
                .await
                .map_err(|e| format!("上传翻唱原音频失败：{e}"))?,
        )
        .await?;
        let server_path = uploaded["path"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or("上传服务未返回音频路径，未提交生成。")?;
        payload["audio"] = json!(server_path);
    }
    // Never retry POST: a connection loss can happen after the server accepted it.
    let task = read_json(
        client
            .post(format!("{root}/api/v1/tasks"))
            .json(&payload)
            .send()
            .await
            .map_err(|e| format!("提交状态未知，未自动重试；请在统一服务的任务页核对：{e}"))?,
    )
    .await?;
    if !task["task_id"].as_str().map(valid_id).unwrap_or(false) {
        return Err("服务未返回有效任务 ID，请在统一任务页核对，未重复提交。".into());
    }
    Ok(task)
}

#[tauri::command]
pub async fn get_local_task(base_url: String, task_id: String) -> Result<Value, String> {
    read_json(
        client()?
            .get(task_url(&base_url, &task_id)?)
            .send()
            .await
            .map_err(|e| format!("查询任务失败：{e}"))?,
    )
    .await
}

#[tauri::command]
pub async fn cancel_local_task(base_url: String, task_id: String) -> Result<Value, String> {
    read_json(
        client()?
            .post(format!("{}/cancel", task_url(&base_url, &task_id)?))
            .send()
            .await
            .map_err(|e| format!("取消未确认，请重新查询任务状态：{e}"))?,
    )
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicFile {
    id: String,
    path: String,
    byte_size: u64,
}

#[tauri::command]
pub async fn download_local_music(
    app: AppHandle,
    project_id: String,
    base_url: String,
    task_id: String,
) -> Result<MusicFile, String> {
    let task = get_local_task(base_url.clone(), task_id.clone()).await?;
    if task["status"] != "complete"
        || !["yue2_instrumental", "yue2_song", "yue2_cover"]
            .contains(&task["workflow"].as_str().unwrap_or(""))
    {
        return Err("音乐任务尚未成功完成。".into());
    }
    let name = task
        .pointer("/files/0/name")
        .and_then(Value::as_str)
        .ok_or("任务没有返回音乐文件。")?;
    let extension = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !["wav", "flac", "mp3", "ogg", "m4a", "aac"].contains(&extension.as_str()) {
        return Err("音乐结果格式不受支持。".into());
    }
    let project = read_project_index(&app)?
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or("未找到当前项目。")?;
    let project_directory = PathBuf::from(project.path);
    if !project_directory.is_dir() {
        return Err("项目文件夹不存在，无法保存音乐。".into());
    }
    let directory = project_directory.join("assets").join("audio");
    fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    let path = directory.join(format!("yue2-{task_id}.{extension}"));
    if !path.is_file() {
        let mut response = client()?
            .get(format!("{}/files/0", task_url(&base_url, &task_id)?))
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
            if bytes.len() + chunk.len() > 512 * 1024 * 1024 {
                return Err("音乐文件超过 512MB。".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        if bytes.is_empty() {
            return Err("音乐文件为空。".into());
        }
        project_storage::atomic_write(&path, &bytes)?;
    }
    // New projects may not have had an assets directory when opened.
    app.asset_protocol_scope()
        .allow_file(&path)
        .map_err(|e| format!("无法开放音乐试听权限：{e}"))?;
    Ok(MusicFile {
        id: format!("music-{task_id}"),
        path: path.to_string_lossy().into(),
        byte_size: fs::metadata(&path).map_err(|e| e.to_string())?.len(),
    })
}

type CancelFlag = Arc<AtomicBool>;
static CHATS: OnceLock<Mutex<HashMap<String, CancelFlag>>> = OnceLock::new();
static DELETED_CHATS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
fn chats() -> &'static Mutex<HashMap<String, CancelFlag>> {
    CHATS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalChatInput {
    config: AiConfig,
    messages: Vec<AiMessage>,
    request_id: String,
}

pub(crate) fn stop_for_deletion(id: &str) -> Result<(), String> {
    DELETED_CHATS
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
        .map_err(|_| "任务锁不可用")?
        .insert(id.to_owned());
    stop_local_chat(id.to_owned())?;
    let deadline = std::time::Instant::now();
    loop {
        if !chats().lock().map_err(|_| "任务锁不可用")?.contains_key(id) {
            return Ok(());
        }
        if deadline.elapsed() > Duration::from_secs(15) {
            return Err("停止请求已发出，但本地对话尚未退出；记录已保留。".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}
#[tauri::command]
pub fn stop_local_chat(request_id: String) -> Result<(), String> {
    if let Some(flag) = chats().lock().map_err(|_| "任务锁不可用")?.get(&request_id) {
        flag.store(true, Ordering::SeqCst);
    }
    Ok(())
}

#[tauri::command]
pub async fn chat_local_language(app: AppHandle, input: LocalChatInput) -> Result<String, String> {
    if !input.config.local_unified {
        return Err("请选择本地语言服务。".into());
    }
    validate_ai_config(&input.config)?;
    if input.messages.is_empty() || input.messages.len() > 40 {
        return Err("对话内容为空或历史过长，请新建对话。".into());
    }
    let flag = Arc::new(AtomicBool::new(false));
    {
        let deleted = DELETED_CHATS
            .get_or_init(|| Mutex::new(HashSet::new()))
            .lock()
            .map_err(|_| "任务锁不可用")?;
        if deleted.contains(&input.request_id) {
            return Err("任务已停止并删除，未发送。".into());
        }
        let mut registry = chats().lock().map_err(|_| "任务锁不可用")?;
        if registry.contains_key(&input.request_id) {
            return Err("此对话请求正在执行。".into());
        }
        registry.insert(input.request_id.clone(), flag.clone());
    }
    let result = stream_chat(&app, &input, &flag).await;
    if let Ok(mut registry) = chats().lock() {
        registry.remove(&input.request_id);
    }
    result
}

// Music writing uses the selected language provider and its own cancellable request.
#[tauri::command]
pub async fn chat_music_assistant(app: AppHandle, input: LocalChatInput) -> Result<String, String> {
    chat_cancellable_agent(app, input).await
}

async fn chat_cancellable_agent(app: AppHandle, input: LocalChatInput) -> Result<String, String> {
    if input.config.local_unified {
        return chat_local_language(app, input).await;
    }
    validate_ai_config(&input.config)?;
    if input.messages.is_empty() || input.messages.len() > 40 {
        return Err("生成内容为空或历史过长。".into());
    }
    let flag = Arc::new(AtomicBool::new(false));
    {
        let deleted = DELETED_CHATS
            .get_or_init(|| Mutex::new(HashSet::new()))
            .lock()
            .map_err(|_| "任务锁不可用")?;
        if deleted.contains(&input.request_id) {
            return Err("任务已停止并删除，未发送。".into());
        }
        let mut registry = chats().lock().map_err(|_| "任务锁不可用")?;
        if registry.contains_key(&input.request_id) {
            return Err("此写作请求正在执行。".into());
        }
        registry.insert(input.request_id.clone(), flag.clone());
    }
    let result = cancellable_completion(
        super::request_ai_completion(&input.config, &input.messages),
        &flag,
    )
    .await;
    if let Ok(mut registry) = chats().lock() {
        registry.remove(&input.request_id);
    }
    result
}

async fn cancellable_completion(
    future: impl std::future::Future<Output = Result<String, String>>,
    flag: &CancelFlag,
) -> Result<String, String> {
    let mut future = Box::pin(future);
    loop {
        if flag.load(Ordering::SeqCst) {
            return Err("已停止生成。".into());
        }
        if let Ok(result) = tokio::time::timeout(Duration::from_millis(100), future.as_mut()).await
        {
            return result;
        }
    }
}

async fn stream_chat(
    app: &AppHandle,
    input: &LocalChatInput,
    flag: &CancelFlag,
) -> Result<String, String> {
    let root = root_url(&input.config.base_url)?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let mut response = tokio::time::timeout(
        Duration::from_secs(60),
        client
            .post(format!("{root}/v1/chat/completions"))
            .json(&ai_completion_body(&input.config, &input.messages, true))
            .send(),
    )
    .await
    .map_err(|_| "统一语言服务未响应，请检查服务是否启动。")?
    .map_err(|e| e.to_string())?
    .error_for_status()
    .map_err(|e| e.to_string())?;
    let task_id = response
        .headers()
        .get("X-Task-ID")
        .and_then(|s| s.to_str().ok())
        .filter(|id| valid_id(id))
        .ok_or("统一语言服务未返回任务 ID。")?
        .to_owned();
    let emit = |text: &str, message: &str| {
        let _ = app.emit(
            "local-language-progress",
            json!({"requestId":input.request_id,"taskId":task_id,"text":text,"message":message}),
        );
    };
    emit("", "等待统一队列或加载语言模型…");
    let mut pending = Vec::new();
    let mut data = Vec::new();
    let mut text = String::new();
    let mut progress_at = std::time::Instant::now() - Duration::from_secs(2);
    let mut message = "等待统一队列或加载语言模型…".to_owned();
    let result = async {
        loop {
            if flag.load(Ordering::SeqCst) {
                return Ok(if text.is_empty() {
                    "已停止回复。".into()
                } else {
                    format!("{text}\n\n[已停止回复]")
                });
            }
            let chunk = tokio::time::timeout(Duration::from_secs(60), response.chunk())
                .await
                .map_err(|_| "语言服务 60 秒内没有返回数据。")?
                .map_err(|e| e.to_string())?;
            let Some(chunk) = chunk else {
                return Err("语言响应提前中断，已保留收到的内容。".into());
            };
            pending.extend_from_slice(&chunk);
            while let Some(end) = pending.iter().position(|b| *b == b'\n') {
                let line = String::from_utf8_lossy(&pending[..end])
                    .trim_end_matches('\r')
                    .to_owned();
                pending.drain(..=end);
                if line.is_empty() {
                    let before = text.len();
                    let done = append_ai_sse_event(&mut data, &mut text)?;
                    if text.len() != before {
                        emit(&text, "正在回复…");
                    }
                    if done {
                        return if text.trim().is_empty() {
                            Err("语言服务未返回回复内容。".into())
                        } else {
                            Ok(text.clone())
                        };
                    }
                } else if let Some(value) = line.strip_prefix("data:") {
                    data.push(value.trim_start().to_owned());
                }
            }
            if pending.len() > 1024 * 1024 {
                return Err("语言响应数据行过长。".into());
            }
            if text.is_empty() && progress_at.elapsed() >= Duration::from_secs(2) {
                progress_at = std::time::Instant::now();
                // Status queries never submit a second generation task.
                if let Ok(record) = get_local_task(root.clone(), task_id.clone()).await {
                    if let Some(next) = record["message"].as_str() {
                        if next != message {
                            message = next.to_owned();
                            emit(&text, &message);
                        }
                    }
                }
            }
        }
    }
    .await;
    if flag.load(Ordering::SeqCst) || result.is_err() {
        let _ = cancel_local_task(root, task_id).await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn music_writing_cancels_a_pending_completion() {
        tauri::async_runtime::block_on(async {
            let flag = Arc::new(AtomicBool::new(false));
            let result = cancellable_completion(
                async {
                    flag.store(true, Ordering::SeqCst);
                    std::future::pending::<Result<String, String>>().await
                },
                &flag,
            )
            .await;
            assert_eq!(result.unwrap_err(), "已停止生成。");
            flag.store(false, Ordering::SeqCst);
            assert_eq!(
                cancellable_completion(async { Ok("歌词".into()) }, &flag)
                    .await
                    .unwrap(),
                "歌词"
            );
        });
    }
    fn fake_server(responses: Vec<(String, Value)>) -> (String, std::thread::JoinHandle<()>) {
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let thread = std::thread::spawn(move || {
            for (expected, body) in responses {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut bytes = Vec::new();
                let mut part = [0; 4096];
                let header_end = loop {
                    let n = stream.read(&mut part).unwrap();
                    assert!(n > 0);
                    bytes.extend_from_slice(&part[..n]);
                    if let Some(index) = bytes.windows(4).position(|s| s == b"\r\n\r\n") {
                        break index + 4;
                    }
                };
                let header = String::from_utf8_lossy(&bytes[..header_end]);
                assert!(header.starts_with(&expected), "{}", header);
                assert!(!header.to_lowercase().contains("authorization:"));
                let length = header
                    .lines()
                    .find_map(|line| {
                        line.to_lowercase()
                            .strip_prefix("content-length:")
                            .map(|v| v.trim().parse::<usize>().unwrap())
                    })
                    .unwrap_or(0);
                while bytes.len() < header_end + length {
                    let n = stream.read(&mut part).unwrap();
                    assert!(n > 0);
                    bytes.extend_from_slice(&part[..n]);
                }
                if expected.starts_with("POST /api/v1/tasks ") {
                    let submitted: Value = serde_json::from_slice(&bytes[header_end..]).unwrap();
                    if let Some(expected) = body.get("_expected") {
                        assert_eq!(&submitted, expected);
                    } else {
                        assert_eq!(submitted["workflow"], "yue2_instrumental");
                        assert_eq!(submitted["params"]["seed"], -1);
                    }
                }
                if expected.starts_with("POST /api/v1/uploads ") {
                    let uploaded = String::from_utf8_lossy(&bytes[header_end..]);
                    assert!(uploaded.contains("name=\"file\""));
                    assert!(uploaded.contains("filename=\""));
                    assert!(uploaded.contains("fixture audio bytes"));
                }
                let body = body.to_string();
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).unwrap();
            }
        });
        (base, thread)
    }

    #[test]
    fn submits_polls_and_cancels_only_the_created_music_task() {
        let id = "12345678-1234-1234-1234-123456789abc";
        let health = json!({"protocol":"unified-comfy-v1","workflows":{"yue2_instrumental":{"kind":"music","available":true}}});
        let (base, thread) = fake_server(vec![
            ("GET /api/v1/health ".into(), health),
            (
                "POST /api/v1/tasks ".into(),
                json!({"task_id":id,"status":"queued"}),
            ),
            (
                format!("GET /api/v1/tasks/{id} "),
                json!({"task_id":id,"status":"running"}),
            ),
            (
                format!("POST /api/v1/tasks/{id}/cancel "),
                json!({"task_id":id,"status":"cancelled"}),
            ),
        ]);
        tauri::async_runtime::block_on(async {
            let input = MusicInput {
                base_url: base.clone(),
                mode: default_music_mode(),
                lyrics: String::new(),
                audio_path: None,
                style: "piano".into(),
                seed: -1,
                max_duration: 20.0,
                steps: 16,
                max_abc_tokens: 8192,
            };
            assert_eq!(submit_local_music(input).await.unwrap()["status"], "queued");
            assert_eq!(
                get_local_task(base.clone(), id.into()).await.unwrap()["status"],
                "running"
            );
            assert_eq!(
                cancel_local_task(base, id.into()).await.unwrap()["status"],
                "cancelled"
            );
        });
        thread.join().unwrap();
    }

    #[test]
    fn discovers_language_model_without_loading_or_authentication() {
        let (base, thread) = fake_server(vec![
            (
                "GET /api/v1/health ".into(),
                json!({"protocol":"unified-comfy-v1","language":{"mode":"尚未加载"}}),
            ),
            (
                "GET /v1/models ".into(),
                json!({"data":[{"id":"qwen-local-detected"}]}),
            ),
        ]);
        let result = tauri::async_runtime::block_on(test_local_service(
            format!("{base}/v1"),
            "language".into(),
        ))
        .unwrap();
        assert_eq!(result["model"], "qwen-local-detected");
        thread.join().unwrap();
    }

    #[test]
    #[ignore = "uses the running local unified GPU service for one short chat and a 4-second music smoke test"]
    fn live_language_and_music() {
        tauri::async_runtime::block_on(async {
            let base = "http://127.0.0.1:7861";
            let detected = test_local_service(base.into(), "language".into())
                .await
                .unwrap();
            let config:AiConfig=serde_json::from_value(json!({"baseUrl":format!("{base}/v1"),"model":detected["model"],"apiKey":"","localUnified":true})).unwrap();
            println!("Testing local language {}", config.model);
            let reply = request_ai_completion_streaming(
                &config,
                &[AiMessage {
                    role: "user".into(),
                    content: json!("只回复：接入成功"),
                }],
            )
            .await
            .unwrap();
            assert!(!reply.trim().is_empty());
            println!("LANGUAGE_PASS {}", reply);
            let input = MusicInput {
                base_url: base.into(),
                mode: default_music_mode(),
                lyrics: String::new(),
                audio_path: None,
                style: "gentle solo piano, calm, instrumental, no vocals".into(),
                seed: 1,
                max_duration: 4.0,
                steps: 2,
                max_abc_tokens: 128,
            };
            let task = submit_local_music(input).await.unwrap();
            let id = task["task_id"].as_str().unwrap();
            println!("MUSIC_SUBMITTED {id}");
            let deadline = std::time::Instant::now() + Duration::from_secs(1200);
            let mut last = String::new();
            loop {
                assert!(
                    std::time::Instant::now() < deadline,
                    "Music task timeout: {id}"
                );
                let record = get_local_task(base.into(), id.into()).await.unwrap();
                let message = record["message"].to_string();
                if message != last {
                    println!("MUSIC_STATUS {} {}", record["status"], message);
                    last = message;
                }
                if record["status"] == "complete" {
                    let response = client()
                        .unwrap()
                        .get(format!("{}/files/0", task_url(base, id).unwrap()))
                        .send()
                        .await
                        .unwrap();
                    assert!(response.status().is_success());
                    let bytes = response.bytes().await.unwrap();
                    assert!(bytes.len() > 1000);
                    println!("MUSIC_DOWNLOAD_PASS {} bytes", bytes.len());
                    break;
                }
                assert!(
                    record["status"] != "error" && record["status"] != "cancelled",
                    "{record}"
                );
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        });
    }
    #[test]
    fn normalizes_shared_endpoints() {
        for address in [
            "http://127.0.0.1:7861/",
            "http://127.0.0.1:7861/v1",
            "http://127.0.0.1:7861/v1/chat/completions",
        ] {
            assert_eq!(root_url(address).unwrap(), "http://127.0.0.1:7861");
        }
        assert!(root_url("file:///D:/model").is_err());
        assert!(task_url("http://localhost:7861", "../../other").is_err());
    }
    #[test]
    fn validates_music_before_submission() {
        let mut input = MusicInput {
            base_url: "http://localhost:7861".into(),
            mode: default_music_mode(),
            lyrics: String::new(),
            audio_path: None,
            style: " piano ".into(),
            seed: -1,
            max_duration: 20.0,
            steps: 16,
            max_abc_tokens: 8192,
        };
        let payload = music_payload(&input).unwrap();
        assert_eq!(payload["workflow"], "yue2_instrumental");
        assert_eq!(payload["params"]["style"], "piano");
        assert_eq!(payload["params"]["seed"], -1);
        input.max_duration = f64::NAN;
        assert!(music_payload(&input).is_err());
        input.max_duration = 20.0;
        input.seed = -2;
        assert!(music_payload(&input).is_err());
        input.seed = -1;
        input.mode = "song".into();
        assert!(music_payload(&input).unwrap_err().contains("歌词"));
        input.lyrics = " [Verse]\n测试歌词 ".into();
        let song = music_payload(&input).unwrap();
        assert_eq!(song["workflow"], "yue2_song");
        assert_eq!(song["params"]["lyrics"], "[Verse]\n测试歌词");
        assert!(song.get("audio").is_none());
        input.mode = "cover".into();
        assert!(music_payload(&input).unwrap_err().contains("原音频"));
        input.mode = "unknown".into();
        assert!(music_payload(&input).is_err());
    }

    #[test]
    fn submits_song_and_uploads_cover_to_the_selected_workflow() {
        let path = std::env::temp_dir().join(format!("aidy-cover-{}.wav", std::process::id()));
        fs::write(&path, b"fixture audio bytes").unwrap();
        for mode in ["song", "cover"] {
            let workflow = music_workflow(mode).unwrap();
            let mut expected = json!({"workflow":workflow,"params":{"style":"pop","lyrics":"[Verse]\n测试歌词","seed":42,"max_duration":120.0,"steps":32,"max_abc_tokens":8192}});
            let mut responses = vec![(
                "GET /api/v1/health ".into(),
                json!({"protocol":"unified-comfy-v1","workflows":{workflow:{"available":true}}}),
            )];
            if mode == "cover" {
                responses.push((
                    "POST /api/v1/uploads ".into(),
                    json!({"path":"/server/uploads/source.wav"}),
                ));
                expected["audio"] = json!("/server/uploads/source.wav");
            }
            responses.push(("POST /api/v1/tasks ".into(), json!({"task_id":"12345678-1234-1234-1234-123456789abc","status":"queued","_expected":expected})));
            let (base, thread) = fake_server(responses);
            let input = MusicInput {
                base_url: base,
                mode: mode.into(),
                style: " pop ".into(),
                lyrics: " [Verse]\n测试歌词 ".into(),
                audio_path: Some(path.to_string_lossy().into()),
                seed: 42,
                max_duration: 120.0,
                steps: 32,
                max_abc_tokens: 8192,
            };
            let task = tauri::async_runtime::block_on(submit_local_music(input)).unwrap();
            assert_eq!(task["status"], "queued");
            thread.join().unwrap();
        }
        fs::remove_file(&path).unwrap();
        assert!(music_source(path.to_str().unwrap()).is_err());
        assert!(music_source("source.exe").is_err());
    }

    #[test]
    fn unavailable_selected_music_workflow_does_not_submit() {
        let (base, thread) = fake_server(vec![(
            "GET /api/v1/health ".into(),
            json!({"protocol":"unified-comfy-v1","workflows":{"yue2_instrumental":{"available":true},"yue2_song":{"available":false}}}),
        )]);
        let input = MusicInput {
            base_url: base,
            mode: "song".into(),
            style: "pop".into(),
            lyrics: "lyrics".into(),
            audio_path: None,
            seed: -1,
            max_duration: 120.0,
            steps: 32,
            max_abc_tokens: 8192,
        };
        let error = tauri::async_runtime::block_on(submit_local_music(input)).unwrap_err();
        assert!(error.contains("yue2_song"));
        thread.join().unwrap();
    }
}
