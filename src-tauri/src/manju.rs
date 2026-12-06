//! Yuansucang's public generation protocol. Keep it separate from OpenAI video.
use super::*;
use base64::Engine;
use serde_json::{json, Value};

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .http1_only()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| e.to_string())
}

fn endpoint(config: &AiConfig, path: &str) -> String {
    format!("{}/{}", config.base_url.trim().trim_end_matches('/'), path)
}

fn safe_error(value: &Value, key: &str) -> String {
    let code = value["error"]["code"].as_str().unwrap_or("api_error");
    let message = value["error"]["message"]
        .as_str()
        .unwrap_or("服务返回无效结果，请检查平台任务记录。");
    format!("漫剧创作 {code}：{message}").replace(key, "[已隐藏]")
}

async fn read_json(response: reqwest::Response, key: &str) -> Result<Value, String> {
    let status = response.status();
    let value: Value = response
        .json()
        .await
        .map_err(|_| format!("漫剧创作返回非 JSON 结果（HTTP {status}）。"))?;
    if !status.is_success() || value["ok"] != true {
        return Err(safe_error(&value, key));
    }
    Ok(value)
}

async fn get(client: &reqwest::Client, config: &AiConfig, path: &str) -> Result<Value, String> {
    let response = client
        .get(endpoint(config, path))
        .bearer_auth(config.api_key.trim())
        .send()
        .await
        .map_err(|e| format!("漫剧创作连接失败：{}", e.without_url()))?;
    read_json(response, config.api_key.trim()).await
}

async fn detail(client: &reqwest::Client, config: &AiConfig) -> Result<Value, String> {
    let mut url = reqwest::Url::parse(&endpoint(config, "models")).map_err(|_| "API 地址无效。")?;
    url.path_segments_mut()
        .map_err(|_| "API 地址无效。")?
        .push(config.model.trim());
    let response = client
        .get(url)
        .bearer_auth(config.api_key.trim())
        .send()
        .await
        .map_err(|e| e.without_url().to_string())?;
    let payload = read_json(response, config.api_key.trim()).await?;
    let model = payload["data"].clone();
    if model["product_type"] != "video" || !model.is_object() {
        return Err("所选模型不是可用的视频模型，请刷新目录。".into());
    }
    Ok(model)
}

#[tauri::command]
pub(crate) async fn manju_model_detail(config: AiConfig) -> Result<Value, String> {
    validate_ai_config(&config)?;
    detail(&client()?, &config).await
}

#[tauri::command]
pub(crate) async fn manju_catalog(config: AiConfig, include_wallet: bool) -> Result<Value, String> {
    validate_ai_config(&config)?;
    let client = client()?;
    let catalog = get(&client, &config, "models?details=1").await?;
    let models: Vec<Value> = catalog["data"]
        .as_array()
        .ok_or("漫剧创作模型目录格式无效。")?
        .iter()
        .filter(|model| model["product_type"] == "video")
        .cloned()
        .collect();
    let wallet = if include_wallet {
        get(&client, &config, "wallet").await?["wallet"].clone()
    } else {
        Value::Null
    };
    Ok(json!({"models":models,"wallet":wallet}))
}

fn allowed_duration(model: &Value, seconds: u64) -> bool {
    if let Some(options) = model["duration_options"]
        .as_array()
        .filter(|items| !items.is_empty())
    {
        return options.iter().any(|item| item.as_u64() == Some(seconds));
    }
    let min = model["duration_min"].as_u64().unwrap_or(0);
    let max = model["duration_max"].as_u64().unwrap_or(0);
    (min > 0 && max >= min && seconds >= min && seconds <= max)
        || (min == 0 && model["seconds"].as_u64() == Some(seconds))
}

