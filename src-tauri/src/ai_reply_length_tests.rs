use super::*;
use serde_json::{json, Value};
use std::net::TcpListener;

#[test]
fn reply_length_only_limits_local_completion_requests() {
    // Exercise the HTTP requests, including legacy settings without maxTokens.
    for (local, stream, max_tokens) in [
        (true, true, None),
        (true, true, Some(8192)),
        (true, false, Some(2048)),
        (false, true, None),
        (false, false, None),
        (false, true, Some(16384)),
        (false, false, Some(2048)),
        (false, false, Some(0)),
        (false, true, Some(16385)),
    ] {
        // Local completions use streaming transport even for non-stream callers.
        let stream = local || stream;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut bytes = Vec::new();
            let mut buffer = [0; 4096];
            let header_end = loop {
                let count = socket.read(&mut buffer).unwrap();
                assert!(count > 0);
                bytes.extend_from_slice(&buffer[..count]);
                if let Some(index) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                    break index + 4;
                }
            };
            let headers = String::from_utf8_lossy(&bytes[..header_end]).to_string();
            let length = headers.lines().find_map(|line| {
                line.to_ascii_lowercase().strip_prefix("content-length:")
                    .map(|length| length.trim().parse::<usize>().unwrap())
            }).unwrap();
            while bytes.len() < header_end + length {
                let count = socket.read(&mut buffer).unwrap();
                assert!(count > 0);
                bytes.extend_from_slice(&buffer[..count]);
            }
            let body: Value = serde_json::from_slice(&bytes[header_end..header_end + length]).unwrap();
            let (content_type, response) = if stream {
                ("text/event-stream", "data: {\"choices\":[{\"delta\":{\"content\":\"reply\"}}]}\n\ndata: [DONE]\n\n")
            } else {
                ("application/json", "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"reply\"}}]}")
            };
            write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}", response.len()).unwrap();
            (headers, body)
        });
        let mut config = json!({"baseUrl":base,"apiKey":if local { "" } else { "fixture-key" },"model":"fixture-model","localUnified":local});
        if let Some(max_tokens) = max_tokens { config["maxTokens"] = json!(max_tokens); }
        let input = AiChatInput {
            config: serde_json::from_value(config).unwrap(),
            messages: vec![AiMessage { role: "user".into(), content: json!("hello") }],
            stream,
        };
        let reply = tauri::async_runtime::block_on(chat_with_model(input)).unwrap();
        let (headers, body) = server.join().unwrap();
        assert_eq!(reply, "reply");
        assert!(headers.starts_with("POST /v1/chat/completions "));
        if local {
            assert_eq!(body["max_tokens"], max_tokens.unwrap_or(4096));
        } else {
            assert!(body.get("max_tokens").is_none());
            assert!(body.get("max_completion_tokens").is_none());
        }
        assert_eq!(body["stream"], json!(stream));
        assert_eq!(body["messages"][0]["content"], json!("hello"));
        if local {
            assert_eq!(body["reasoning_effort"], "none");
            assert!(!headers.to_ascii_lowercase().contains("authorization:"));
        } else {
            assert!(body.get("reasoning_effort").is_none());
        }
    }
}

#[test]
fn rejects_invalid_reply_lengths_before_sending() {
    for (tokens, valid) in [(0, false), (63, false), (64, true), (4096, true), (16384, true), (16385, false)] {
        let config: AiConfig = serde_json::from_value(json!({
            "baseUrl":"http://127.0.0.1:7861/v1", "apiKey":"", "model":"local",
            "localUnified":true, "maxTokens":tokens
        })).unwrap();
        assert_eq!(validate_ai_config(&config).is_ok(), valid, "tokens={tokens}");
    }
}
