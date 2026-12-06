use super::*;
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use tokio::sync::watch;

static REQUESTS: LazyLock<Mutex<HashMap<String, Arc<Control>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) fn supported(command: &str) -> bool {
    matches!(
        command,
        "chat_with_model"
            | "generate_framework"
            | "generate_outline"
            | "generate_outline_summary"
            | "regenerate_outline_chapter"
            | "generate_chapter_content"
            | "generate_chapter_script"
    )
}

pub(crate) struct Control {
    cancel: watch::Sender<bool>,
    exited: Mutex<bool>,
    done: Condvar,
}

impl Control {
    pub(crate) fn wait(&self) -> Result<(), String> {
        let (exited, _) = self
            .done
            .wait_timeout_while(
                self.exited.lock().map_err(|e| e.to_string())?,
                Duration::from_secs(5),
                |exited| !*exited,
            )
            .map_err(|e| e.to_string())?;
        if *exited {
            Ok(())
        } else {
            Err("本地请求尚未退出，请稍后重试。".to_owned())
        }
    }
}

// Called under the log lock, which also protects registration and the durable
// stop intent. A stop before registration therefore cannot send a new request.
pub(crate) fn cancel(id: &str) -> Result<Option<Arc<Control>>, String> {
    let control = REQUESTS.lock().map_err(|e| e.to_string())?.get(id).cloned();
    if let Some(control) = &control {
        control.cancel.send_replace(true);
    }
    Ok(control)
}

struct Registration {
    id: String,
    control: Arc<Control>,
    receiver: watch::Receiver<bool>,
}
impl Registration {
    fn new(id: String) -> Result<Self, String> {
        let mut requests = REQUESTS.lock().map_err(|e| e.to_string())?;
        if requests.contains_key(&id) {
            return Err("此请求已在执行，未重复发送。".to_owned());
        }
        let (cancel, receiver) = watch::channel(false);
        let control = Arc::new(Control {
            cancel,
            exited: Mutex::new(false),
            done: Condvar::new(),
        });
        requests.insert(id.clone(), control.clone());
        Ok(Self {
            id,
            control,
            receiver,
        })
    }
}
impl Drop for Registration {
    fn drop(&mut self) {
        if let Ok(mut requests) = REQUESTS.lock() {
            requests.remove(&self.id);
        }
        if let Ok(mut exited) = self.control.exited.lock() {
            *exited = true;
            self.control.done.notify_all();
        }
    }
}

async fn cancellable<T>(
    mut registration: Registration,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    let stopped = || Err("已停止本地请求，未回填生成结果；服务端可能仍在生成。".to_owned());
    if *registration.receiver.borrow() {
        return stopped();
    }
    tokio::select! {
        biased;
        _ = registration.receiver.changed() => stopped(),
        result = work => result,
    }
}

#[tauri::command]
pub(crate) async fn run_logged_ai_generation(
    app: AppHandle,
    log_id: String,
    command: String,
    input: serde_json::Value,
) -> Result<serde_json::Value, String> {
    if !supported(&command) {
        return Err("此接口不支持本地取消。".to_owned());
    }
    let registration = request_logs::begin_api_request(&app, &log_id, &command, || {
        Registration::new(log_id.clone())
    })?;
    cancellable(registration, async move {
        macro_rules! generate {
            ($handler:ident) => {
                serde_json::to_value(
                    $handler(serde_json::from_value(input).map_err(|e| e.to_string())?).await?,
                )
                .map_err(|e| e.to_string())
            };
        }
        match command.as_str() {
            "chat_with_model" => generate!(chat_with_model),
            "generate_framework" => generate!(generate_framework),
            "generate_outline" => generate!(generate_outline),
            "generate_outline_summary" => generate!(generate_outline_summary),
            "regenerate_outline_chapter" => generate!(regenerate_outline_chapter),
            "generate_chapter_content" => generate!(generate_chapter_content),
            "generate_chapter_script" => generate!(generate_chapter_script),
            _ => unreachable!(),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "current_thread")]
    async fn cancellation_drops_live_http_reads_without_resubmitting() {
        for stream in [false, true] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let (ready, received) = tokio::sync::oneshot::channel();
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut request = Vec::new();
                let mut byte = [0];
                while !request.ends_with(b"\r\n\r\n") {
                    socket.read_exact(&mut byte).unwrap();
                    request.push(byte[0]);
                }
                let headers = String::from_utf8_lossy(&request);
                let length = headers
                    .lines()
                    .find_map(|line| {
                        line.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .map(|value| value.trim().parse::<usize>().unwrap())
                    })
                    .unwrap();
                let mut body = vec![0; length];
                socket.read_exact(&mut body).unwrap();
                socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1000000\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n").unwrap();
                ready.send(()).unwrap();
                // The incomplete response remains open until cancellation
                // drops reqwest's body, rather than waiting for the provider.
                match socket.read(&mut byte) {
                    Ok(0) => {}
                    Err(error)
                        if matches!(
                            error.kind(),
                            std::io::ErrorKind::ConnectionReset
                                | std::io::ErrorKind::ConnectionAborted
                        ) => {}
                    result => panic!("cancelled HTTP response stayed open: {result:?}"),
                }
                listener.set_nonblocking(true).unwrap();
                assert!(
                    listener.accept().is_err(),
                    "cancel must not retry a paid POST"
                );
            });
            let id = format!("api-http-cancel-{port}");
            let registration = Registration::new(id.clone()).unwrap();
            let input = serde_json::from_value(serde_json::json!({"stream":stream,
                "config":{"baseUrl":format!("http://127.0.0.1:{port}"),"apiKey":"test","model":"test"},
                "messages":[{"role":"user","content":"test"}]})).unwrap();
            let work = tokio::spawn(cancellable(registration, chat_with_model(input)));
            tokio::time::timeout(Duration::from_secs(5), received)
                .await
                .unwrap()
                .unwrap();
            let control = cancel(&id).unwrap().unwrap();
            assert!(work.await.unwrap().unwrap_err().contains("已停止本地请求"));
            control.wait().unwrap();
            assert!(cancel(&id).unwrap().is_none());
            server.join().unwrap();
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn early_cancel_prevents_submission_and_does_not_cancel_other_requests() {
        let id = "api-cancel-before-poll";
        let registration = Registration::new(id.to_owned()).unwrap();
        assert!(Registration::new(id.to_owned()).is_err());
        let control = cancel(id).unwrap().unwrap();
        let result: Result<(), String> = cancellable(registration, async {
            panic!("cancelled request was submitted")
        })
        .await;
        assert!(result.is_err());
        control.wait().unwrap();
        let registration = Registration::new("api-independent".to_owned()).unwrap();
        assert_eq!(
            cancellable(registration, async { Ok(42) }).await.unwrap(),
            42
        );
        assert!(cancel("api-independent").unwrap().is_none());
    }
}