fn request_body(
    input: &VideoGenerationInput,
    model: &Value,
    request_id: &str,
) -> Result<Value, String> {
    if input.price_version.as_deref() != model["price_version"].as_str()
        || model["price_version"].as_str().unwrap_or("").is_empty()
    {
        return Err("漫剧创作报价已变化，请刷新模型目录并确认价格后再生成；尚未创建任务。".into());
    }
    if input.prompt.trim().is_empty() || input.prompt.chars().count() > 30000 {
        return Err("漫剧创作提示词需为 1–30000 个字符。".into());
    }
    let seconds = input
        .seconds
        .as_deref()
        .map(str::parse::<u64>)
        .transpose()
        .map_err(|_| "视频时长无效。")?
        .or_else(|| model["seconds"].as_u64())
        .ok_or("模型未公布默认时长，请指定时长。")?;
    if !allowed_duration(model, seconds) {
        return Err("当前模型不支持所选时长，请刷新模型目录并调整视频设置。".into());
    }
    let ratio = input
        .aspect_ratio
        .as_deref()
        .filter(|v| !v.is_empty())
        .or_else(|| model["ratio"].as_str())
        .ok_or("请选择视频比例。")?;
    if !model["accepted_ratios"]
        .as_array()
        .is_some_and(|items| items.iter().any(|v| v.as_str() == Some(ratio)))
    {
        return Err("当前模型不支持所选视频比例。".into());
    }
    let caps = &model["capabilities"];
    let limit = caps["max_images"]
        .as_u64()
        .unwrap_or(0)
        .min(caps["max_total_references"].as_u64().unwrap_or(0)) as usize;
    if !input.reference_images.is_empty()
        && (caps["image_reference"] != true || input.reference_images.len() > limit)
    {
        return Err(format!("当前模型最多支持 {limit} 张参考图。"));
    }
    let mut images = Vec::new();
    let mut total = 0u64;
    for (index, source) in input.reference_images.iter().enumerate() {
        if source.starts_with("https://") {
            let url = reqwest::Url::parse(source).map_err(|_| "参考图地址无效。")?;
            if !url.username().is_empty()
                || url.password().is_some()
                || matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
            {
                return Err("参考图需要公开 HTTPS 链接，不能使用本机地址。".into());
            }
            images.push(Value::String(source.clone()));
            continue;
        }
        let (header, data) = source
            .split_once(',')
            .ok_or("参考图必须是图片 data URI 或公开 HTTPS 链接。")?;
        let mime = header
            .strip_prefix("data:")
            .and_then(|v| v.strip_suffix(";base64"))
            .ok_or("参考图 Base64 格式无效。")?;
        let extension = match mime {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/webp" => "webp",
            _ => return Err("参考图请使用 PNG、JPEG 或 WebP。".into()),
        };
        if let Some(formats) = caps["image_formats"]
            .as_array()
            .filter(|items| !items.is_empty())
        {
            if !formats.iter().any(|v| {
                let format = v.as_str().unwrap_or("").trim_start_matches('.');
                format.eq_ignore_ascii_case(extension)
                    || extension == "jpg" && format.eq_ignore_ascii_case("jpeg")
            }) {
                return Err(format!("当前模型不接受 {extension} 格式参考图。"));
            }
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|_| "参考图 Base64 数据无效。")?;
        let size = bytes.len() as u64;
        if size == 0
            || caps["max_file_bytes"]
                .as_u64()
                .is_some_and(|max| max > 0 && size > max)
        {
            return Err("参考图为空或超过当前模型的单文件上限。".into());
        }
        total += size;
        images.push(
            json!({"name":format!("reference-{}.{extension}",index+1),"type":mime,"data":data}),
        );
    }
    if caps["max_image_total_bytes"]
        .as_u64()
        .is_some_and(|max| max > 0 && total > max)
    {
        return Err("参考图总大小超过当前模型上限。".into());
    }
    let body = json!({"api_id":model["id"],"price_version":model["price_version"],"request_id":request_id,
        "prompt":input.prompt,"duration":seconds,"aspect_ratio":ratio,"face_processing":"customer",
        "media_files":{"images":images,"videos":[],"audios":[]}});
    let request_limit = caps["max_request_bytes"]
        .as_u64()
        .filter(|v| *v > 0)
        .unwrap_or(90 * 1024 * 1024)
        .min(90 * 1024 * 1024);
    if serde_json::to_vec(&body).map_err(|e| e.to_string())?.len() as u64 > request_limit {
        return Err("参考图编码后的请求超过平台上限，请压缩图片或减少参考图。".into());
    }
    Ok(body)
}

#[derive(Serialize, Deserialize)]
struct SavedRequest {
    base_url: String,
    model: String,
    project_id: Option<String>,
    credential_tag: String,
    body: Value,
    task_id: Option<String>,
}

// Bind recovery to the same credential without persisting the API key itself.
fn credential_tag(key: &str) -> String {
    use hmac::{Hmac, Mac};
    let mut mac =
        Hmac::<sha1::Sha1>::new_from_slice(b"manju-request-credential").expect("valid HMAC key");
    mac.update(key.trim().as_bytes());
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn journal_path(directory: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty()
        || id.len() > 100
        || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err("漫剧创作请求号无效。".into());
    }
    Ok(directory.join(format!("{id}.json")))
}

