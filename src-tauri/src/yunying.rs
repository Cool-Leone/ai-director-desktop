use super::{AiConfig, VideoGenerationInput};
use reqwest::{multipart, Client, StatusCode};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

fn base_url(value: &str) -> String {
    let base = value.trim().trim_end_matches('/');
    if base.ends_with("/v1") {
        base.to_owned()
    } else {
        format!("{base}/v1")
    }
}

fn error(status: StatusCode, body: &str, key: &str) -> String {
    let payload = serde_json::from_str::<Value>(body).unwrap_or(Value::Null);
    let detail = payload
        .pointer("/error/message")
        .or_else(|| payload.get("message"))
        .and_then(Value::as_str)
        .unwrap_or_else(|| body.trim());
    crate::response_error(status, detail.to_owned(), key).replace("图片服务", "云映视频服务")
}

fn data_uri(value: &str) -> Result<(String, Vec<u8>), String> {
    let (header, encoded) = value.trim().split_once(',').ok_or("参考图格式无效。")?;
    if !header.starts_with("data:image/") || !header.contains(";base64") {
        return Err("云映参考图必须是图片 data URI。".into());
    }
    let mime = header
        .trim_start_matches("data:")
        .split(';')
        .next()
        .unwrap_or("image/png");
    use base64::Engine;
    let out = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| "云映参考图的 Base64 数据无效。")?;
    if out.len() > 50 * 1024 * 1024 {
        return Err("单张参考图不能超过 50MB。".into());
    }
    if out.is_empty() {
        return Err("参考图片不能为空。".into());
    }
    Ok((mime.to_owned(), out))
}

async fn upload_reference(
    client: &Client,
    config: &AiConfig,
    value: &str,
    index: usize,
) -> Result<String, String> {
    let value = value.trim();
    if crate::public_image_url(value) {
        return Ok(value.to_owned());
    }
    let (mime, bytes) = data_uri(value)?;
    let extension = match mime.as_str() {
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/png" => "png",
        _ => return Err("云映参考图请使用 PNG、JPEG 或 WebP。".into()),
    };
    let part = multipart::Part::bytes(bytes)
        .file_name(format!("reference-{}.{}", index + 1, extension))
        .mime_str(&mime)
        .map_err(|e| e.to_string())?;
    let form = multipart::Form::new()
        .text("purpose", "user_data")
        .part("file", part);
    let response = client
        .post(format!("{}/files", base_url(&config.base_url)))
        .bearer_auth(config.api_key.trim())
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("云映第{}张参考图上传失败：{}", index + 1, e))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|_| "无法读取云映参考图上传结果。".to_owned())?;
    if !status.is_success() {
        return Err(error(status, &text, config.api_key.trim()));
    }
    let payload: Value =
        serde_json::from_str(&text).map_err(|_| "云映参考图上传返回格式无效。".to_owned())?;
    if payload.get("error").is_some_and(|v| !v.is_null()) {
        return Err(error(status, &text, config.api_key.trim()));
    }
    payload
        .get("url")
        .or_else(|| payload.pointer("/data/url"))
        .and_then(Value::as_str)
        .map(str::to_owned)
        .filter(|url| crate::public_image_url(url))
        .ok_or("云映参考图上传成功，但未返回公网图片 URL。".into())
}

pub async fn submit(client: &Client, input: &VideoGenerationInput) -> Result<String, String> {
    let mut body = request_body(input)?;
    let refs = prepare_references(client, input).await?;
    if !refs.is_empty() {
        body["images"] = json!(refs);
    }
    let response = client
        .post(format!(
            "{}/videos/generations",
            base_url(&input.config.base_url)
        ))
        .bearer_auth(input.config.api_key.trim())
        .json(&body)
        .send()
        .await
        .map_err(|e| {
            format!(
                "云映创建任务连接中断：{}。请先检查服务商任务记录，避免重复创建。",
                crate::describe_ai_transport_error(&e)
            )
        })?;
    let status = response.status();
    let text = response.text().await.map_err(|_| {
        "无法读取云映创建任务结果；请先检查服务商任务记录，避免重复创建。".to_owned()
    })?;
    if !status.is_success() {
        return Err(error(status, &text, input.config.api_key.trim()));
    }
    let payload: Value =
        serde_json::from_str(&text).map_err(|_| "云映创建任务返回格式无效。".to_owned())?;
    if payload.get("error").is_some_and(|v| !v.is_null()) {
        return Err(error(status, &text, input.config.api_key.trim()));
    }
    payload
        .get("task_id")
        .or_else(|| payload.get("id"))
        .or_else(|| payload.pointer("/data/task_id"))
        .or_else(|| payload.pointer("/data/id"))
        .and_then(|v| {
            v.as_str()
                .map(str::to_owned)
                .or_else(|| v.as_u64().map(|n| n.to_string()))
        })
        .ok_or("云映未返回视频任务号。".into())
}

