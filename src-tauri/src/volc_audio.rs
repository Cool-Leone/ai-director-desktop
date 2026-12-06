use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    future::Future,
    sync::{atomic::AtomicBool, Arc, OnceLock},
};

#[cfg(test)]
const ENDPOINT: &str = "https://openspeech.bytedance.com/api/v3/tts/create";
const MAX_REFERENCE: u64 = 10 * 1024 * 1024;
static REQUESTS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
fn requests() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    REQUESTS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioOptions {
    pub format: String,
    pub sample_rate: u32,
    pub speech_rate: i32,
    pub loudness_rate: i32,
    pub pitch_rate: i32,
    pub speaker: String,
    pub reference_paths: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioInput {
    pub project_id: String,
    pub request_id: String,
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub prompt: String,
    pub options: AudioOptions,
}

fn endpoint(address: &str) -> Result<String, String> {
    let url = reqwest::Url::parse(address.trim()).map_err(|_| "请填写有效的火山音频 API 地址。")?;
    if !["http", "https"].contains(&url.scheme()) || url.host_str().is_none() {
        return Err("音频 API 地址必须为 HTTP(S)。".into());
    }
    Ok(if url.path() == "/" {
        format!("{}/api/v3/tts/create", address.trim().trim_end_matches('/'))
    } else {
        address.trim().into()
    })
}

fn validate(input: &AudioInput) -> Result<(), String> {
    endpoint(&input.base_url)?;
    if input.api_key.trim().is_empty() {
        return Err("请先填写火山音频 API Key。".into());
    }
    if input.model.trim().is_empty() {
        return Err("请填写音频模型名称。".into());
    }
    if input.prompt.trim().is_empty() || input.prompt.chars().count() > 3000 {
        return Err("音频提示词需为 1～3000 个字符。".into());
    }
    if input.request_id.is_empty()
        || input.request_id.len() > 100
        || !input
            .request_id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err("音频请求编号无效。".into());
    }
    let o = &input.options;
    let rates: &[u32] = match o.format.as_str() {
        "wav" => &[8000, 16000, 24000, 32000, 40000, 44100, 48000],
        "mp3" => &[8000, 16000, 24000, 32000, 44100, 48000],
        "ogg_opus" => &[48000],
        _ => return Err("请选择 WAV、MP3 或 Ogg Opus 输出格式。".into()),
    };
    if !rates.contains(&o.sample_rate)
        || !(-50..=100).contains(&o.speech_rate)
        || !(-50..=100).contains(&o.loudness_rate)
        || !(-12..=12).contains(&o.pitch_rate)
    {
        return Err("音频采样率、语速、音量或音调超出范围。".into());
    }
    if o.reference_paths.len() > 3 {
        return Err("最多选择 3 条参考音频或 1 张参考图片。".into());
    }
    if !o.speaker.trim().is_empty() && !o.reference_paths.is_empty() {
        return Err("音色 ID 与参考文件请只选择一种。".into());
    }
    Ok(())
}