fn save(path: &Path, request: &SavedRequest) -> Result<(), String> {
    fs::create_dir_all(path.parent().ok_or("请求目录无效。")?).map_err(|e| e.to_string())?;
    project_storage::atomic_write(
        path,
        &serde_json::to_vec(request).map_err(|e| e.to_string())?,
    )
    .map_err(|e| format!("无法保存漫剧创作请求：{e}"))
}

async fn submit(
    client: &reqwest::Client,
    config: &AiConfig,
    body: &Value,
) -> Result<Value, String> {
    let response = client
        .post(endpoint(config, "generations"))
        .bearer_auth(config.api_key.trim())
        .header(
            "Idempotency-Key",
            body["request_id"].as_str().ok_or("请求号缺失。")?,
        )
        .json(body)
        .send()
        .await
        .map_err(|e| {
            format!(
                "漫剧创作提交结果未知：{}。请从原请求日志恢复，勿重新生成。",
                e.without_url()
            )
        })?;
    let status = response.status();
    let payload: Value = response
        .json()
        .await
        .map_err(|_| "漫剧创作提交返回非 JSON 结果，请恢复原请求，勿重新生成。")?;
    // Even an error can contain a task that was already created.
    if payload["task"]["id"].as_str().is_some() {
        return Ok(payload["task"].clone());
    }
    if !status.is_success() || payload["ok"] != true {
        return Err(safe_error(&payload, config.api_key.trim()));
    }
    Err("漫剧创作未返回任务号，请从原请求日志恢复。".into())
}

fn task_result(task: &Value, key: &str) -> Result<Option<String>, String> {
    match task["status"].as_str().unwrap_or("") {
        "succeeded" => {
            let url = task["output_url"]
                .as_str()
                .filter(|v| v.starts_with("https://") || v.starts_with("http://"))
                .ok_or("漫剧创作任务成功但未返回下载地址，请继续查询原任务。")?;
            Ok(Some(url.to_owned()))
        }
        "failed" => Err(format!(
            "漫剧创作生成失败：{}",
            task["error"]
                .as_str()
                .or_else(|| task["error"]["message"].as_str())
                .unwrap_or("请检查平台任务记录和退款状态。")
        )
        .replace(key, "[已隐藏]")),
        "queued" | "reserved" | "submitting" | "processing" | "review" => Ok(None),
        _ => Err("漫剧创作返回未知任务状态，请继续查询原任务。".into()),
    }
}

async fn poll(
    client: &reqwest::Client,
    config: &AiConfig,
    id: &str,
    interval: Duration,
    timeout: Duration,
) -> Result<String, String> {
    if id.is_empty()
        || id.len() > 200
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("漫剧创作任务号无效。".into());
    }
    let deadline = std::time::Instant::now() + timeout;
    while std::time::Instant::now() < deadline {
        match client
            .get(endpoint(config, &format!("tasks/{id}")))
            .bearer_auth(config.api_key.trim())
            .send()
            .await
        {
            Err(_) => {}
            Ok(response)
                if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS
                    || response.status().is_server_error() => {}
            Ok(response) => {
                let payload = read_json(response, config.api_key.trim()).await?;
                if let Some(url) = task_result(&payload["task"], config.api_key.trim())? {
                    return Ok(url);
                }
            }
        }
        tokio::time::sleep(interval).await;
    }
    Err("任务仍在排队、生成或核对中，请在请求日志中继续查询；未重复创建任务。".into())
}

async fn acquire_task(
    client: &reqwest::Client,
    input: &VideoGenerationInput,
    directory: &Path,
    request_id: &str,
) -> Result<String, String> {
    let path = journal_path(directory, request_id)?;
    let mut saved: SavedRequest = if path.exists() {
        serde_json::from_slice(&fs::read(&path).map_err(|e| e.to_string())?)
            .map_err(|_| "无法读取原漫剧创作请求，不能重新建单。")?
    } else {
        if input.manju_resume {
            return Err("原请求资料不存在，未重新创建任务。请在平台查询原任务。".into());
        }
        let model = detail(&client, &input.config).await?;
        let request = SavedRequest {
            base_url: input
                .config
                .base_url
                .trim()
                .trim_end_matches('/')
                .to_owned(),
            model: input.config.model.clone(),
            project_id: input.project_id.clone(),
            credential_tag: credential_tag(&input.config.api_key),
            body: request_body(input, &model, request_id)?,
            task_id: None,
        };
        save(&path, &request)?;
        request
    };
    if saved.base_url != input.config.base_url.trim().trim_end_matches('/')
        || saved.model != input.config.model
        || saved.project_id != input.project_id
        || saved.credential_tag != credential_tag(&input.config.api_key)
    {
        return Err("请使用原 API 地址、模型、项目和 API Key 恢复任务；未重新提交。".into());
    }
    if saved.task_id.is_none() {
        let task = submit(&client, &input.config, &saved.body).await?;
        saved.task_id = task["id"].as_str().map(str::to_owned);
        save(&path, &saved)?;
    }
    let id = saved.task_id.ok_or("漫剧创作任务号缺失。")?;
    Ok(id)
}

