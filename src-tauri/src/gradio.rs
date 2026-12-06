use super::ImageGenerationInput;
use super::{decode_image_data_url, VideoGenerationInput};
use serde::Serialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
mod unified;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GradioConnection {
    version: String,
    reference_limit: usize,
    result_bridge: bool,
    service_kind: &'static str,
}

struct Service {
    base: String,
    api: String,
    config: Value,
    info: Value,
    client: reqwest::Client,
}

fn base_url(value: &str) -> Result<String, String> {
    let url = reqwest::Url::parse(value.trim())
        .map_err(|_| "请填写有效的 Gradio 地址，例如 http://127.0.0.1:7861。".to_owned())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("请填写 http:// 或 https:// 服务地址，不要包含凭据或查询参数。".to_owned());
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

async fn read_json(response: reqwest::Response) -> Result<Value, String> {
    let status = response.status();
    if !status.is_success() {
        let payload = response.json::<Value>().await.unwrap_or(Value::Null);
        let detail = payload["detail"]
            .as_str()
            .or_else(|| payload["message"].as_str())
            .unwrap_or("请查看服务日志。");
        return Err(format!(
            "Gradio 返回 HTTP {}：{}",
            status.as_u16(),
            detail.chars().take(1000).collect::<String>()
        ));
    }
    response
        .json()
        .await
        .map_err(|_| "Gradio 返回了无效的 JSON 数据。".to_owned())
}

fn transport(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "Gradio 请求超时，请检查本地服务是否正常运行。".to_owned()
    } else {
        format!("无法连接 Gradio，请确认服务地址和端口：{error}")
    }
}