fn payload(input: &AudioInput) -> Result<Value, String> {
    validate(input)?;
    let o = &input.options;
    let mut references = Vec::new();
    let mut images = 0;
    for source in &o.reference_paths {
        let path = Path::new(source);
        let extension = path
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let image = ["jpg", "jpeg", "png", "webp"].contains(&extension.as_str());
        if !image && !["wav", "mp3", "pcm", "ogg", "opus"].contains(&extension.as_str()) {
            return Err(
                "参考文件格式不受支持。音频支持 wav/mp3/pcm/ogg_opus，图片支持 jpeg/png/webp。"
                    .into(),
            );
        }
        images += usize::from(image);
        if images > 0 && (images > 1 || o.reference_paths.len() != 1) {
            return Err("图片参考仅支持一张，且不能与音频参考混用。".into());
        }
        let metadata = fs::metadata(path).map_err(|e| format!("无法读取参考文件：{e}"))?;
        if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_REFERENCE {
            return Err("单个参考文件需大于 0 且不超过 10MB。".into());
        }
        let mut bytes = Vec::new();
        fs::File::open(path)
            .map_err(|e| e.to_string())?
            .take(MAX_REFERENCE + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > MAX_REFERENCE {
            return Err("参考文件超过 10MB。".into());
        }
        references.push(if image {
            json!({"image_data":STANDARD.encode(bytes)})
        } else {
            json!({"audio_data":STANDARD.encode(bytes)})
        });
    }
    if !o.speaker.trim().is_empty() {
        references.push(json!({"speaker":o.speaker.trim()}));
    }
    let mut value = json!({"model":input.model.trim(),"text_prompt":input.prompt.trim(),"audio_config":{"format":o.format,"sample_rate":o.sample_rate,"speech_rate":o.speech_rate,"loudness_rate":o.loudness_rate,"pitch_rate":o.pitch_rate}});
    if !references.is_empty() {
        value["references"] = json!(references);
    }
    Ok(value)
}

async fn cancellable<T>(future: impl Future<Output = T>, flag: &AtomicBool) -> Result<T, String> {
    let mut future = Box::pin(future);
    loop {
        if flag.load(Ordering::SeqCst) {
            return Err("已停止本次音频请求；服务端已开始的生成可能仍会计费。".into());
        }
        if let Ok(value) = tokio::time::timeout(Duration::from_millis(100), future.as_mut()).await {
            return Ok(value);
        }
    }
}

fn audio_bytes(value: &Value) -> Result<Vec<u8>, String> {
    if let Some(code) = value.get("code") {
        if !code.is_null() && code.as_i64() != Some(0) && code.as_i64() != Some(20000000) {
            return Err(format!(
                "火山音频错误 {code}：{}",
                value["message"].as_str().unwrap_or("生成失败")
            ));
        }
    }
    let encoded = value["audio"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("火山未返回音频数据。")?;
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "火山返回的音频 Base64 数据无效。")?;
    if bytes.is_empty() {
        return Err("火山返回了空音频。".into());
    }
    Ok(bytes)
}

async fn request_audio(
    input: &AudioInput,
    body: &Value,
    flag: &AtomicBool,
) -> Result<Vec<u8>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())?;
    let response = cancellable(
        client
            .post(endpoint(&input.base_url)?)
            .header("X-Api-Key", input.api_key.trim())
            .header("X-Api-Request-Id", &input.request_id)
            .json(body)
            .send(),
        flag,
    )
    .await?
    .map_err(|e| format!("火山音频请求失败：{e}"))?;
    let status = response.status();
    let log_id = response
        .headers()
        .get("X-Tt-Logid")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let bytes = cancellable(response.bytes(), flag)
        .await?
        .map_err(|e| e.to_string())?;
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|_| format!("火山音频返回了无效响应（HTTP {status}，Logid {log_id}）。"))?;
    if !status.is_success() {
        return Err(format!(
            "火山音频请求失败（HTTP {status}，Logid {log_id}）：{}",
            value["message"]
                .as_str()
                .unwrap_or("请检查 API Key 与服务权限")
        )
        .replace(input.api_key.trim(), "[已隐藏]"));
    }
    let audio = audio_bytes(&value).map_err(|e| {
        format!(
            "{}（Logid {log_id}）",
            e.replace(input.api_key.trim(), "[已隐藏]")
        )
    })?;
    Ok(audio)
}

struct RequestGuard(String);
impl Drop for RequestGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = requests().lock() {
            map.remove(&self.0);
        }
    }
}

#[tauri::command]
pub fn stop_volc_audio(request_id: String) -> Result<(), String> {
    if let Some(flag) = requests()
        .lock()
        .map_err(|e| e.to_string())?
        .get(&request_id)
    {
        flag.store(true, Ordering::SeqCst);
    }
    Ok(())
}