pub(crate) async fn generate(
    app: &AppHandle,
    input: &VideoGenerationInput,
) -> Result<Vec<VideoPreview>, String> {
    validate_ai_config(&input.config)?;
    let client = client()?;
    let directory = app_data_directory(app)?.join("manju-requests");
    let request_id = input.request_id.as_deref().ok_or("漫剧创作请求号缺失。")?;
    let result = async {
        let id = acquire_task(&client, input, &directory, request_id).await?;
        let url = poll(
            &client,
            &input.config,
            &id,
            Duration::from_secs(12),
            Duration::from_secs(7200),
        )
        .await?;
        match cache_video_previews(app, &client, input, vec![url]).await {
            Ok(videos) => Ok(videos),
            Err(error)
                if error.contains("401") || error.contains("403") || error.contains("404") =>
            {
                let payload = get(&client, &input.config, &format!("tasks/{id}")).await?;
                let fresh = task_result(&payload["task"], &input.config.api_key)?
                    .ok_or("原任务暂不可下载，请稍后继续查询。")?;
                cache_video_previews(app, &client, input, vec![fresh]).await
            }
            Err(error) => Err(error),
        }
    }
    .await;
    result.map_err(|error: String| {
        format!("{error}\n漫剧创作请求号：{request_id}。请从请求日志继续查询并下载，勿重新生成。")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };

    fn model() -> Value {
        json!({"id":"public-model","product_type":"video","price_version":"v1","seconds":10,
            "duration_options":[4,5,6,7,8,9,10,11,12,13,14,15],"ratio":"16:9","accepted_ratios":["16:9","9:16"],
            "capabilities":{"image_reference":true,"max_images":10,"max_total_references":10,
                "image_formats":[".png",".jpg",".webp"],"max_file_bytes":1024,"max_image_total_bytes":2048,"max_request_bytes":8192}})
    }
    fn input(base: &str) -> VideoGenerationInput {
        serde_json::from_value(json!({"config":{"baseUrl":base,"apiKey":"fixture-secret","model":"mj-video-seedance-2-0-720p-r01"},
            "apiFormat":"manju","prompt":"@Image1 人物走路","seconds":"10","priceVersion":"v1","requestId":"test-id"})).unwrap()
    }
    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
    }

    fn server(
        responses: Vec<(u16, Value)>,
    ) -> (String, std::thread::JoinHandle<Vec<(String, Value)>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let mut captured = vec![];
            for (status, value) in responses {
                let deadline = std::time::Instant::now() + Duration::from_secs(10);
                let mut stream = loop {
                    match listener.accept() {
                        Ok((stream, _)) => break stream,
                        Err(error)
                            if error.kind() == std::io::ErrorKind::WouldBlock
                                && std::time::Instant::now() < deadline =>
                        {
                            std::thread::sleep(Duration::from_millis(5))
                        }
                        Err(error) => panic!("fixture accept: {error}"),
                    }
                };
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut bytes = vec![];
                let mut chunk = [0u8; 4096];
                let (end, size) = loop {
                    let count = stream.read(&mut chunk).unwrap();
                    assert!(count > 0);
                    bytes.extend_from_slice(&chunk[..count]);
                    if let Some(end) = bytes.windows(4).position(|v| v == b"\r\n\r\n") {
                        let header = String::from_utf8_lossy(&bytes[..end]);
                        let size = header
                            .lines()
                            .find_map(|v| {
                                v.to_lowercase()
                                    .strip_prefix("content-length:")
                                    .map(|v| v.trim().parse::<usize>().unwrap())
                            })
                            .unwrap_or(0);
                        break (end + 4, size);
                    }
                };
                while bytes.len() < end + size {
                    let count = stream.read(&mut chunk).unwrap();
                    assert!(count > 0);
                    bytes.extend_from_slice(&chunk[..count]);
                }
                captured.push((
                    String::from_utf8_lossy(&bytes[..end]).to_string(),
                    serde_json::from_slice(&bytes[end..end + size]).unwrap_or(Value::Null),
                ));
                let body = value.to_string();
                write!(stream,"HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
            }
            captured
        });
        (base, handle)
    }

    #[test]
    fn body_checks_quote_and_capabilities_and_preserves_all_ten_images_in_order() {
        let mut input = input("https://example.test/open-api/v1");
        input.reference_images = (0..10)
            .map(|i| format!("https://example.test/{i}.png"))
            .collect();
        let body = request_body(&input, &model(), "test-id").unwrap();
        assert_eq!(body["api_id"], "public-model");
        assert_eq!(body["request_id"], "test-id");
        assert_eq!(body["media_files"]["images"].as_array().unwrap().len(), 10);
        assert_eq!(
            body["media_files"]["images"][9],
            "https://example.test/9.png"
        );
        assert!(body.get("resolution").is_none());
        input
            .reference_images
            .push("https://example.test/11.png".into());
        assert!(request_body(&input, &model(), "id").is_err());
        input.reference_images = vec!["data:image/png;base64,SGk=".into()];
        assert_eq!(
            request_body(&input, &model(), "id").unwrap()["media_files"]["images"][0]["data"],
            "SGk="
        );
        input.price_version = Some("old".into());
        assert!(request_body(&input, &model(), "id")
            .unwrap_err()
            .contains("报价"));
        input.price_version = Some("v1".into());
        input.seconds = Some("30".into());
        assert!(request_body(&input, &model(), "id").is_err());
        input.seconds = Some("10".into());
        input.reference_images = vec!["data:image/png;base64,aW52YWxpZA==".into(); 2];
        let mut small = model();
        small["capabilities"]["max_file_bytes"] = json!(1);
        assert!(request_body(&input, &small, "id").is_err());
    }

    #[test]
    fn resume_replays_identical_body_and_id_then_only_polls_saved_task() {
        let (base, handle) = server(vec![
            (200, json!({"ok":true,"data":model()})),
            (
                502,
                json!({"ok":false,"error":{"code":"gateway","message":"unknown result"}}),
            ),
            (
                200,
                json!({"ok":true,"duplicate":true,"task":{"id":"original-task","status":"processing"}}),
            ),
            (429, json!({"ok":false})),
            (200, json!({"ok":true,"task":{"status":"review"}})),
            (
                200,
                json!({"ok":true,"task":{"status":"succeeded","output_url":"https://example.test/final.mp4"}}),
            ),
        ]);
        let directory = std::env::temp_dir().join(format!(
            "aidy-manju-test-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let mut input = input(&base);
        runtime().block_on(async {
            let client = reqwest::Client::builder().no_proxy().build().unwrap();
            assert!(acquire_task(&client, &input, &directory, "test-id")
                .await
                .is_err());
            // Resume ignores edited prompt and missing redacted references.
            input.manju_resume = true;
            input.prompt = "new prompt must not be submitted".into();
            let id = acquire_task(&client, &input, &directory, "test-id")
                .await
                .unwrap();
            assert_eq!(id, "original-task");
            assert_eq!(
                acquire_task(&client, &input, &directory, "test-id")
                    .await
                    .unwrap(),
                id
            );
            let url = poll(
                &client,
                &input.config,
                &id,
                Duration::from_millis(1),
                Duration::from_secs(3),
            )
            .await
            .unwrap();
            assert_eq!(url, "https://example.test/final.mp4");
            input.config.api_key = "rotated-key".into();
            assert!(acquire_task(&client, &input, &directory, "test-id")
                .await
                .unwrap_err()
                .contains("API Key"));
        });
        let requests = handle.join().unwrap();
        assert_eq!(requests.len(), 6);
        assert_eq!(requests[1].1, requests[2].1);
        assert!(requests[1]
            .0
            .to_lowercase()
            .contains("idempotency-key: test-id"));
        assert_eq!(requests[1].1["prompt"], "@Image1 人物走路");
        assert!(requests[3..]
            .iter()
            .all(|v| v.0.starts_with("GET /tasks/original-task ")));
        let saved = fs::read_to_string(journal_path(&directory, "test-id").unwrap()).unwrap();
        assert!(!saved.contains("fixture-secret"));
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn failed_review_and_unknown_states_never_become_downloads() {
        assert!(task_result(&json!({"status":"failed","error":"fixture-secret denied","output_url":"https://bad.test/fake.mp4"}),"fixture-secret").unwrap_err().contains("[已隐藏]"));
        for status in ["review", "queued", "processing", "submitting", "reserved"] {
            assert_eq!(
                task_result(
                    &json!({"status":status,"output_url":"https://bad.test/fake.mp4"}),
                    "key"
                )
                .unwrap(),
                None
            );
        }
        assert!(task_result(&json!({"status":"succeeded"}), "key").is_err());
        assert!(journal_path(Path::new("fixture"), "../escape").is_err());
    }
}
