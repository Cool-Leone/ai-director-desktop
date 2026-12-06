use super::ImageGenerationInput;
use super::{
    base_url, decode_image_data_url, read_json, requested_dimensions, requested_sampling,
    transport, GradioConnection, VideoGenerationInput,
};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

pub(super) struct Service {
    base: String,
    client: reqwest::Client,
    workflows: Value,
}

impl Service {
    pub(super) async fn connect(base: &str) -> Result<Option<Self>, String> {
        let base = base_url(base)?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(transport)?;
        let response = client
            .get(format!("{base}/api/v1/health"))
            .send()
            .await
            .map_err(transport)?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let health = read_json(response).await?;
        if health["protocol"] != "unified-comfy-v1" {
            return Ok(None);
        }
        let service = Self {
            base,
            client,
            workflows: health["workflows"].clone(),
        };
        Ok(Some(service))
    }

    fn workflow(&self, references: usize, engine: &str) -> Result<&Value, String> {
        let name = workflow_name(references, engine)?;
        let workflow = &self.workflows[name];
        if workflow["kind"] != "video" {
            return Err(format!("统一服务没有 {name} 视频工作流，请检查服务版本。"));
        }
        if workflow["available"] != true {
            let missing = workflow["missing_nodes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join("、");
            return Err(format!("视频工作流 {name} 不可用，后端缺少节点：{missing}"));
        }
        let max = workflow["inputs"]["max_images"].as_u64().unwrap_or(0) as usize;
        let min = workflow["inputs"]["min_images"].as_u64().unwrap_or(0) as usize;
        if references < min || references > max {
            return Err(format!("视频工作流 {name} 需要 {min}～{max} 张参考图片。"));
        }
        Ok(workflow)
    }

    pub(super) fn connection(&self) -> Result<GradioConnection, String> {
        // Connection testing stays compatible with services that only have Continuum.
        // Generation validates the exact engine selected for that request.
        let engine = if self.workflows["selflift_t2v"]["available"] == true {
            "selflift"
        } else {
            "continuum"
        };
        self.workflow(0, engine)?;
        self.workflow(1, engine)?;
        let references = self.workflow(2, engine)?;
        let limit = references["inputs"]["max_images"]
            .as_u64()
            .unwrap_or(0)
            .min(9) as usize;
        Ok(GradioConnection {
            version: "unified-comfy-v1".to_owned(),
            reference_limit: limit,
            result_bridge: true,
            service_kind: "unified",
        })
    }

    fn image_workflow(&self, references: usize) -> Result<&Value, String> {
        let name = image_workflow_name(references)?;
        self.named_image_workflow(name, references)
    }

    fn named_image_workflow(&self, name: &str, references: usize) -> Result<&Value, String> {
        let workflow = &self.workflows[name];
        if workflow["kind"] != "image" {
            return Err(format!("统一服务缺少 {name} 图片工作流。"));
        }
        if workflow["available"] != true {
            let missing = workflow["missing_nodes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join("、");
            return Err(format!("图片工作流 {name} 不可用，缺少节点：{missing}"));
        }
        let min = workflow["inputs"]["min_images"].as_u64().unwrap_or(0) as usize;
        let max = workflow["inputs"]["max_images"].as_u64().unwrap_or(0) as usize;
        if references < min || references > max {
            return Err(format!("图片工作流 {name} 支持 {min}～{max} 张参考图。"));
        }
        Ok(workflow)
    }

    pub(super) fn image_connection(&self) -> Result<GradioConnection, String> {
        for count in [0, 1, 2, 10] {
            self.image_workflow(count)?;
        }
        Ok(GradioConnection {
            version: "unified-comfy-v1".to_owned(),
            reference_limit: 10,
            result_bridge: true,
            service_kind: "unified",
        })
    }

    pub(super) async fn generate_image(
        &self,
        input: &ImageGenerationInput,
        notify: &impl Fn(&str, &str, &str),
    ) -> Result<Vec<String>, String> {
        let name = image_workflow_name(input.reference_images.len())?;
        self.named_image_workflow(name, input.reference_images.len())?;
        let (width, height) = image_dimensions(input)?;
        let steps = input.steps.unwrap_or(8);
        if !(1..=100).contains(&steps) {
            return Err("Qwen 图片迭代次数必须为 1～100 的整数。".to_owned());
        }
        let seed = input.seed.unwrap_or(-1);
        if !(-1..=9_007_199_254_740_991).contains(&seed) {
            return Err("随机种子必须为 -1 或不超过 9007199254740991 的非负整数。".to_owned());
        }
        // Validate all references before uploading or submitting any generation task.
        for image in &input.reference_images {
            let (mime, bytes) = decode_image_data_url(image)?;
            if !matches!(mime.as_str(), "image/png" | "image/jpeg" | "image/webp")
                || bytes.is_empty()
                || bytes.len() > 20 * 1024 * 1024
            {
                return Err("参考图支持 PNG、JPEG、WebP，单张不超过 20MB。".to_owned());
            }
        }
        let mut images = Vec::new();
        for (index, image) in input.reference_images.iter().enumerate() {
            images.push(self.upload(image, index).await?);
        }
        let mut params = json!({"width":width,"height":height,"steps":steps,"seed":seed,"reference_size":512});
        params["prompt"] = json!(input.prompt.trim());
        let request = json!({"workflow":name,"images":images,"params":params});
        let submitted = read_json(
            self.client
                .post(format!("{}/api/v1/tasks", self.base))
                .json(&request)
                .send()
                .await
                .map_err(|error| {
                    format!(
                        "{} 提交状态未知，请先在统一服务中核对任务；未自动重试。",
                        transport(error)
                    )
                })?,
        )
        .await?;
        let task_id = submitted["task_id"]
            .as_str()
            .filter(|id| valid_task_id(id))
            .ok_or("统一服务未返回有效图片任务 ID，未重复提交。")?;
        let deadline = Instant::now() + Duration::from_secs(7200);
        let mut task = submitted.clone();
        let mut last_status = String::new();
        loop {
            let result = image_result_urls(&task, &self.base, task_id)?;
            let status = task["status"].as_str().unwrap_or_default();
            if status != last_status && matches!(status, "queued" | "running" | "cancelling") {
                let message = match status {
                    "queued" => "图片任务已排队，等待本地 GPU…",
                    "running" => "正在生成图片…",
                    "complete" => "图片生成完成",
                    "cancelling" => "图片任务正在取消…",
                    _ => "图片任务状态已更新",
                };
                notify(status, task_id, message);
                last_status = status.to_owned();
            }
            if let Some(urls) = result {
                // Return durable data URLs for the test dialog and existing project cache flow.
                let mut results = Vec::new();
                for url in urls {
                    let response = self.client.get(url).send().await.map_err(transport)?;
                    if !response.status().is_success() {
                        return Err(format!(
                            "图片任务 {task_id} 下载失败：HTTP {}。",
                            response.status()
                        ));
                    }
                    if response
                        .content_length()
                        .is_some_and(|size| size > 30 * 1024 * 1024)
                    {
                        return Err("生成图片超过 30MB。".to_owned());
                    }
                    let bytes = response.bytes().await.map_err(transport)?;
                    if bytes.len() > 30 * 1024 * 1024 {
                        return Err("生成图片超过 30MB。".to_owned());
                    }
                    let extension = super::super::generated_image_extension("", &bytes)?;
                    let mime = if extension == "jpg" {
                        "image/jpeg"
                    } else if extension == "webp" {
                        "image/webp"
                    } else {
                        "image/png"
                    };
                    results.push(format!(
                        "data:{mime};base64,{}",
                        super::super::encode_base64(&bytes)
                    ));
                }
                notify("complete", task_id, "图片生成完成，结果已接收");
                return Ok(results);
            }
            if Instant::now() >= deadline {
                return Err(format!(
                    "图片任务 {task_id} 等待超过 120 分钟，请在统一服务中查看结果；未重新提交。"
                ));
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
            task = async {
                read_json(
                    self.client
                        .get(format!("{}/api/v1/tasks/{task_id}", self.base))
                        .send()
                        .await
                        .map_err(transport)?,
                )
                .await
            }
            .await
            .map_err(|error| {
                format!("{error} 图片任务 ID：{task_id}；请在统一服务查看，未重新提交。")
            })?;
        }
    }

    async fn upload(&self, image: &str, index: usize) -> Result<String, String> {
        let (mime, bytes) = decode_image_data_url(image)?;
        if bytes.is_empty() || bytes.len() > 20 * 1024 * 1024 {
            return Err("参考图必须为不超过 20MB 的图片。".to_owned());
        }
        let extension = match mime.as_str() {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/webp" => "webp",
            _ => return Err("参考图支持 PNG、JPEG 或 WebP。".to_owned()),
        };
        let boundary = format!(
            "aidirector-unified-{}-{index}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        );
        let mut body = format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"reference-{index}.{extension}\"\r\nContent-Type: {mime}\r\n\r\n").into_bytes();
        body.extend(bytes);
        body.extend(format!("\r\n--{boundary}--\r\n").as_bytes());
        let uploaded = read_json(
            self.client
                .post(format!("{}/api/v1/uploads", self.base))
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
        uploaded["path"]
            .as_str()
            .filter(|path| !path.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| "统一服务未返回参考图上传路径。".to_owned())
    }

    pub(super) async fn generate(
        &self,
        input: &VideoGenerationInput,
    ) -> Result<Vec<String>, String> {
        let sampling = requested_sampling(input)?;
        self.workflow(input.reference_images.len(), sampling.engine)?;
        let (width, height) = requested_dimensions(
            960,
            544,
            input.aspect_ratio.as_deref(),
            input.width,
            input.height,
        )?;
        let seconds =
            super::super::normalize_video_seconds(input.seconds.as_deref().unwrap_or("4"), 15)?
                .parse::<u8>()
                .map_err(|_| "视频时长无效。".to_owned())?;
        let mut images = Vec::new();
        for (index, image) in input.reference_images.iter().enumerate() {
            images.push(self.upload(image, index).await?);
        }
        let mut request = json!({ "workflow": workflow_name(images.len(), sampling.engine)?, "images": images,
            "params": { "prompt": input.prompt.trim(), "width": width, "height": height, "seconds": seconds,
                "chunks": 1, "chunk_seconds": seconds, "prompt_mode": "Fixed", "seed": -1, "steps": sampling.steps } });
        if let Some((scale, low_steps)) = sampling.lowres {
            request["params"]["lowres_scale"] = json!(scale);
            request["params"]["transition_step"] = json!(low_steps);
            request["params"]["detail_refine"] = json!(false);
        }
        let submitted = read_json(
            self.client
                .post(format!("{}/api/v1/tasks", self.base))
                .json(&request)
                .send()
                .await
                .map_err(transport)?,
        )
        .await?;
        let task_id = submitted["task_id"]
            .as_str()
            .filter(|id| valid_task_id(id))
            .ok_or("统一服务未返回有效任务 ID，未重复提交。")?;
        if let Some(urls) = result_urls(&submitted, &self.base, task_id)? {
            return Ok(urls);
        }
        let deadline = Instant::now() + Duration::from_secs(7200);
        while Instant::now() < deadline {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let task = async {
                read_json(
                    self.client
                        .get(format!("{}/api/v1/tasks/{task_id}", self.base))
                        .send()
                        .await
                        .map_err(transport)?,
                )
                .await
            }
            .await
            .map_err(|error| {
                format!("{error} 任务 ID：{task_id}；未重新提交，可在统一服务查看。")
            })?;
            if let Some(urls) = result_urls(&task, &self.base, task_id)? {
                return Ok(urls);
            }
        }
        Err(format!(
            "等待统一服务视频超过 120 分钟。任务 ID：{task_id}；请在服务中查看结果。"
        ))
    }
}

fn workflow_name(references: usize, engine: &str) -> Result<&'static str, String> {
    match (engine, references) {
        ("selflift", 0) => Ok("selflift_t2v"),
        ("selflift", 1..=9) => Ok("selflift_r2v-1"),
        ("continuum", 0) => Ok("continuum_t2v"),
        ("continuum", 1..=9) => Ok("continuum_r2v-1"),
        _ => Err("MiniMax-H3 最多支持 9 张参考图片。".to_owned()),
    }
}

fn valid_task_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(index, byte)| {
            if [8, 13, 18, 23].contains(&index) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

fn image_workflow_name(references: usize) -> Result<&'static str, String> {
    match references {
        0 => Ok("qwen_t2i"),
        1 => Ok("qwen_edit"),
        2 => Ok("qwen_edit2"),
        3..=10 => Ok("qwen_edit_multi"),
        _ => Err("本地图片服务最多支持 10 张参考图。".to_owned()),
    }
}

fn image_dimensions(input: &ImageGenerationInput) -> Result<(u64, u64), String> {
    match (input.width, input.height) {
        (Some(width), Some(height))
            if width >= 64
                && height >= 64
                && width <= 4096
                && height <= 4096
                && width % 16 == 0
                && height % 16 == 0 =>
        {
            return Ok((width, height))
        }
        (None, None) => {}
        _ => return Err("Qwen 图片宽高必须同时填写，范围 64～4096，并为 16 的倍数。".to_owned()),
    }
    let ratio = input
        .ratio
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let size = input
        .image_size
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_ascii_uppercase);
    if ratio.is_none() && size.is_none() {
        return Ok((752, 1328));
    }
    let ratio = ratio.unwrap_or("9:16");
    let (w, h) = ratio.split_once(':').ok_or("图片比例格式无效。")?;
    let w = w.parse::<f64>().map_err(|_| "图片比例无效。")?;
    let h = h.parse::<f64>().map_err(|_| "图片比例无效。")?;
    if !w.is_finite() || !h.is_finite() || w <= 0.0 || h <= 0.0 || !(0.2..=5.0).contains(&(w / h)) {
        return Err("图片比例超出支持范围。".to_owned());
    }
    let long_edge = match size.as_deref() {
        None => 1328,
        Some("1K") => 1024,
        Some("2K") => 2048,
        Some("4K") => 4096,
        _ => return Err("Qwen 图片尺寸仅支持自动、1K、2K、4K。".to_owned()),
    } as f64;
    let align = |value: f64| (value / 16.0).round().max(4.0) as u64 * 16;
    Ok(if w >= h {
        (align(long_edge), align(long_edge * h / w))
    } else {
        (align(long_edge * w / h), align(long_edge))
    })
}

fn image_result_urls(
    task: &Value,
    base: &str,
    task_id: &str,
) -> Result<Option<Vec<String>>, String> {
    task_result_urls(task, base, task_id, "image").map_err(|error| error.replace("视频", "图片"))
}

fn result_urls(task: &Value, base: &str, task_id: &str) -> Result<Option<Vec<String>>, String> {
    task_result_urls(task, base, task_id, "video")
}

fn task_result_urls(
    task: &Value,
    base: &str,
    task_id: &str,
    kind: &str,
) -> Result<Option<Vec<String>>, String> {
    if task["task_id"] != task_id || task["kind"] != kind {
        return Err("统一服务返回了其他任务或非视频结果，未导入。".to_owned());
    }
    match task["status"].as_str() {
        Some("queued" | "running" | "cancelling") => Ok(None),
        Some("error" | "cancelled") => Err(format!(
            "视频任务 {task_id} {}：{}",
            if task["status"] == "cancelled" {
                "已取消"
            } else {
                "生成失败"
            },
            task["message"].as_str().unwrap_or("请查看服务日志。")
        )),
        Some("complete") => {
            let base =
                reqwest::Url::parse(&format!("{base}/")).map_err(|_| "统一服务地址无效。")?;
            let prefix = format!("/api/v1/tasks/{task_id}/files/");
            let files = task["files"]
                .as_array()
                .ok_or("统一服务完成记录缺少结果文件。")?;
            if files.is_empty() {
                return Err("视频任务已完成，但没有返回视频文件。".to_owned());
            }
            let urls = files
                .iter()
                .map(|file| {
                    let path = file["url"].as_str().ok_or("视频文件缺少下载地址。")?;
                    let index = path
                        .strip_prefix(&prefix)
                        .ok_or("视频文件不属于当前任务，未下载。")?;
                    if index.is_empty() || !index.bytes().all(|byte| byte.is_ascii_digit()) {
                        return Err("视频下载地址无效。".to_owned());
                    }
                    base.join(path)
                        .map(|url| url.to_string())
                        .map_err(|_| "视频下载地址无效。".to_owned())
                })
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Some(urls))
        }
        _ => Err("统一服务返回了未知的视频任务状态。".to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::{Arc, Mutex},
    };
    const TASK: &str = "6b678f1f-63c1-4bb7-87dc-4a2c565bd4ee";

    fn workflows() -> Value {
        json!({
            "continuum_t2v":{"kind":"video","available":true,"inputs":{"min_images":0,"max_images":0}},
            "selflift_t2v":{"kind":"video","available":true,"inputs":{"min_images":0,"max_images":0}},
            "selflift_r2v-1":{"kind":"video","available":true,"inputs":{"min_images":1,"max_images":9}},
            "continuum_i2v-1":{"kind":"video","available":true,"inputs":{"min_images":1,"max_images":1}},
            "continuum_r2v-1":{"kind":"video","available":true,"inputs":{"min_images":1,"max_images":9}}
        })
    }

    fn qwen_workflows() -> Value {
        json!({
            "qwen_t2i":{"kind":"image","available":true,"inputs":{"min_images":0,"max_images":0}},
            "qwen_edit":{"kind":"image","available":true,"inputs":{"min_images":1,"max_images":1}},
            "qwen_edit2":{"kind":"image","available":true,"inputs":{"min_images":2,"max_images":2}},
            "qwen_edit_multi":{"kind":"image","available":true,"inputs":{"min_images":1,"max_images":10}}
        })
    }

    fn image_input(overrides: Value) -> ImageGenerationInput {
        let mut value = json!({"config":{"baseUrl":"http://localhost:7861","apiKey":"","model":""},"apiFormat":"local-qwen-image","prompt":"A teapot"});
        for (key, item) in overrides.as_object().unwrap() {
            value[key] = item.clone();
        }
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn qwen_workflows_validate_reference_limits_and_capabilities_independently_of_video() {
        assert_eq!(image_workflow_name(0).unwrap(), "qwen_t2i");
        assert_eq!(image_workflow_name(1).unwrap(), "qwen_edit");
        assert_eq!(image_workflow_name(2).unwrap(), "qwen_edit2");
        for count in 3..=10 {
            assert_eq!(image_workflow_name(count).unwrap(), "qwen_edit_multi");
        }
        assert!(image_workflow_name(11).is_err());
        let mut service = Service {
            base: "http://localhost".into(),
            client: reqwest::Client::new(),
            workflows: qwen_workflows(),
        };
        assert_eq!(service.image_connection().unwrap().reference_limit, 10);
        service.workflows["qwen_edit_multi"]["available"] = json!(false);
        service.workflows["qwen_edit_multi"]["missing_nodes"] = json!(["QwenEdit"]);
        assert!(service.image_connection().unwrap_err().contains("QwenEdit"));
    }

    #[test]
    fn qwen_dimensions_align_ratios_and_resolution_long_edge_without_using_video_limits() {
        assert_eq!(
            image_dimensions(&image_input(json!({}))).unwrap(),
            (752, 1328)
        );
        assert_eq!(
            image_dimensions(&image_input(json!({"ratio":"16:9","imageSize":"2K"}))).unwrap(),
            (2048, 1152)
        );
        assert_eq!(
            image_dimensions(&image_input(json!({"ratio":"9:16","imageSize":"1K"}))).unwrap(),
            (576, 1024)
        );
        assert_eq!(
            image_dimensions(&image_input(json!({"ratio":"21:9","imageSize":"4K"}))).unwrap(),
            (4096, 1760)
        );
        assert_eq!(
            image_dimensions(&image_input(json!({"width":256,"height":256}))).unwrap(),
            (256, 256)
        );
        for bad in [
            json!({"width":256}),
            json!({"width":257,"height":256}),
            json!({"width":0,"height":0}),
            json!({"width":4112,"height":256}),
            json!({"ratio":"NaN:1"}),
            json!({"imageSize":"8K"}),
        ] {
            assert!(image_dimensions(&image_input(bad)).is_err());
        }
    }

    #[test]
    fn qwen_results_reject_other_tasks_non_images_empty_outputs_and_failures() {
        let mut task = json!({"task_id":TASK,"kind":"image","status":"queued","files":[]});
        assert!(image_result_urls(&task, "http://localhost", TASK)
            .unwrap()
            .is_none());
        task["status"] = json!("complete");
        assert!(image_result_urls(&task, "http://localhost", TASK).is_err());
        task["files"] = json!([{"url":format!("/api/v1/tasks/{TASK}/files/0")}]);
        assert_eq!(
            image_result_urls(&task, "http://localhost", TASK)
                .unwrap()
                .unwrap()
                .len(),
            1
        );
        task["kind"] = json!("video");
        assert!(image_result_urls(&task, "http://localhost", TASK).is_err());
        task["kind"] = json!("image");
        task["task_id"] = json!("another-task");
        assert!(image_result_urls(&task, "http://localhost", TASK).is_err());
        task["task_id"] = json!(TASK);
        task["files"] = json!([{"url":"https://example.test/image.png"}]);
        assert!(image_result_urls(&task, "http://localhost", TASK).is_err());
        task["status"] = json!("error");
        task["message"] = json!("GPU out of memory");
        assert!(image_result_urls(&task, "http://localhost", TASK)
            .unwrap_err()
            .contains("GPU out of memory"));
    }

    #[test]
    fn qwen_http_orders_uploads_submits_once_polls_and_downloads_only_its_image() {
        let mut input=image_input(json!({"referenceImages":["data:image/png;base64,AQID","data:image/png;base64,BAUG"],"ratio":"16:9","imageSize":"2K","steps":6,"seed":42}));
        let workflows = qwen_workflows();
        let expected_workflow = "qwen_edit2";
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let captured = Arc::clone(&requests);
        let responses=vec![
            ("GET /api/v1/health".to_owned(),serde_json::to_vec(&json!({"protocol":"unified-comfy-v1","workflows":workflows})).unwrap()),
            ("POST /api/v1/uploads".to_owned(),br#"{"path":"ref-one.png"}"#.to_vec()),
            ("POST /api/v1/uploads".to_owned(),br#"{"path":"ref-two.png"}"#.to_vec()),
            ("POST /api/v1/tasks".to_owned(),serde_json::to_vec(&json!({"task_id":TASK,"kind":"image","status":"queued","files":[]})).unwrap()),
            (format!("GET /api/v1/tasks/{TASK}"),serde_json::to_vec(&json!({"task_id":TASK,"kind":"image","status":"running","files":[]})).unwrap()),
            (format!("GET /api/v1/tasks/{TASK}"),serde_json::to_vec(&json!({"task_id":TASK,"kind":"image","status":"complete","files":[{"url":format!("/api/v1/tasks/{TASK}/files/0")}]})).unwrap()),
            (format!("GET /api/v1/tasks/{TASK}/files/0"),super::super::super::decode_base64("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==").unwrap()),
        ];
        let server = std::thread::spawn(move || {
            for (expected, body) in responses {
                let deadline = Instant::now() + Duration::from_secs(15);
                let mut stream = loop {
                    match listener.accept() {
                        Ok((stream, _)) => break stream,
                        Err(error)
                            if error.kind() == std::io::ErrorKind::WouldBlock
                                && Instant::now() < deadline =>
                        {
                            std::thread::sleep(Duration::from_millis(10))
                        }
                        Err(error) => panic!("missing {expected}: {error}"),
                    }
                };
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut bytes = Vec::new();
                let mut buffer = [0; 4096];
                let (offset, length) = loop {
                    let count = stream.read(&mut buffer).unwrap();
                    assert!(count > 0);
                    bytes.extend_from_slice(&buffer[..count]);
                    if let Some(end) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                        let header = String::from_utf8_lossy(&bytes[..end]);
                        let length = header
                            .lines()
                            .find_map(|line| {
                                line.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .map(|value| value.trim().parse::<usize>().unwrap())
                            })
                            .unwrap_or(0);
                        assert!(header.starts_with(&format!("{expected} HTTP/")), "{header}");
                        break (end + 4, length);
                    }
                };
                while bytes.len() < offset + length {
                    let count = stream.read(&mut buffer).unwrap();
                    assert!(count > 0);
                    bytes.extend_from_slice(&buffer[..count]);
                }
                captured
                    .lock()
                    .unwrap()
                    .push((expected, bytes[offset..offset + length].to_vec()));
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).unwrap();
                stream.write_all(&body).unwrap();
            }
        });
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let stages = Mutex::new(Vec::new());
        runtime.block_on(async {
            let service=Service::connect(&base).await.unwrap().unwrap();
            input.config.base_url=base;
            let images=service.generate_image(&input,&|status,_,_|stages.lock().unwrap().push(status.to_owned())).await.unwrap();
            assert!(images[0].starts_with("data:image/png;base64,iVBOR"));
        });
        server.join().unwrap();
        assert_eq!(
            *stages.lock().unwrap(),
            vec!["queued", "running", "complete"]
        );
        let requests = requests.lock().unwrap();
        assert!(String::from_utf8_lossy(&requests[1].1).contains("reference-0.png"));
        assert!(String::from_utf8_lossy(&requests[2].1).contains("reference-1.png"));
        let submitted: Value = serde_json::from_slice(&requests.iter().find(|(route,_)|route=="POST /api/v1/tasks").unwrap().1).unwrap();
        assert_eq!(submitted["workflow"], expected_workflow);
        assert_eq!(submitted["images"], json!(["ref-one.png", "ref-two.png"]));
        assert!(submitted.get("mask").is_none());
        assert_eq!(submitted["params"]["width"], 2048);
        assert_eq!(submitted["params"]["height"], 1152);
        assert_eq!(submitted["params"]["steps"], 6);
        assert_eq!(submitted["params"]["seed"], 42);
        assert_eq!(
            requests
                .iter()
                .filter(|(route, _)| route == "POST /api/v1/tasks")
                .count(),
            1
        );
    }

    #[test]
    #[ignore = "generates small images on the user's local Qwen service"]
    fn live_qwen_image_roundtrip() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let base=std::env::var("AIDY_TEST_GRADIO_BASE_URL").unwrap_or_else(|_|"http://127.0.0.1:7861".into());
            super::super::test_qwen_image_connection(base.clone()).await.unwrap();
            let mut input=image_input(json!({"width":256,"height":256,"steps":2,"seed":42}));input.config.base_url=base;
            input.prompt="A red ceramic teapot on a wooden table, simple studio photograph".into();
            let notify=|status:&str,id:&str,message:&str|println!("{status} {id}: {message}");
            let generated=super::super::generate_qwen_image(&input,&notify).await.unwrap();
            let (_,bytes)=decode_image_data_url(&generated[0]).unwrap();
            assert_eq!((image::load_from_memory(&bytes).unwrap().width(),image::load_from_memory(&bytes).unwrap().height()),(256,256));
            input.reference_images=vec![generated[0].clone()];input.prompt="Change the teapot color to blue, keep the scene composition".into();
            let edited=super::super::generate_qwen_image(&input,&notify).await.unwrap();
            let (_,bytes)=decode_image_data_url(&edited[0]).unwrap();assert!(image::load_from_memory(&bytes).is_ok());
            input.reference_images=vec![generated[0].clone(),edited[0].clone()];input.prompt="Place the teapot from image 1 and the teapot from image 2 side by side on a wooden table".into();
            let combined=super::super::generate_qwen_image(&input,&notify).await.unwrap();
            let (_,bytes)=decode_image_data_url(&combined[0]).unwrap();assert!(image::load_from_memory(&bytes).is_ok());
            println!("Qwen text-to-image, single-image edit and two-image edit returned valid images.");
        });
    }