impl Service {
    async fn has_result_bridge(&self) -> Result<bool, String> {
        let response = self
            .client
            .get(format!("{}/aidirector/v1/health", self.base))
            .send()
            .await
            .map_err(transport)?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(false);
        }
        let payload = read_json(response).await?;
        Ok(payload["protocol"] == "minimax-h3-results-v1")
    }

    async fn task_result(&self, task_id: &str) -> Result<Option<Vec<String>>, String> {
        let response = self
            .client
            .get(format!("{}/aidirector/v1/tasks/{task_id}", self.base))
            .send()
            .await
            .map_err(transport)?;
        let task = read_json(response).await?;
        result_urls(&task, &self.base)
    }
    async fn connect(base: &str) -> Result<Self, String> {
        let base = base_url(base)?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(transport)?;
        let config = read_json(
            client
                .get(format!("{base}/config"))
                .send()
                .await
                .map_err(transport)?,
        )
        .await?;
        let prefix = config
            .get("api_prefix")
            .and_then(Value::as_str)
            .unwrap_or("/gradio_api");
        if !prefix.starts_with('/')
            || prefix.contains("..")
            || prefix.contains('?')
            || prefix.contains('#')
        {
            return Err("Gradio API 路径无效。".to_owned());
        }
        let api = format!("{base}{}", prefix.trim_end_matches('/'));
        let info = read_json(
            client
                .get(format!("{api}/info"))
                .send()
                .await
                .map_err(transport)?,
        )
        .await?;
        for name in ["add_task_to_queue", "refresh_ui_and_process_queue"] {
            if !config["dependencies"]
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item["api_name"] == name))
                || info["named_endpoints"][format!("/{name}")].is_null()
            {
                return Err(format!(
                    "该 Gradio 未开放 {name} 接口，当前适配支持 MiniMax-H3 封装。"
                ));
            }
        }
        let service = Self {
            base,
            api,
            config,
            info,
            client,
        };
        let names: Vec<_> = service
            .parameters("add_task_to_queue")?
            .iter()
            .filter_map(|p| p["parameter_name"].as_str())
            .collect();
        if !["text_z", "width", "height", "length", "model_type", "img"]
            .iter()
            .all(|name| names.contains(name))
        {
            return Err("MiniMax-H3 生成接口参数不兼容，请检查 Gradio 版本。".to_owned());
        }
        Ok(service)
    }

    fn parameters(&self, name: &str) -> Result<&Vec<Value>, String> {
        self.info["named_endpoints"][format!("/{name}")]["parameters"]
            .as_array()
            .ok_or_else(|| "Gradio 缺少参数定义。".to_owned())
    }

    fn dependency(&self, name: &str) -> Result<&Value, String> {
        self.config["dependencies"]
            .as_array()
            .and_then(|items| items.iter().find(|item| item["api_name"] == name))
            .ok_or_else(|| format!("Gradio 缺少 {name} 接口。"))
    }

    fn component(&self, id: &Value) -> Result<&Value, String> {
        self.config["components"]
            .as_array()
            .and_then(|items| items.iter().find(|item| item["id"] == *id))
            .ok_or_else(|| "Gradio 缺少组件定义。".to_owned())
    }

    fn inputs(
        &self,
        name: &str,
        overrides: &std::collections::HashMap<String, Value>,
    ) -> Result<Vec<Value>, String> {
        let mut parameters = self.parameters(name)?.iter();
        self.dependency(name)?["inputs"]
            .as_array()
            .ok_or_else(|| "Gradio 缺少输入定义。".to_owned())?
            .iter()
            .map(|id| {
                let component = self.component(id)?;
                if component["type"] == "state" {
                    return Ok(Value::Null);
                }
                let parameter = parameters
                    .next()
                    .ok_or_else(|| "Gradio 参数数量与组件不一致。".to_owned())?;
                let key = parameter["parameter_name"].as_str().unwrap_or_default();
                Ok(overrides.get(key).cloned().unwrap_or_else(|| {
                    parameter
                        .get("parameter_default")
                        .cloned()
                        .unwrap_or(Value::Null)
                }))
            })
            .collect()
    }

    async fn call(
        &self,
        name: &str,
        session: &str,
        data: Vec<Value>,
    ) -> Result<Vec<Value>, String> {
        let id = self.dependency(name)?["id"].clone();
        let event = read_json(
            self.client
                .post(format!("{}/queue/join", self.api))
                .json(&json!({"data":data,"session_hash":session,"fn_index":id}))
                .send()
                .await
                .map_err(transport)?,
        )
        .await?;
        let event_id = event["event_id"]
            .as_str()
            .ok_or_else(|| "Gradio 未返回事件 ID。".to_owned())?;
        let mut response = self
            .client
            .get(format!("{}/queue/data", self.api))
            .query(&[("session_hash", session)])
            .send()
            .await
            .map_err(transport)?;
        if !response.status().is_success() {
            return Err(format!(
                "无法读取 Gradio 队列：HTTP {}。",
                response.status().as_u16()
            ));
        }
        let mut pending = Vec::new();
        while let Some(bytes) = response.chunk().await.map_err(transport)? {
            pending.extend_from_slice(&bytes);
            if pending.len() > 8 * 1024 * 1024 {
                return Err("Gradio 事件数据过大。".to_owned());
            }
            while let Some(end) = pending.iter().position(|byte| *byte == b'\n') {
                let line: Vec<_> = pending.drain(..=end).collect();
                let text = String::from_utf8_lossy(&line);
                if let Some(data) = text.trim().strip_prefix("data:") {
                    let message: Value = serde_json::from_str(data.trim())
                        .map_err(|_| "Gradio 队列事件格式无效。".to_owned())?;
                    if message["msg"] == "queue_full" || message["msg"] == "unexpected_error" {
                        return Err("Gradio 队列不可用，请查看服务日志。".to_owned());
                    }
                    if message["event_id"] == event_id && message["msg"] == "process_completed" {
                        return completed_event(&message);
                    }
                }
            }
        }
        Err("Gradio 队列连接已断开，未收到完成事件。".to_owned())
    }

    async fn upload_image(&self, image: &str, index: usize) -> Result<Value, String> {
        let (mime, bytes) = decode_image_data_url(image)?;
        if !mime.starts_with("image/") || bytes.len() > 20 * 1024 * 1024 {
            return Err("Gradio 参考图必须为不超过 20MB 的图片。".to_owned());
        }
        let extension = match mime.as_str() {
            "image/png" => "png",
            "image/webp" => "webp",
            "image/jpeg" => "jpg",
            _ => return Err("Gradio 参考图支持 PNG、JPEG 或 WebP。".to_owned()),
        };
        let filename = format!("reference-{index}.{extension}");
        let boundary = format!(
            "aidirector-{}-{index}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        );
        let mut body = format!("--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"{filename}\"\r\nContent-Type: {mime}\r\n\r\n").into_bytes();
        body.extend(bytes);
        body.extend(format!("\r\n--{boundary}--\r\n").as_bytes());
        let files = read_json(
            self.client
                .post(format!("{}/upload", self.api))
                .header(
                    reqwest::header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(body)
                .send()
                .await
                .map_err(transport)?,
        )
        .await?;
        let path = files[0]
            .as_str()
            .ok_or_else(|| "Gradio 未返回上传文件路径。".to_owned())?;
        Ok(json!({"path":path,"orig_name":filename,"meta":{"_type":"gradio.FileData"}}))
    }

    fn output<'a>(&self, name: &str, data: &'a [Value], component_type: &str) -> Option<&'a Value> {
        self.dependency(name).ok()?["outputs"]
            .as_array()?
            .iter()
            .enumerate()
            .find_map(|(index, id)| {
                (self.component(id).ok()?["type"] == component_type)
                    .then(|| {
                        data.get(index).map(|value| {
                            if value["__type__"] == "update" {
                                value.get("value").unwrap_or(value)
                            } else {
                                value
                            }
                        })
                    })
                    .flatten()
            })
    }
}

