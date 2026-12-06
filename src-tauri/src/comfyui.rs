use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

#[derive(Debug, Serialize)]
pub(crate) struct ComfyUiConnection {
    version: String,
    devices: Vec<String>,
}

fn system_stats_url(base_url: &str) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse(base_url.trim())
        .map_err(|_| "请填写有效的 ComfyUI 地址，例如 http://127.0.0.1:8188。".to_owned())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("ComfyUI 地址必须以 http:// 或 https:// 开头。".to_owned());
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("请填写服务地址，不要包含用户名、密码、查询参数或锚点。".to_owned());
    }
    let path = format!("{}/system_stats", url.path().trim_end_matches('/'));
    url.set_path(&path);
    Ok(url)
}

fn parse_system_stats(payload: Value) -> Result<ComfyUiConnection, String> {
    let system = payload.get("system").filter(|value| value.is_object());
    let devices = payload.get("devices").and_then(Value::as_array);
    let (Some(system), Some(devices)) = (system, devices) else {
        return Err("服务响应不是有效的 ComfyUI 系统信息，请检查地址和端口。".to_owned());
    };
    Ok(ComfyUiConnection {
        version: system
            .get("comfyui_version")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        devices: devices
            .iter()
            .filter_map(|device| {
                device
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            })
            .collect(),
    })
}

#[tauri::command]
pub(crate) async fn test_comfyui_connection(base_url: String) -> Result<ComfyUiConnection, String> {
    let endpoint = system_stats_url(&base_url)?;
    // Local and LAN services should not be routed through the system's internet proxy.
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|error| format!("无法初始化 ComfyUI 连接：{error}"))?;
    let response = client.get(endpoint).send().await.map_err(|error| {
        if error.is_timeout() {
            "连接 ComfyUI 超时，请确认服务已启动，地址和端口正确。".to_owned()
        } else {
            format!("无法连接 ComfyUI，请确认服务已启动；局域网连接还需确认监听地址和防火墙设置：{error}")
        }
    })?;
    if !response.status().is_success() {
        return Err(format!(
            "ComfyUI 返回 HTTP {}，请检查服务地址和端口。",
            response.status().as_u16()
        ));
    }
    let payload = response
        .json::<Value>()
        .await
        .map_err(|_| "服务未返回有效 JSON，请确认地址对应的是 ComfyUI 服务。".to_owned())?;
    parse_system_stats(payload)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
    };

    #[test]
    fn accepts_local_and_lan_urls_with_a_path_prefix() {
        assert_eq!(
            system_stats_url(" http://127.0.0.1:8188/ ")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:8188/system_stats"
        );
        assert_eq!(
            system_stats_url("https://192.168.1.2/comfy/")
                .unwrap()
                .as_str(),
            "https://192.168.1.2/comfy/system_stats"
        );
        for invalid in [
            "",
            "localhost:8188",
            "file:///tmp/comfy",
            "http://user:pass@localhost:8188",
            "http://localhost:8188/?token=secret",
        ] {
            assert!(system_stats_url(invalid).is_err(), "accepted {invalid}");
        }
    }

    #[test]
    fn rejects_unrelated_services_and_supports_older_comfyui_versions() {
        assert!(parse_system_stats(serde_json::json!({"status": "ok"})).is_err());
        let result =
            parse_system_stats(serde_json::json!({"system": {}, "devices": [{"name": "cpu"}]}))
                .unwrap();
        assert_eq!(result.version, "");
        assert_eq!(result.devices, vec!["cpu"]);
    }

    #[test]
    fn connection_reads_comfyui_system_stats_over_http() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut buffer = [0; 4096];
            let count = stream.read(&mut buffer).unwrap();
            assert!(
                String::from_utf8_lossy(&buffer[..count]).starts_with("GET /system_stats HTTP/1.1")
            );
            let body =
                r#"{"system":{"comfyui_version":"0.3.60"},"devices":[{"name":"NVIDIA RTX"}]}"#;
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
        });
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let result = runtime
            .block_on(test_comfyui_connection(format!("http://{address}")))
            .unwrap();
        server.join().unwrap();
        assert_eq!(result.version, "0.3.60");
        assert_eq!(result.devices, vec!["NVIDIA RTX"]);
    }
}