    #[test]
    fn reference_count_selects_the_intended_workflow_without_treating_two_characters_as_end_frames()
    {
        assert_eq!(workflow_name(0, "continuum").unwrap(), "continuum_t2v");
        for count in [1, 2, 5, 9] {
            assert_eq!(
                workflow_name(count, "continuum").unwrap(),
                "continuum_r2v-1"
            );
        }
        assert!(workflow_name(10, "continuum").is_err());
        assert_eq!(workflow_name(0, "selflift").unwrap(), "selflift_t2v");
        for count in [1, 2, 5, 9] {
            assert_eq!(workflow_name(count, "selflift").unwrap(), "selflift_r2v-1");
        }
        assert!(workflow_name(10, "selflift").is_err());
        let mut service = Service {
            base: "http://localhost".into(),
            client: reqwest::Client::new(),
            workflows: workflows(),
        };
        assert_eq!(service.connection().unwrap().reference_limit, 9);
        service
            .workflows
            .as_object_mut()
            .unwrap()
            .remove("continuum_i2v-1");
        assert_eq!(service.connection().unwrap().reference_limit, 9);
        service.workflows["continuum_r2v-1"]["available"] = json!(false);
        service.workflows["continuum_r2v-1"]["missing_nodes"] = json!(["MiniMaxNode"]);
        assert!(service
            .workflow(2, "continuum")
            .unwrap_err()
            .contains("MiniMaxNode"));
        assert!(service
            .workflow(1, "continuum")
            .unwrap_err()
            .contains("MiniMaxNode"));
    }