fn completed_event(message: &Value) -> Result<Vec<Value>, String> {
    if message["success"] != true {
        return Err(format!(
            "Gradio 调用失败：{}",
            message["output"]["error"]
                .as_str()
                .unwrap_or("请查看 Gradio 服务日志。")
        ));
    }
    message["output"]["data"]
        .as_array()
        .cloned()
        .ok_or_else(|| "Gradio 完成事件缺少结果。".to_owned())
}

#[tauri::command]
pub(crate) async fn test_gradio_connection(base_url: String) -> Result<GradioConnection, String> {
    if let Some(service) = unified::Service::connect(&base_url).await? {
        return service.connection();
    }
    let service = Service::connect(&base_url).await?;
    let limit = service
        .parameters("add_task_to_queue")?
        .iter()
        .filter(|p| p["component"] == "Image")
        .count();
    let result_bridge = service.has_result_bridge().await?;
    Ok(GradioConnection {
        version: service.config["version"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
        reference_limit: limit,
        result_bridge,
        service_kind: "legacy",
    })
}

#[tauri::command]
pub(crate) async fn test_qwen_image_connection(
    base_url: String,
) -> Result<GradioConnection, String> {
    unified::Service::connect(&base_url).await?.ok_or("该地址不是 Qwen 图片与视频统一服务，请填写统一页面的地址，例如 http://127.0.0.1:7861。")?.image_connection()
}

pub(crate) async fn generate_qwen_image(
    input: &ImageGenerationInput,
    notify: &impl Fn(&str, &str, &str),
) -> Result<Vec<String>, String> {
    if input.prompt.trim().is_empty() {
        return Err("图片提示词不能为空。".to_owned());
    }
    unified::Service::connect(&input.config.base_url)
        .await?
        .ok_or("该地址不是 Qwen 图片与视频统一服务，请检查地址和端口。")?
        .generate_image(input, notify)
        .await
}

fn dimensions(
    default_width: u64,
    default_height: u64,
    ratio: Option<&str>,
) -> Result<(u64, u64), String> {
    let Some(ratio) = ratio.filter(|value| !value.trim().is_empty()) else {
        return Ok((default_width, default_height));
    };
    let (width, height) = ratio
        .split_once(':')
        .ok_or_else(|| "视频比例格式无效。".to_owned())?;
    let w = width
        .parse::<f64>()
        .map_err(|_| "视频比例无效。".to_owned())?;
    let h = height
        .parse::<f64>()
        .map_err(|_| "视频比例无效。".to_owned())?;
    if !w.is_finite() || !h.is_finite() || w <= 0.0 || h <= 0.0 || !(0.2..=5.0).contains(&(w / h)) {
        return Err("视频比例超出支持范围。".to_owned());
    }
    let area = (default_width * default_height) as f64;
    Ok((
        ((area * w / h).sqrt() / 32.0).round().max(1.0) as u64 * 32,
        ((area * h / w).sqrt() / 32.0).round().max(1.0) as u64 * 32,
    ))
}

fn requested_dimensions(
    default_width: u64,
    default_height: u64,
    ratio: Option<&str>,
    width: Option<u64>,
    height: Option<u64>,
) -> Result<(u64, u64), String> {
    let (width, height) = match (width, height) {
        (Some(width), Some(height)) => (width, height),
        (None, None) => dimensions(default_width, default_height, ratio)?,
        _ => return Err("视频分辨率必须同时提供宽度和高度。".to_owned()),
    };
    if width < 32 || height < 32 || width % 32 != 0 || height % 32 != 0 {
        return Err("视频宽度和高度必须为至少 32 的整数，并按 32 像素对齐。".to_owned());
    }
    if width > (1344 * 768) / height {
        return Err("视频总像素数不能超过 1344 × 768。".to_owned());
    }
    Ok((width, height))
}

fn requested_steps(steps: Option<u64>) -> Result<u64, String> {
    let steps = steps.unwrap_or(6);
    if !(1..=10000).contains(&steps) {
        return Err("MiniMax-H3 总采样次数必须是 1～10000 的整数。".to_owned());
    }
    Ok(steps)
}

struct SamplingSettings {
    engine: &'static str,
    steps: u64,
    lowres: Option<(f64, u64)>,
}

fn requested_sampling(input: &VideoGenerationInput) -> Result<SamplingSettings, String> {
    let engine = match input.engine.as_deref().unwrap_or("selflift") {
        "selflift" => "selflift",
        "continuum" => "continuum",
        _ => return Err("MiniMax-H3 视频生成引擎仅支持 SelfLift 或 Continuum。".to_owned()),
    };
    let steps = requested_steps(input.steps)?;
    let lowres = if engine == "selflift" {
        if steps < 2 {
            return Err("SelfLift 总采样次数至少为 2。".to_owned());
        }
        let scale = input.lowres_scale.unwrap_or(0.5);
        let low_steps = input.transition_step.unwrap_or(5.min(steps - 1));
        if !scale.is_finite() || !(0.25..=1.0).contains(&scale) {
            return Err("低分辨率比例必须在 0.25～1 之间。".to_owned());
        }
        if low_steps == 0 || low_steps >= steps {
            return Err("低分辨率采样步数必须至少为 1，且小于总采样次数。".to_owned());
        }
        Some((scale, low_steps))
    } else {
        None
    };
    Ok(SamplingSettings {
        engine,
        steps,
        lowres,
    })
}

fn legacy_sampling_overrides(
    parameters: &[Value],
    sampling: &SamplingSettings,
) -> Result<std::collections::HashMap<String, Value>, String> {
    let supports = |name: &str| {
        parameters
            .iter()
            .any(|parameter| parameter["parameter_name"] == name)
    };
    if !supports("step") {
        return Err("当前 MiniMax-H3 服务未提供总采样次数参数，请检查服务版本。".to_owned());
    }
    if sampling.engine == "selflift"
        && ["unified_engine", "lowres_scale", "transition_step"]
            .iter()
            .any(|name| !supports(name))
    {
        return Err(
            "当前 Gradio 服务不支持 SelfLift 参数，请更新服务或选择 Continuum · 分段生成。"
                .to_owned(),
        );
    }
    let mut values = std::collections::HashMap::from([("step".to_owned(), json!(sampling.steps))]);
    if supports("unified_engine") {
        values.insert("unified_engine".to_owned(), json!(sampling.engine));
    }
    if let Some((scale, low_steps)) = sampling.lowres {
        values.insert("lowres_scale".to_owned(), json!(scale));
        values.insert("transition_step".to_owned(), json!(low_steps));
        values.insert("detail_refine".to_owned(), json!(false));
    }
    Ok(values)
}

pub(crate) async fn generate(input: &VideoGenerationInput) -> Result<Vec<String>, String> {
    if input.prompt.trim().is_empty() {
        return Err("视频提示词不能为空。".to_owned());
    }
    let sampling = requested_sampling(input)?;
    if let Some(service) = unified::Service::connect(&input.config.base_url).await? {
        return service.generate(input).await;
    }
    let service = Service::connect(&input.config.base_url).await?;
    if !service.has_result_bridge().await? {
        return Err("Gradio 尚未启用任务结果回传补丁，请安装补丁并重启 Gradio 服务后再生成，避免视频完成后无法返回。".to_owned());
    }
    let parameters = service.parameters("add_task_to_queue")?;
    let sampling_overrides = legacy_sampling_overrides(&parameters, &sampling)?;
    let reference_keys: Vec<_> = parameters
        .iter()
        .filter(|p| p["component"] == "Image")
        .filter_map(|p| p["parameter_name"].as_str())
        .collect();
    if input.reference_images.len() > reference_keys.len() {
        return Err(format!(
            "该 Gradio 最多支持 {} 张参考图片。",
            reference_keys.len()
        ));
    }
    let defaults = |key: &str| {
        parameters
            .iter()
            .find(|p| p["parameter_name"] == key)
            .and_then(|p| p["parameter_default"].as_u64())
            .unwrap_or(if key == "width" { 960 } else { 544 })
    };
    let (width, height) = requested_dimensions(
        defaults("width"),
        defaults("height"),
        input.aspect_ratio.as_deref(),
        input.width,
        input.height,
    )?;
    let mut overrides = std::collections::HashMap::from([
        ("text_z".to_owned(), json!(input.prompt.trim())),
        ("width".to_owned(), json!(width)),
        ("height".to_owned(), json!(height)),
        (
            "model_type".to_owned(),
            json!(if input.reference_images.is_empty() {
                "文图生视频"
            } else {
                "全能参考"
            }),
        ),
        // Optional effect modes should never inherit a different task's purpose.
        ("chunks".to_owned(), json!(1)),
        ("movie".to_owned(), json!(false)),
        ("facerefine".to_owned(), json!(false)),
        ("lora_face".to_owned(), json!(false)),
        ("long_audio".to_owned(), json!(false)),
        ("upscale".to_owned(), json!(false)),
        ("up_s".to_owned(), json!(false)),
    ]);
    overrides.extend(sampling_overrides);
    if let Some(seconds) = input.seconds.as_deref() {
        overrides.insert(
            "length".to_owned(),
            json!(super::normalize_video_seconds(seconds, 15)?
                .parse::<u8>()
                .unwrap()),
        );
    }
    for (index, image) in input.reference_images.iter().enumerate() {
        overrides.insert(
            reference_keys[index].to_owned(),
            service.upload_image(image, index).await?,
        );
    }
    let session = format!(
        "aidirector-{}-{}",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default(),
        super::NEXT_GENERATED_IMAGE_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    );
    let submitted = service
        .call(
            "add_task_to_queue",
            &session,
            service.inputs("add_task_to_queue", &overrides)?,
        )
        .await?;
    let summary = service
        .output("add_task_to_queue", &submitted, "textbox")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if summary.contains("失败") || summary.contains("错误") {
        return Err(format!("Gradio 未接受任务：{summary}"));
    }
    let task_id = submitted_task_id(summary)?;
    let deadline = Instant::now() + Duration::from_secs(3600);
    while Instant::now() < deadline {
        if let Some(urls) = service.task_result(&task_id).await? {
            return Ok(urls);
        }
        // The wrapper starts queued work during refresh. Its gallery and queue text
        // belong to this UI session; only the bridge can identify our task's result.
        service
            .call(
                "refresh_ui_and_process_queue",
                &session,
                service.inputs(
                    "refresh_ui_and_process_queue",
                    &std::collections::HashMap::new(),
                )?,
            )
            .await?;
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    Err("等待 Gradio 视频超过 60 分钟；任务可能仍在服务中运行，请查看 Gradio 页面。".to_owned())
}

fn submitted_task_id(summary: &str) -> Result<String, String> {
    summary
        .split(|character: char| !character.is_ascii_hexdigit() && character != '-')
        .find(|token| {
            token.len() >= 8
                && token.len() <= 36
                && token.chars().any(|character| character.is_ascii_hexdigit())
        })
        .map(str::to_owned)
        .ok_or_else(|| "Gradio 未返回可识别的任务 ID，无法查询生成结果。".to_owned())
}

fn result_urls(task: &Value, base: &str) -> Result<Option<Vec<String>>, String> {
    match task["status"].as_str() {
        Some("error") => Err(format!(
            "Gradio 视频生成失败：{}",
            task["message"].as_str().unwrap_or("请查看服务日志。")
        )),
        Some("complete") => {
            let base = reqwest::Url::parse(&format!("{base}/"))
                .map_err(|_| "Gradio 服务地址无效。".to_owned())?;
            let urls = task["videos"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(|path| {
                    base.join(path)
                        .map(|url| url.to_string())
                        .map_err(|_| "Gradio 视频下载地址无效。".to_owned())
                })
                .collect::<Result<Vec<_>, _>>()?;
            if urls.is_empty() {
                Err(format!(
                    "Gradio 任务已结束，但没有返回视频文件：{}",
                    task["message"].as_str().unwrap_or_default()
                ))
            } else {
                Ok(Some(urls))
            }
        }
        Some("queued" | "running") => Ok(None),
        _ => Err("Gradio 返回了无效的任务状态。".to_owned()),
    }
}

fn gallery_urls(gallery: Option<&Value>, base: &str, api: &str) -> Result<Vec<String>, String> {
    let mut urls = Vec::new();
    for item in gallery.and_then(Value::as_array).into_iter().flatten() {
        let Some(video) = item.get("video") else {
            continue;
        };
        let url = if let Some(url) = video.get("url").and_then(Value::as_str) {
            reqwest::Url::parse(&format!("{base}/"))
                .unwrap()
                .join(url)
                .map_err(|_| "Gradio 视频地址无效。".to_owned())?
                .to_string()
        } else if let Some(path) = video.get("path").and_then(Value::as_str) {
            let mut url = reqwest::Url::parse(&format!("{api}/file=")).unwrap();
            url.set_path(&format!("{}{}", url.path(), path));
            url.to_string()
        } else {
            continue;
        };
        if !urls.contains(&url) {
            urls.push(url);
        }
    }
    Ok(urls)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn task_results_return_completion_even_without_a_gallery_update() {
        assert_eq!(
            submitted_task_id("任务 bc1ca076 已添加").unwrap(),
            "bc1ca076"
        );
        assert!(
            result_urls(&json!({"status":"running"}), "http://localhost:7861")
                .unwrap()
                .is_none()
        );
        let urls = result_urls(
            &json!({"status":"complete","videos":["/aidirector/v1/tasks/bc1ca076/videos/0"]}),
            "http://localhost:7861",
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            urls,
            vec!["http://localhost:7861/aidirector/v1/tasks/bc1ca076/videos/0"]
        );
        assert!(result_urls(
            &json!({"status":"complete","videos":[]}),
            "http://localhost:7861"
        )
        .is_err());
        assert!(result_urls(
            &json!({"status":"error","message":"GPU failed"}),
            "http://localhost:7861"
        )
        .unwrap_err()
        .contains("GPU failed"));
    }
    #[test]
    fn queue_result_requires_success() {
        assert!(
            completed_event(&json!({"success":false,"output":{"error":"GPU unavailable"}}))
                .unwrap_err()
                .contains("GPU unavailable")
        );
        assert_eq!(
            completed_event(&json!({"success":true,"output":{"data":[null,"done"]}})).unwrap(),
            vec![Value::Null, json!("done")]
        );
    }
    #[test]
    fn dimensions_preserve_area_and_comfyui_alignment() {
        let (width, height) = dimensions(960, 544, Some("9:16")).unwrap();
        assert!(height > width);
        assert_eq!(width % 32, 0);
        assert_eq!(height % 32, 0);
        assert!(dimensions(960, 544, Some("0:16")).is_err());
        assert_eq!(dimensions(960, 544, None).unwrap(), (960, 544));
    }
    #[test]
    fn sampling_steps_default_and_validate_backend_limits() {
        assert_eq!(requested_steps(None).unwrap(), 6);
        for steps in [1, 6, 12, 10000] {
            assert_eq!(requested_steps(Some(steps)).unwrap(), steps);
        }
        for steps in [0, 10001, u64::MAX] {
            assert!(requested_steps(Some(steps)).is_err());
        }
    }
    fn sampling_input(overrides: Value) -> VideoGenerationInput {
        let mut value = json!({"config":{"baseUrl":"http://127.0.0.1:1","apiKey":"","model":""},"prompt":"Test"});
        for (key, item) in overrides.as_object().unwrap() {
            value[key] = item.clone();
        }
        serde_json::from_value(value).unwrap()
    }
    #[test]
    fn sampling_plan_defaults_and_invalid_combinations() {
        let defaults = requested_sampling(&sampling_input(json!({}))).unwrap();
        assert_eq!(defaults.engine, "selflift");
        assert_eq!(defaults.steps, 6);
        assert_eq!(defaults.lowres, Some((0.5, 5)));
        assert_eq!(
            requested_sampling(&sampling_input(json!({"steps":2})))
                .unwrap()
                .lowres,
            Some((0.5, 1))
        );
        for values in [
            json!({"engine":"unknown"}),
            json!({"steps":1}),
            json!({"lowresScale":0.2}),
            json!({"lowresScale":1.1}),
            json!({"transitionStep":0}),
            json!({"steps":6,"transitionStep":6}),
        ] {
            assert!(requested_sampling(&sampling_input(values)).is_err());
        }
        let mut nonfinite = sampling_input(json!({}));
        nonfinite.lowres_scale = Some(f64::NAN);
        assert!(requested_sampling(&nonfinite).is_err());
        let continuum = requested_sampling(&sampling_input(
            json!({"engine":"continuum","steps":1,"lowresScale":0,"transitionStep":100}),
        ))
        .unwrap();
        assert!(continuum.lowres.is_none());
        assert_eq!(continuum.steps, 1);
    }
    #[test]
    fn legacy_engine_capabilities_are_checked_and_lowres_is_only_overridden_for_selflift() {
        let parameters = json!([{"parameter_name":"step"},{"parameter_name":"unified_engine"},{"parameter_name":"lowres_scale"},{"parameter_name":"transition_step"}]);
        let parameters = parameters.as_array().unwrap();
        let selflift = requested_sampling(&sampling_input(
            json!({"lowresScale":0.75,"transitionStep":3}),
        ))
        .unwrap();
        let values = legacy_sampling_overrides(parameters, &selflift).unwrap();
        assert_eq!(values["unified_engine"], "selflift");
        assert_eq!(values["step"], 6);
        assert_eq!(values["lowres_scale"], 0.75);
        assert_eq!(values["transition_step"], 3);
        assert_eq!(values["detail_refine"], false);
        assert!(legacy_sampling_overrides(&parameters[..1], &selflift).is_err());
        let continuum = requested_sampling(&sampling_input(json!({"engine":"continuum"}))).unwrap();
        let values = legacy_sampling_overrides(parameters, &continuum).unwrap();
        assert_eq!(values["unified_engine"], "continuum");
        assert!(!values.contains_key("lowres_scale"));
        assert!(!values.contains_key("transition_step"));
        assert!(legacy_sampling_overrides(&parameters[..1], &continuum).is_ok());
    }
    #[test]
    fn requested_dimensions_use_exact_pixels_and_enforce_the_area_limit() {
        assert_eq!(
            requested_dimensions(960, 544, Some("16:9"), Some(1344), Some(768)).unwrap(),
            (1344, 768)
        );
        assert_eq!(
            requested_dimensions(960, 544, Some("9:16"), Some(768), Some(1344)).unwrap(),
            (768, 1344)
        );
        assert_eq!(
            requested_dimensions(960, 544, Some("21:9"), Some(1536), Some(672)).unwrap(),
            (1536, 672)
        );
        assert!(requested_dimensions(960, 544, None, Some(1568), Some(672)).is_err());
        assert!(requested_dimensions(960, 544, None, Some(u64::MAX - 31), Some(32)).is_err());
        assert!(requested_dimensions(960, 544, None, Some(960), None).is_err());
        assert!(requested_dimensions(960, 544, None, Some(960), Some(540)).is_err());
        assert!(requested_dimensions(960, 544, None, Some(0), Some(0)).is_err());
        assert_eq!(
            requested_dimensions(960, 544, None, None, None).unwrap(),
            (960, 544)
        );
    }
    #[test]
    fn gallery_only_returns_videos_and_handles_file_paths() {
        let gallery = json!([{"image":{"url":"http://localhost/p.png"}},{"video":{"url":"/gradio_api/file=video.mp4"}},{"video":{"path":"D:/out/a b.mp4"}}]);
        let urls = gallery_urls(
            Some(&gallery),
            "http://localhost:7861",
            "http://localhost:7861/gradio_api",
        )
        .unwrap();
        assert_eq!(urls.len(), 2);
        assert!(urls[1].contains("a%20b.mp4"));
    }
    #[test]
    fn queue_inputs_keep_state_slots_and_map_parameters_in_order() {
        let service = Service {
            base: "http://localhost".into(),
            api: "http://localhost/gradio_api".into(),
            client: reqwest::Client::new(),
            config: json!({"components":[{"id":1,"type":"state"},{"id":2,"type":"textbox"},{"id":3,"type":"number"},{"id":4,"type":"state"},{"id":5,"type":"image"}],"dependencies":[{"api_name":"add_task_to_queue","inputs":[1,2,3,4,5]}]}),
            info: json!({"named_endpoints":{"/add_task_to_queue":{"parameters":[{"parameter_name":"text_z","parameter_default":"old"},{"parameter_name":"length","parameter_default":4},{"parameter_name":"img","parameter_default":null}]}}}),
        };
        let values = service
            .inputs(
                "add_task_to_queue",
                &std::collections::HashMap::from([("text_z".into(), json!("new prompt"))]),
            )
            .unwrap();
        assert_eq!(
            values,
            vec![
                Value::Null,
                json!("new prompt"),
                json!(4),
                Value::Null,
                Value::Null
            ]
        );
    }
    #[test]
    #[ignore = "requires the user's running Gradio service; reads an empty private session"]
    fn live_service_connection_and_session_polling() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let connection = test_gradio_connection("http://127.0.0.1:7861".into())
                .await
                .unwrap();
            assert_eq!(connection.reference_limit, 9);
            let service = Service::connect("http://127.0.0.1:7861").await.unwrap();
            let session = format!(
                "aidirector-test-{}",
                chrono::Utc::now().timestamp_nanos_opt().unwrap()
            );
            for _ in 0..2 {
                let data = service
                    .inputs(
                        "refresh_ui_and_process_queue",
                        &std::collections::HashMap::new(),
                    )
                    .unwrap();
                let result = service
                    .call("refresh_ui_and_process_queue", &session, data)
                    .await
                    .unwrap();
                let urls = gallery_urls(
                    service.output("refresh_ui_and_process_queue", &result, "gallery"),
                    &service.base,
                    &service.api,
                )
                .unwrap();
                assert!(urls.is_empty());
            }
        });
    }
}