#[tauri::command]
pub async fn generate_volc_audio(app: AppHandle, input: AudioInput) -> Result<Value, String> {
    validate(&input)?;
    let project = read_project_index(&app)?
        .into_iter()
        .find(|p| p.id == input.project_id)
        .ok_or("未找到当前项目。")?;
    let project_path = PathBuf::from(project.path);
    if !project_path.is_dir() {
        return Err("项目文件夹不存在，无法保存音频。".into());
    }
    let directory = project_path.join("assets").join("audio");
    let extension = if input.options.format == "ogg_opus" {
        "ogg"
    } else {
        &input.options.format
    };
    let path = directory.join(format!("volc-audio-{}.{extension}", input.request_id));
    let flag = Arc::new(AtomicBool::new(false));
    {
        let mut map = requests().lock().map_err(|e| e.to_string())?;
        if map.contains_key(&input.request_id) {
            return Err("音频请求正在执行，请勿重复提交。".into());
        }
        map.insert(input.request_id.clone(), flag.clone());
    }
    let _guard = RequestGuard(input.request_id.clone());
    if !path.is_file() {
        let body = payload(&input)?;
        for source in &input.options.reference_paths {
            let extension = Path::new(source)
                .extension()
                .and_then(|v| v.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if !["jpg", "jpeg", "png", "webp", "pcm"].contains(&extension.as_str()) {
                let probe = hidden_media_command(&bundled_ffmpeg(&app)?)
                    .args(["-hide_banner", "-i", source])
                    .output()
                    .map_err(|e| format!("无法检查参考音频：{e}"))?;
                let duration =
                    learning_video::parse_duration(&String::from_utf8_lossy(&probe.stderr))
                        .map_err(|_| {
                            "无法读取参考音频时长，请使用有效的 wav/mp3/ogg_opus 文件。"
                        })?;
                if !duration.is_finite() || duration <= 0.0 || duration > 30.0 {
                    return Err("每条参考音频时长必须大于 0 且不超过 30 秒。".into());
                }
            }
        }
        let audio = request_audio(&input, &body, &flag).await?;
        fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        project_storage::atomic_write(&path, &audio)?;
    }
    app.asset_protocol_scope()
        .allow_file(&path)
        .map_err(|e| e.to_string())?;
    Ok(
        json!({"id":format!("volc-audio-{}",input.request_id),"path":path.to_string_lossy(),"byteSize":fs::metadata(&path).map_err(|e| e.to_string())?.len()}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn input() -> AudioInput {
        AudioInput {
            project_id: "p".into(),
            request_id: "request-1".into(),
            base_url: ENDPOINT.into(),
            api_key: "key".into(),
            model: "seed-audio-1.0".into(),
            prompt: "风吹过树林".into(),
            options: AudioOptions {
                format: "mp3".into(),
                sample_rate: 44100,
                speech_rate: 0,
                loudness_rate: 0,
                pitch_rate: 0,
                speaker: String::new(),
                reference_paths: vec![],
            },
        }
    }
    #[test]
    fn builds_documented_payload_and_validates_limits() {
        let mut i = input();
        let p = payload(&i).unwrap();
        assert_eq!(p["text_prompt"], "风吹过树林");
        assert_eq!(p["audio_config"]["sample_rate"], 44100);
        assert!(p.get("references").is_none());
        assert!(p.get("apiKey").is_none());
        i.options.speaker = "voice-1".into();
        assert_eq!(payload(&i).unwrap()["references"][0]["speaker"], "voice-1");
        i.options.reference_paths.push("missing.wav".into());
        assert!(payload(&i).unwrap_err().contains("只选择一种"));
        i.options.reference_paths.clear();
        i.options.sample_rate = 40000;
        assert!(validate(&i).is_err());
        i.options.sample_rate = 44100;
        i.prompt = "字".repeat(3001);
        assert!(validate(&i).is_err());
    }

    #[test]
    fn sends_documented_http_headers_and_decodes_non_streaming_response() {
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut data = Vec::new();
            let mut buffer = [0u8; 4096];
            let (header, body) = loop {
                let n = stream.read(&mut buffer).unwrap();
                assert!(n > 0);
                data.extend_from_slice(&buffer[..n]);
                if let Some(split) = data.windows(4).position(|w| w == b"\r\n\r\n") {
                    let header = String::from_utf8_lossy(&data[..split]).to_ascii_lowercase();
                    let length: usize = header
                        .lines()
                        .find_map(|line| {
                            line.strip_prefix("content-length:")
                                .map(|n| n.trim().parse().unwrap())
                        })
                        .unwrap();
                    if data.len() >= split + 4 + length {
                        break (header, data[split + 4..split + 4 + length].to_vec());
                    }
                }
            };
            assert!(header.starts_with("post /api/v3/tts/create http/1.1"));
            assert!(header.contains("x-api-key: key"));
            assert!(header.contains("x-api-request-id: request-1"));
            let body: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(body["model"], "seed-audio-1.0");
            assert_eq!(body["text_prompt"], "风吹过树林");
            let response = r#"{"audio":"UklGRg==","duration":5.0}"#;
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
        });
        let mut i = input();
        i.base_url = format!("http://{address}/api/v3/tts/create");
        let bytes = tauri::async_runtime::block_on(request_audio(
            &i,
            &payload(&i).unwrap(),
            &AtomicBool::new(false),
        ))
        .unwrap();
        assert_eq!(bytes, b"RIFF");
        server.join().unwrap();
    }
    #[test]
    fn stops_a_pending_response_without_waiting_for_the_provider() {
        let flag = Arc::new(AtomicBool::new(false));
        let cancel = flag.clone();
        let thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            cancel.store(true, Ordering::SeqCst);
        });
        let start = std::time::Instant::now();
        let result =
            tauri::async_runtime::block_on(cancellable(std::future::pending::<()>(), &flag));
        assert!(result.unwrap_err().contains("已停止"));
        assert!(start.elapsed() < Duration::from_secs(2));
        thread.join().unwrap();
    }
    #[test]
    fn decodes_success_and_rejects_provider_errors() {
        assert_eq!(audio_bytes(&json!({"audio":"UklGRg=="})).unwrap(), b"RIFF");
        assert!(
            audio_bytes(&json!({"code":45000001,"message":"权限不足","audio":"UklGRg=="}))
                .unwrap_err()
                .contains("权限不足")
        );
        assert!(audio_bytes(&json!({"audio":"invalid!"})).is_err());
        assert!(audio_bytes(&json!({"audio":""})).is_err());
    }
}