    #[test]
    fn results_require_the_exact_video_task_and_its_download_paths() {
        let mut task = json!({"task_id":TASK,"kind":"video","status":"running"});
        assert!(result_urls(&task, "http://localhost:7861", TASK)
            .unwrap()
            .is_none());
        task["status"] = json!("cancelling");
        assert!(result_urls(&task, "http://localhost:7861", TASK)
            .unwrap()
            .is_none());
        task["status"] = json!("complete");
        assert!(result_urls(&task, "http://localhost:7861", TASK).is_err());
        task["files"] = json!([{"url":format!("/api/v1/tasks/{TASK}/files/0")}]);
        assert_eq!(
            result_urls(&task, "http://localhost:7861", TASK)
                .unwrap()
                .unwrap(),
            vec![format!("http://localhost:7861/api/v1/tasks/{TASK}/files/0")]
        );
        for url in [
            "https://elsewhere.test/video.mp4",
            "/api/v1/tasks/another-task/files/0",
            "/api/v1/tasks/../files/0",
        ] {
            task["files"] = json!([{"url":url}]);
            assert!(result_urls(&task, "http://localhost:7861", TASK).is_err());
        }
        task["kind"] = json!("image");
        assert!(result_urls(&task, "http://localhost:7861", TASK).is_err());
        task["kind"] = json!("video");
        task["status"] = json!("error");
        task["message"] = json!("GPU memory exhausted");
        assert!(result_urls(&task, "http://localhost:7861", TASK)
            .unwrap_err()
            .contains("GPU memory exhausted"));
        task["status"] = json!("cancelled");
        assert!(result_urls(&task, "http://localhost:7861", TASK)
            .unwrap_err()
            .contains("已取消"));
        assert!(valid_task_id(TASK));
        assert!(!valid_task_id("../../another"));
    }

