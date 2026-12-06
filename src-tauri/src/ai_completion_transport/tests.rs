use super::*;
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    },
    thread,
    time::Instant,
};

const SUCCESS: &str = r#"{"choices":[{"message":{"role":"assistant","content":"reply"}}]}"#;

#[derive(Clone)]
struct Reply {
    status: u16,
    body: &'static str,
    header_delay: Duration,
    body_delay: Duration,
    truncated: bool,
    disconnect: bool,
    stream: bool,
}

impl Reply {
    fn status(status: u16) -> Self {
        Self {
            status,
            body: if status == 200 {
                SUCCESS
            } else {
                r#"{"error":"unavailable"}"#
            },
            header_delay: Duration::ZERO,
            body_delay: Duration::ZERO,
            truncated: false,
            disconnect: false,
            stream: false,
        }
    }
}

fn run(replies: Vec<Reply>, wait: Duration, stream: bool) -> (Result<String, String>, usize) {
    let (result, count, _) = run_with_format(replies, wait, stream, "");
    (result, count)
}

fn run_with_format(replies: Vec<Reply>, wait: Duration, stream: bool, mode: &str) -> (Result<String, String>, usize, Vec<serde_json::Value>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    listener.set_nonblocking(true).unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let count = Arc::new(AtomicUsize::new(0));
    let server_stop = stop.clone();
    let server_count = count.clone();
    let server = thread::spawn(move || {
        let mut requests = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(10);
        while !server_stop.load(Ordering::SeqCst) && Instant::now() < deadline {
            let (mut socket, _) = match listener.accept() {
                Ok(pair) => pair,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(2));
                    continue;
                }
                Err(error) => panic!("accept: {error}"),
            };
            socket.set_nonblocking(false).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut request = Vec::new();
            let mut buffer = [0; 4096];
            let header_end = loop {
                let len = socket.read(&mut buffer).unwrap();
                assert!(len > 0);
                request.extend_from_slice(&buffer[..len]);
                if let Some(end) = request.windows(4).position(|part| part == b"\r\n\r\n") {
                    break end + 4;
                }
            };
            let headers = String::from_utf8_lossy(&request[..header_end]);
            let length: usize = headers
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .map(|length| length.trim().parse().unwrap())
                })
                .unwrap();
            while request.len() < header_end + length {
                let len = socket.read(&mut buffer).unwrap();
                assert!(len > 0);
                request.extend_from_slice(&buffer[..len]);
            }
            let body: serde_json::Value =
                serde_json::from_slice(&request[header_end..header_end + length]).unwrap();
            assert_eq!(body["messages"][0]["content"], "hello");
            assert_eq!(body["stream"], stream);
            requests.push(body);
            let index = server_count.fetch_add(1, Ordering::SeqCst);
            let reply = replies
                .get(index)
                .unwrap_or_else(|| replies.last().unwrap());
            if reply.disconnect {
                continue;
            }
            thread::sleep(reply.header_delay);
            let length = reply.body.len() + if reply.truncated { 100 } else { 0 };
            let content_type = if reply.stream {
                "text/event-stream"
            } else {
                "application/json"
            };
            let _ = write!(socket, "HTTP/1.1 {} fixture\r\nContent-Type: {content_type}\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n", reply.status);
            let _ = socket.flush();
            thread::sleep(reply.body_delay);
            let _ = socket.write_all(reply.body.as_bytes());
        }
        requests
    });
    let mut config: AiConfig = serde_json::from_value(serde_json::json!({
        "baseUrl": base, "apiKey": "fixture-key", "model": "fixture-model"
    }))
    .unwrap();
    if !mode.is_empty() {
        config.structured_output = serde_json::from_value(serde_json::json!(mode)).unwrap();
        config = crate::generation_output::Contract::Framework.config(&config);
    }
    let messages = vec![AiMessage {
        role: "user".into(),
        content: serde_json::json!("hello"),
    }];
    let result = tauri::async_runtime::block_on(async {
        let response = send_with_policy(&config, &messages, stream, wait, Duration::ZERO).await?;
        if stream {
            crate::read_ai_stream(response).await
        } else {
            let text = response.text().await.map_err(|error| error.to_string())?;
            crate::parse_ai_completion_text(&text)
        }
    });
    stop.store(true, Ordering::SeqCst);
    let requests = server.join().unwrap();
    (result, count.load(Ordering::SeqCst), requests)
}