fn request_body(input: &VideoGenerationInput) -> Result<Value, String> {
    if input
        .resolution
        .as_deref()
        .is_some_and(|value| !["480p", "720p", "1080p", "auto"].contains(&value))
    {
        return Err("云映视频分辨率仅支持自动、480p、720p 或 1080p。".into());
    }
    if input.prompt.trim().is_empty() || input.prompt.chars().count() > 5000 {
        return Err("云映提示词需为 1–5000 个字符。".into());
    }
    if input.reference_images.len() > 9 {
        return Err("云映最多可使用 9 张参考图。".into());
    }
    let duration = input
        .seconds
        .as_deref()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or("8")
        .trim()
        .parse::<u8>()
        .map_err(|_| "云映视频时长必须是 4–30 秒的整数。")?;
    if !(4..=30).contains(&duration) {
        return Err("云映视频时长必须是 4–30 秒的整数。".into());
    }
    let ratio = input
        .aspect_ratio
        .as_deref()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or("16:9")
        .trim();
    if !["16:9", "9:16", "21:9", "1:1", "4:3", "3:4", "auto"].contains(&ratio) {
        return Err("云映视频比例仅支持自动、16:9、9:16、21:9。".into());
    }
    // 分镜和助手传入的是角色、场景参考图，不能擅自按数量改为首尾帧。
    let mode = if input.reference_images.iter().any(|v| !v.trim().is_empty()) {
        "reference"
    } else {
        "text-to-video"
    };
    Ok(
        json!({"model": input.config.model.trim(), "prompt": input.prompt.trim(), "mode": mode, "aspect_ratio": ratio, "duration": duration, "resolution": input.resolution.as_deref().unwrap_or("720p"), "count": 1}),
    )
}

async fn prepare_references(
    client: &Client,
    input: &VideoGenerationInput,
) -> Result<Vec<String>, String> {
    let mut output = Vec::with_capacity(input.reference_images.len());
    for (index, value) in input
        .reference_images
        .iter()
        .filter(|v| !v.trim().is_empty())
        .enumerate()
    {
        output.push(upload_reference(client, &input.config, value, index).await?);
    }
    Ok(output)
}