    #[test]
    fn unified_http_upload_submission_polling_and_results_stay_with_one_task() {
        for reference_count in [1, 2] {
            for engine in [None, Some("selflift"), Some("continuum")] {
                verify_video_roundtrip(reference_count, engine);
            }
        }
    }

    fn verify_video_roundtrip(reference_count: usize, engine: Option<&str>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let captured = Arc::clone(&requests);
        let mut responses = vec![
            (
                "GET /api/v1/health".to_owned(),
                json!({"protocol":"unified-comfy-v1","workflows":workflows()}),
            ),
            (
                "POST /api/v1/uploads".to_owned(),
                json!({"path":"first-reference.png"}),
            ),
        ];
        if reference_count == 2 {
            responses.push((
                "POST /api/v1/uploads".to_owned(),
                json!({"path":"second-reference.png"}),
            ));
        }
        responses.extend([
            ("POST /api/v1/tasks".to_owned(),json!({"task_id":TASK,"kind":"video","status":"queued","files":[]})),
            (format!("GET /api/v1/tasks/{TASK}"),json!({"task_id":TASK,"kind":"video","status":"running","files":[]})),
            (format!("GET /api/v1/tasks/{TASK}"),json!({"task_id":TASK,"kind":"video","status":"complete","files":[{"url":format!("/api/v1/tasks/{TASK}/files/0")}]})),
        ]);
        let server = std::thread::spawn(move || {
            for (expected, response) in responses {
                let deadline = Instant::now() + Duration::from_secs(15);
                let mut stream = loop {
                    match listener.accept() {
                        Ok((stream, _)) => break stream,
                        Err(error)
                            if error.kind() == std::io::ErrorKind::WouldBlock
                                && Instant::now() < deadline =>
                        {
                            std::thread::sleep(Duration::from_millis(10))
                        }
                        Err(error) => panic!("Mock connection missing: {expected}: {error}"),
                    }
                };
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut bytes = Vec::new();
                let mut buffer = [0; 4096];
                let (header_end, length) = loop {
                    let count = stream.read(&mut buffer).unwrap();
                    assert!(count > 0);
                    bytes.extend_from_slice(&buffer[..count]);
                    if let Some(end) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                        let header = String::from_utf8_lossy(&bytes[..end]);
                        let length = header
                            .lines()
                            .find_map(|line| {
                                line.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .map(|value| value.trim().parse::<usize>().unwrap())
                            })
                            .unwrap_or(0);
                        break (end + 4, length);
                    }
                };
                while bytes.len() < header_end + length {
                    let count = stream.read(&mut buffer).unwrap();
                    assert!(count > 0);
                    bytes.extend_from_slice(&buffer[..count]);
                }
                let header = String::from_utf8_lossy(&bytes[..header_end]).to_string();
                assert!(
                    header.starts_with(&format!("{expected} HTTP/")),
                    "unexpected request: {header}"
                );
                captured
                    .lock()
                    .unwrap()
                    .push((expected, bytes[header_end..header_end + length].to_vec()));
                let body = serde_json::to_vec(&response).unwrap();
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).unwrap();
                stream.write_all(&body).unwrap();
            }
        });
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let service=Service::connect(&base).await.unwrap().unwrap();
            let mut input:VideoGenerationInput=serde_json::from_value(json!({"config":{"baseUrl":base,"apiKey":"","model":""},"prompt":"Characters in a forest","referenceImages":["data:image/png;base64,AQID","data:image/png;base64,BAUG"],"seconds":"14","width":768,"height":1344,"steps":8})).unwrap();
            input.reference_images.truncate(reference_count);
            input.engine = engine.map(str::to_owned);
            input.lowres_scale = Some(0.65);
            input.transition_step = Some(3);
            let result=service.generate(&input).await.unwrap();
            assert_eq!(result,vec![format!("{base}/api/v1/tasks/{TASK}/files/0")]);
        });
        server.join().unwrap();
        let requests = requests.lock().unwrap();
        assert!(String::from_utf8_lossy(&requests[1].1)
            .contains("name=\"file\"; filename=\"reference-0.png\""));
        if reference_count == 2 {
            assert!(String::from_utf8_lossy(&requests[2].1).contains("reference-1.png"));
        }
        let submission: Value = serde_json::from_slice(&requests[reference_count + 1].1).unwrap();
        assert_eq!(
            submission["workflow"],
            if engine == Some("continuum") {
                "continuum_r2v-1"
            } else {
                "selflift_r2v-1"
            }
        );
        if engine == Some("continuum") {
            for key in ["lowres_scale", "transition_step", "detail_refine"] {
                assert!(submission["params"].get(key).is_none());
            }
        } else {
            assert_eq!(submission["params"]["lowres_scale"], 0.65);
            assert_eq!(submission["params"]["transition_step"], 3);
            assert_eq!(submission["params"]["detail_refine"], false);
        }
        let references = ["first-reference.png", "second-reference.png"];
        assert_eq!(submission["images"], json!(&references[..reference_count]));
        assert_eq!(submission["params"]["width"], 768);
        assert_eq!(submission["params"]["height"], 1344);
        assert_eq!(submission["params"]["chunk_seconds"], 14);
        assert_eq!(submission["params"]["chunks"], 1);
        assert_eq!(submission["params"]["steps"], 8);
        assert_eq!(
            requests
                .iter()
                .filter(|(path, _)| path == "POST /api/v1/tasks")
                .count(),
            1
        );
    }

    #[test]
    #[ignore = "read-only check against the user's running unified service"]
    fn live_unified_connection_and_completed_download() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let base = std::env::var("AIDY_TEST_GRADIO_BASE_URL")
                .unwrap_or_else(|_| "http://127.0.0.1:7861".into());
            let service = Service::connect(&base).await.unwrap().unwrap();
            let connection = service.connection().unwrap();
            assert_eq!(connection.service_kind, "unified");
            assert_eq!(connection.reference_limit, 9);
            let tasks = read_json(
                service
                    .client
                    .get(format!("{base}/api/v1/tasks"))
                    .send()
                    .await
                    .unwrap(),
            )
            .await
            .unwrap();
            let task = tasks
                .as_array()
                .unwrap()
                .iter()
                .find(|task| task["kind"] == "video" && task["status"] == "complete")
                .expect("a completed video for read-only download verification");
            let task_id = task["task_id"].as_str().unwrap();
            let urls = result_urls(task, &base, task_id).unwrap().unwrap();
            let mut response = service.client.get(&urls[0]).send().await.unwrap();
            assert!(response.status().is_success());
            assert!(response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("video/"));
            assert!(!response.chunk().await.unwrap().unwrap().is_empty());
        });
    }
}