#[test]
fn auto_schema_falls_back_only_after_explicit_format_rejection() {
    for stream in [false, true] {
        let mut rejection = Reply::status(400);
        rejection.body = r#"{"error":{"message":"response_format json_schema is not supported by this model"}}"#;
        let (result, count, bodies) = run_with_format(vec![rejection.clone(), Reply::status(200)], Duration::from_secs(2), stream, "auto");
        assert_eq!(result.unwrap(), "reply");
        assert_eq!(count, 2);
        assert_eq!(bodies[0]["response_format"]["type"], "json_schema");
        assert_eq!(bodies[0]["response_format"]["json_schema"]["strict"], true);
        assert!(bodies[1].get("response_format").is_none());
        assert_eq!(bodies[0]["messages"], bodies[1]["messages"]);
        let (result, count, _) = run_with_format(vec![rejection], Duration::from_secs(2), stream, "json_schema");
        assert!(result.is_err());
        assert_eq!(count, 1, "manual schema selection never falls back");
    }
}

#[test]
fn auto_schema_never_falls_back_on_unrelated_errors_or_after_acceptance() {
    for (status, detail) in [
        (400, "invalid schema for response_format: unsupported keyword minLength"),
        (400, "model not supported"),
        (401, "response_format json_schema not supported"),
        (502, "response_format json_schema not supported"),
        (200, "invalid JSON"),
    ] {
        let mut reply = Reply::status(status);
        reply.body = detail;
        let (result, count, _) = run_with_format(vec![reply], Duration::from_secs(2), false, "auto");
        assert!(result.is_err());
        assert_eq!(count, 1, "status={status}, detail={detail}");
    }
}

#[test]
fn completion_transport_waits_for_delayed_success_without_resubmitting() {
    assert_eq!(COMPLETION_WAIT, Duration::from_secs(20 * 60));
    for stream in [false, true] {
        let mut reply = Reply::status(200);
        reply.header_delay = Duration::from_millis(100);
        reply.body_delay = Duration::from_millis(100);
        let (result, count) = run(vec![reply], Duration::from_secs(2), stream);
        assert_eq!(result.unwrap(), "reply");
        assert_eq!(count, 1);
    }
}

#[test]
fn completion_transport_never_resubmits_on_header_timeout_or_disconnect() {
    for stream in [false, true] {
        for disconnect in [false, true] {
            let mut reply = Reply::status(200);
            reply.disconnect = disconnect;
            reply.header_delay = Duration::from_millis(300);
            let (result, count) = run(vec![reply], Duration::from_millis(100), stream);
            assert!(result.unwrap_err().contains("未自动补发"));
            assert_eq!(count, 1);
        }
    }
}

#[test]
fn completion_transport_never_resubmits_after_success_headers() {
    let mut truncated = Reply::status(200);
    truncated.truncated = true;
    let mut timeout = Reply::status(200);
    timeout.body_delay = Duration::from_millis(300);
    let mut invalid = Reply::status(200);
    invalid.body = "invalid JSON";
    let mut empty = Reply::status(200);
    empty.body = r#"{"choices":[]}"#;
    let mut broken_stream = Reply::status(200);
    broken_stream.stream = true;
    broken_stream.truncated = true;
    broken_stream.body = "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n";
    for reply in [truncated, timeout, invalid, empty, broken_stream] {
        let stream = reply.stream;
        let (result, count) = run(vec![reply], Duration::from_millis(150), stream);
        assert!(result.is_err());
        assert_eq!(count, 1);
    }
}

#[test]
fn completion_transport_retries_explicit_failure_once_and_stops_at_two() {
    for stream in [false, true] {
        for status in [429, 500, 503] {
            let (result, count) = run(
                vec![Reply::status(status), Reply::status(200)],
                Duration::from_secs(2),
                stream,
            );
            assert_eq!(result.unwrap(), "reply");
            assert_eq!(count, 2);
            let (result, count) = run(vec![Reply::status(status)], Duration::from_secs(2), stream);
            assert!(result.unwrap_err().contains("已补发 1 次"));
            assert_eq!(count, 2);
        }
    }
}

#[test]
fn completion_transport_never_retries_ambiguous_gateway_or_permanent_errors() {
    for stream in [false, true] {
        for status in [400, 401, 403, 404, 408, 502, 504] {
            let (result, count) = run(vec![Reply::status(status)], Duration::from_secs(2), stream);
            assert!(result.unwrap_err().contains("未自动补发"));
            assert_eq!(count, 1, "status={status}, stream={stream}");
        }
    }
}

#[test]
fn completion_transport_does_not_retry_unreadable_failure_or_timeout_after_retry() {
    let mut unreadable = Reply::status(503);
    unreadable.truncated = true;
    let (result, count) = run(vec![unreadable], Duration::from_secs(2), false);
    assert!(result.is_err());
    assert_eq!(count, 1);
    let mut slow = Reply::status(200);
    slow.header_delay = Duration::from_millis(300);
    let (result, count) = run(
        vec![Reply::status(503), slow],
        Duration::from_millis(100),
        false,
    );
    assert!(result.unwrap_err().contains("已补发 1 次，未再次补发"));
    assert_eq!(count, 2);
}