pub async fn poll(
    client: &Client,
    config: &AiConfig,
    task_id: &str,
    interval: Duration,
    limit: Duration,
) -> Result<String, String> {
    if task_id.is_empty()
        || !task_id
            .bytes()
            .all(|v| v.is_ascii_alphanumeric() || v == b'-' || v == b'_')
    {
        return Err("云映任务号格式无效。".into());
    }
    let deadline = Instant::now() + limit;
    while Instant::now() < deadline {
        tokio::time::sleep(interval).await;
        let response = match client
            .get(format!("{}/tasks/{}", base_url(&config.base_url), task_id))
            .bearer_auth(config.api_key.trim())
            .timeout(Duration::from_secs(60))
            .send()
            .await
        {
            Ok(value) => value,
            Err(_) => continue,
        };
        let status = response.status();
        let text = match response.text().await {
            Ok(value) => value,
            Err(_) => continue,
        };
        if status == StatusCode::TOO_MANY_REQUESTS
            || status == StatusCode::REQUEST_TIMEOUT
            || status.is_server_error()
        {
            tokio::time::sleep(interval).await;
            continue;
        }
        if !status.is_success() {
            return Err(error(status, &text, config.api_key.trim()));
        }
        let payload: Value =
            serde_json::from_str(&text).map_err(|_| "云映任务状态返回格式无效。".to_owned())?;
        if payload.get("error").is_some_and(|v| !v.is_null()) {
            return Err(error(status, &text, config.api_key.trim()));
        }
        let state = payload
            .get("status")
            .or_else(|| payload.pointer("/data/status"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        if ["failed", "error", "cancelled", "canceled"].contains(&state.as_str()) {
            return Err(format!(
                "云映视频任务 {} 失败：{}",
                task_id,
                payload
                    .pointer("/error/message")
                    .or_else(|| payload.get("message"))
                    .and_then(Value::as_str)
                    .unwrap_or("服务商未提供失败原因")
            ));
        }
        if ["completed", "succeeded", "success", "done"].contains(&state.as_str()) {
            let url = [
                "/output_url",
                "/result_url",
                "/data/output_url",
                "/data/result_url",
                "/result/videos/0/url",
                "/data/result/videos/0/url",
            ]
            .iter()
            .find_map(|path| {
                payload
                    .pointer(path)
                    .and_then(Value::as_str)
                    .filter(|value| value.starts_with("https://") || value.starts_with("http://"))
            });
            if let Some(url) = url {
                return Ok(url.to_owned());
            }
            return Err("云映任务已完成，但未返回视频下载地址。".into());
        }
        if !["pending", "processing", "queued", "running"].contains(&state.as_str()) {
            return Err(format!("云映返回了无法识别的任务状态：{state}"));
        }
    }
    Err("云映任务在等待时间内尚未完成；请使用同一任务号继续查询，应用未重复创建任务。".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn input() -> VideoGenerationInput {
        serde_json::from_value(json!({"config": {"baseUrl":"https://wy6688.token6688.com/v1", "apiKey":"fixture-secret", "model":"seedance-2-0-manju-special"}, "projectName":"测试项目", "apiFormat":"yunying-seedance", "prompt":"雨中的街道", "seconds":"10"})).unwrap()
    }

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
    }

    fn server(
        responses: Vec<(u16, &'static str)>,
    ) -> (String, std::thread::JoinHandle<Vec<(String, Vec<u8>)>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let mut requests = Vec::new();
            for (status, body) in responses {
                let (mut stream, _) = listener
                    .accept()
                    .expect("fixture did not receive expected request");
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut bytes = Vec::new();
                let mut buffer = [0u8; 4096];
                let (end, length) = loop {
                    let count = stream.read(&mut buffer).unwrap();
                    assert!(count > 0);
                    bytes.extend_from_slice(&buffer[..count]);
                    if let Some(end) = bytes.windows(4).position(|v| v == b"\r\n\r\n") {
                        let header = String::from_utf8_lossy(&bytes[..end]);
                        let length = header
                            .lines()
                            .find_map(|line| {
                                line.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .map(|v| v.trim().parse::<usize>().unwrap())
                            })
                            .unwrap_or(0);
                        break (end + 4, length);
                    }
                };
                while bytes.len() < end + length {
                    let count = stream.read(&mut buffer).unwrap();
                    assert!(count > 0);
                    bytes.extend_from_slice(&buffer[..count]);
                }
                requests.push((
                    String::from_utf8_lossy(&bytes[..end]).to_string(),
                    bytes[end..end + length].to_vec(),
                ));
                write!(stream, "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            }
            requests
        });
        (base, handle)
    }

    #[test]
    fn decodes_data_uri_and_rejects_non_images() {
        assert_eq!(data_uri("data:image/png;base64,SGk=").unwrap().1, b"Hi");
        assert!(data_uri("data:text/plain;base64,SGk=").is_err());
    }

    #[test]
    fn validates_model_options_before_upload_and_keeps_image_roles_as_references() {
        let mut request = input();
        request.seconds = None;
        let body = request_body(&request).unwrap();
        assert_eq!(body["duration"], 8);
        assert_eq!(body["mode"], "text-to-video");
        assert_eq!(body["resolution"], "720p");
        for count in [1, 2, 9] {
            request.reference_images = vec!["https://cdn.example.test/role.png".into(); count];
            assert_eq!(request_body(&request).unwrap()["mode"], "reference");
        }
        request
            .reference_images
            .push("https://cdn.example.test/role.png".into());
        assert!(request_body(&request).is_err());
        request.reference_images.clear();
        request.seconds = Some("8".into());
        assert_eq!(request_body(&request).unwrap()["duration"], 8);
        request.seconds = Some("30".into());
        assert_eq!(request_body(&request).unwrap()["duration"], 30);
        for invalid in ["3", "31", "abc"] {
            request.seconds = Some(invalid.into());
            assert!(request_body(&request).unwrap_err().contains("4–30"));
        }
        request.seconds = Some("5".into());
        request.aspect_ratio = Some("21:9".into());
        assert!(request_body(&request).is_ok());
        request.resolution = Some("1080p".into());
        assert_eq!(request_body(&request).unwrap()["resolution"], "1080p");
        request.aspect_ratio = Some("3:4".into());
        assert!(request_body(&request).is_ok());
    }

    #[test]
    fn uploads_local_images_then_submits_flat_body_and_waits_for_completed() {
        let (base, handle) = server(vec![
            (200, r#"{"url":"https://cdn.example.test/role.png"}"#),
            (200, r#"{"url":"https://cdn.example.test/scene.jpg"}"#),
            (200, r#"{"task_id":"yun-task-1","status":"pending"}"#),
            (429, r#"{"error":{"message":"rate limit"}}"#),
            (
                200,
                r#"{"status":"pending","output_url":"https://cdn.example.test/not-ready.mp4"}"#,
            ),
            (
                200,
                r#"{"status":"processing","progress":null,"progress_available":false}"#,
            ),
            (
                200,
                r#"{"status":"completed","is_final":true,"output_url":"https://cdn.example.test/final.mp4"}"#,
            ),
        ]);
        let mut request = input();
        request.config.base_url = base;
        request.reference_images = vec![
            "https://cdn.example.test/existing.png".into(),
            "data:image/png;base64,SGk=".into(),
            "data:image/jpeg;base64,SGk=".into(),
        ];
        let result = runtime().block_on(async {
            let client = Client::builder().no_proxy().build().unwrap();
            let id = submit(&client, &request).await.unwrap();
            assert_eq!(id, "yun-task-1");
            poll(
                &client,
                &request.config,
                &id,
                Duration::from_millis(1),
                Duration::from_secs(3),
            )
            .await
            .unwrap()
        });
        assert_eq!(result, "https://cdn.example.test/final.mp4");
        let captured = handle.join().unwrap();
        assert!(captured[0].0.starts_with("POST /v1/files "));
        assert!(String::from_utf8_lossy(&captured[0].1).contains("name=\"file\""));
        assert!(String::from_utf8_lossy(&captured[1].1).contains("image/jpeg"));
        assert!(captured[2].0.starts_with("POST /v1/videos/generations "));
        let body: Value = serde_json::from_slice(&captured[2].1).unwrap();
        assert_eq!(body["model"], "seedance-2-0-manju-special");
        assert_eq!(body["mode"], "reference");
        assert_eq!(body["duration"], 10);
        assert!(body.get("params").is_none());
        assert_eq!(
            body["images"],
            json!([
                "https://cdn.example.test/existing.png",
                "https://cdn.example.test/role.png",
                "https://cdn.example.test/scene.jpg"
            ])
        );
        for (headers, _) in &captured {
            assert!(headers
                .to_ascii_lowercase()
                .contains("authorization: bearer fixture-secret"));
        }
        for (headers, _) in &captured[3..] {
            assert!(headers.starts_with("GET /v1/tasks/yun-task-1 "));
        }
    }

    #[test]
    fn failed_or_pending_tasks_never_return_a_download_url() {
        for response in [
            r#"{"status":"failed","is_final":true,"output_url":"https://cdn.example.test/invalid.mp4","error":{"message":"upstream busy fixture-secret"}}"#,
            r#"{"status":"pending","is_final":true,"output_url":"https://cdn.example.test/invalid.mp4"}"#,
        ] {
            let (base, handle) = server(vec![(200, response)]);
            let mut config = input().config;
            config.base_url = format!("{base}/v1");
            let result = runtime().block_on(async {
                let client = Client::builder().no_proxy().build().unwrap();
                poll(
                    &client,
                    &config,
                    "old-task",
                    Duration::from_millis(1),
                    Duration::from_millis(10),
                )
                .await
            });
            assert!(result.is_err());
            assert!(!result.unwrap_err().contains("fixture-secret"));
            assert!(handle.join().unwrap()[0]
                .0
                .starts_with("GET /v1/tasks/old-task "));
        }
    }

    #[test]
    fn recovery_only_queries_existing_task_and_accepts_nested_result_url() {
        let (base, handle) = server(vec![(
            200,
            r#"{"status":"completed","result":{"videos":[{"url":"https://cdn.example.test/recovered.mp4"}]}}"#,
        )]);
        let mut config = input().config;
        config.base_url = base;
        let result = runtime().block_on(async {
            poll(
                &Client::builder().no_proxy().build().unwrap(),
                &config,
                "old-task",
                Duration::from_millis(1),
                Duration::from_secs(2),
            )
            .await
            .unwrap()
        });
        assert_eq!(result, "https://cdn.example.test/recovered.mp4");
        assert_eq!(handle.join().unwrap().len(), 1);
    }

    #[test]
    fn body_errors_stop_creation_even_with_http_200_and_hide_credentials() {
        let (base, handle) = server(vec![(
            200,
            r#"{"error":{"code":"insufficient_balance","message":"balance for fixture-secret is low"}}"#,
        )]);
        let mut request = input();
        request.config.base_url = base;
        let result = runtime().block_on(async {
            submit(&Client::builder().no_proxy().build().unwrap(), &request).await
        });
        let message = result.unwrap_err();
        assert!(message.contains("balance"));
        assert!(!message.contains("fixture-secret"));
        assert_eq!(handle.join().unwrap().len(), 1);
    }

    #[test]
    fn upload_errors_prevent_video_creation() {
        let (base, handle) = server(vec![(
            200,
            r#"{"error":{"message":"upload failed fixture-secret"}}"#,
        )]);
        let mut request = input();
        request.config.base_url = base;
        request.reference_images = vec!["data:image/png;base64,SGk=".into()];
        let result = runtime().block_on(async {
            submit(&Client::builder().no_proxy().build().unwrap(), &request).await
        });
        assert!(!result.unwrap_err().contains("fixture-secret"));
        let captured = handle.join().unwrap();
        assert_eq!(captured.len(), 1);
        assert!(captured[0].0.starts_with("POST /v1/files "));
    }
}
