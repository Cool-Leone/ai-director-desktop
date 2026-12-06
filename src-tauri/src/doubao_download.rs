use super::*;

static DOWNLOAD_LOCK: Mutex<()> = Mutex::new(());
const MAX_VIDEO_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadRecord {
    source_url: Option<String>,
    path: String,
    downloaded_at: String,
    #[serde(default)]
    download_started_at: Option<String>,
    byte_size: u64,
    #[serde(default)]
    conversation_url: Option<String>,
    #[serde(default)]
    source_binding_version: Option<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DownloadResult {
    media: ImportedLocalMedia,
    source_url: Option<String>,
    downloaded_at: String,
    download_started_at: Option<String>,
    conversation_url: Option<String>,
}

fn validated_video_url(value: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(value).map_err(|_| "视频下载地址无效。")?;
    let host = url.host_str().unwrap_or_default();
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some_and(|port| port != 443)
        || !["doubao.com", "doubaocdn.com", "douyinvod.com"]
            .iter()
            .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
    {
        return Err("视频地址不属于豆包视频服务，请在网页下载后手动导入。".to_owned());
    }
    Ok(url)
}

fn download_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(180))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 5 || validated_video_url(attempt.url().as_str()).is_err()
            {
                attempt.error("视频下载跳转地址无效")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|error| error.to_string())
}

#[cfg(test)]
fn write_video_response(
    response: reqwest::blocking::Response,
    temporary: &Path,
) -> Result<u64, String> {
    write_video_response_checked(response, temporary, None)
}
fn write_video_response_checked(
    mut response: reqwest::blocking::Response,
    temporary: &Path,
    directory: Option<&Path>,
) -> Result<u64, String> {
    if !response.status().is_success() {
        return Err(format!(
            "视频下载失败（HTTP {}），请重试自动导入。",
            response.status()
        ));
    }
    let expected = response.content_length();
    if expected.is_some_and(|size| size == 0 || size > MAX_VIDEO_BYTES) {
        return Err("视频大小无效或超出下载上限。".to_owned());
    }
    let mut file = fs::File::create(temporary).map_err(|error| format!("无法保存视频：{error}"))?;
    let mut size = 0;
    let mut buffer = [0u8; 65536];
    loop {
        if let Some(directory) = directory {
            super::doubao_browser::stop::check(directory)?;
        }
        let length = response
            .read(&mut buffer)
            .map_err(|e| format!("视频下载中断：{e}"))?;
        if length == 0 {
            break;
        }
        size += length as u64;
        if size > MAX_VIDEO_BYTES {
            return Err("视频超出下载上限。".to_owned());
        }
        file.write_all(&buffer[..length])
            .map_err(|e| e.to_string())?;
    }
    if size == 0 || size > MAX_VIDEO_BYTES || expected.is_some_and(|expected| expected != size) {
        return Err("视频文件下载不完整，请重试自动导入。".to_owned());
    }
    file.sync_all()
        .map_err(|error| format!("无法保存视频：{error}"))?;
    Ok(size)
}

fn validate_video(ffmpeg: &Path, path: &Path) -> Result<(), String> {
    // Decode the entire video before publishing it, so HTML error pages and
    // truncated containers cannot become an imported project asset.
    let result = hidden_media_command(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-xerror",
            "-i",
        ])
        .arg(path)
        .args([
            "-map",
            "0:v:0",
            "-an",
            "-sn",
            "-dn",
            "-fps_mode",
            "passthrough",
            "-f",
            "null",
            "-",
            "-progress",
            "pipe:1",
        ])
        .output()
        .map_err(|error| format!("无法校验视频：{error}"))?;
    let has_frames = String::from_utf8_lossy(&result.stdout)
        .lines()
        .filter_map(|line| {
            line.strip_prefix("frame=")
                .and_then(|value| value.trim().parse::<u64>().ok())
        })
        .any(|count| count > 0);
    if !result.status.success() || !has_frames {
        return Err("下载结果不是完整可播放的视频，请重试自动导入或手动下载。".to_owned());
    }
    Ok(())
}

pub(crate) fn download_task(app: &AppHandle, directory: &Path) -> Result<DownloadResult, String> {
    let _activity = super::doubao_browser::pool::RunningTask::new(directory)?;
    let _guard = DOWNLOAD_LOCK.lock().map_err(|_| "视频下载正在处理中。")?;
    let task_id = directory
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("任务编号无效。")?;
    let destination_directory = directory
        .parent()
        .and_then(Path::parent)
        .ok_or("项目素材目录无效。")?
        .join("local-imports");
    fs::create_dir_all(&destination_directory).map_err(|error| error.to_string())?;
    let destination = destination_directory.join(format!("doubao-{task_id}.mp4"));
    let record_path = directory.join("下载记录.json");
    let ffmpeg = bundled_ffmpeg(app)?;
    let delivery = super::doubao_browser::read_delivery(directory)?;
    let mut record: Option<DownloadRecord> = fs::read(&record_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok());
    let bound_cache = record.as_ref().is_some_and(|record| {
        record.source_binding_version == Some(2)
            && record.conversation_url.is_some()
            && record.conversation_url == delivery.conversation_url
    });
    if !bound_cache || !destination.is_file() || validate_video(&ffmpeg, &destination).is_err() {
        if delivery.generation_status.as_deref() != Some("complete") {
            return Err("视频尚未生成完成，未自动下载。".to_owned());
        }
        let download_started_at = Utc::now().to_rfc3339();
        let urls = super::doubao_browser::completed_video_urls(app, directory)?;
        let client = download_client()?;
        let temporary = destination.with_extension("part");
        let mut last_error = "未读取到有效的视频下载地址。".to_owned();
        let mut downloaded = false;
        for candidate in urls {
            super::doubao_browser::stop::check(directory)?;
            let attempt = (|| {
                let url = validated_video_url(&candidate)?;
                let response = client
                    .get(url)
                    .header(
                        reqwest::header::REFERER,
                        delivery
                            .conversation_url
                            .as_deref()
                            .unwrap_or("https://www.doubao.com/"),
                    )
                    .send()
                    .map_err(|error| format!("视频下载失败：{error}"))?;
                let byte_size =
                    write_video_response_checked(response, &temporary, Some(directory))?;
                super::doubao_browser::stop::check(directory)?;
                validate_video(&ffmpeg, &temporary)?;
                super::doubao_browser::stop::check(directory)?;
                if destination.exists() {
                    fs::remove_file(&destination).map_err(|error| error.to_string())?;
                }
                fs::rename(&temporary, &destination).map_err(|error| error.to_string())?;
                record = Some(DownloadRecord {
                    source_url: Some(candidate.clone()),
                    path: destination.to_string_lossy().into_owned(),
                    downloaded_at: Utc::now().to_rfc3339(),
                    byte_size,
                    download_started_at: Some(download_started_at.clone()),
                    conversation_url: delivery.conversation_url.clone(),
                    source_binding_version: Some(2),
                });
                Ok::<(), String>(())
            })();
            let _ = fs::remove_file(&temporary);
            match attempt {
                Ok(()) => {
                    downloaded = true;
                    break;
                }
                Err(error) => last_error = error,
            }
        }
        if !downloaded {
            return Err(last_error);
        }
    }
    let byte_size = fs::metadata(&destination)
        .map_err(|error| error.to_string())?
        .len();
    let record = record.ok_or("缺少视频下载来源记录。")?;
    fs::write(
        record_path,
        serde_json::to_vec_pretty(&record).map_err(|error| error.to_string())?,
    )
    .map_err(|error| format!("无法保存下载记录：{error}"))?;
    super::doubao_browser::stop::check(directory)?;
    let playable = ensure_compatible_video_path(app, &destination)?;
    super::doubao_browser::stop::check(directory)?;
    for file in [&destination, &playable] {
        app.asset_protocol_scope()
            .allow_file(file)
            .map_err(|error| error.to_string())?;
    }
    Ok(DownloadResult {
        media: ImportedLocalMedia {
            path: playable.to_string_lossy().into_owned(),
            original_path: destination.to_string_lossy().into_owned(),
            byte_size,
        },
        source_url: record.source_url,
        downloaded_at: record.downloaded_at,
        download_started_at: record.download_started_at,
        conversation_url: record.conversation_url,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn response(status: &str, length: u64, body: Vec<u8>) -> reqwest::blocking::Response {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let header =
            format!("HTTP/1.1 {status}\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n");
        std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut request = [0u8; 4096];
            let _ = socket.read(&mut request);
            let _ = socket.write_all(header.as_bytes());
            let _ = socket.write_all(&body);
        });
        reqwest::blocking::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap()
            .get(format!("http://{address}/video"))
            .send()
            .unwrap()
    }

    #[test]
    fn video_urls_require_doubao_https_and_reject_similar_hosts() {
        for url in [
            "https://v26-vdl.doubao.com/video?id=1",
            "https://aka.doubaocdn.com/video",
            "https://v26-show.douyinvod.com/video",
        ] {
            assert!(validated_video_url(url).is_ok());
        }
        for url in [
            "https://doubao.com.evil.test/video",
            "https://evildoubao.com/video",
            "https://douyinvod.com.evil.test/video",
            "https://evildouyinvod.com/video",
            "https://user:secret@doubao.com/video",
            "http://v26-vdl.doubao.com/video",
            "https://doubao.com:8443/video",
            "file:///C:/video.mp4",
            "https://127.0.0.1/video",
        ] {
            assert!(validated_video_url(url).is_err(), "{url}");
        }
    }

    #[test]
    fn download_rejects_errors_oversized_and_incomplete_responses() {
        let directory =
            std::env::temp_dir().join(format!("aidy-download-response-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let file = directory.join("video.part");
        assert!(
            write_video_response(response("403 Forbidden", 0, vec![]), &file)
                .unwrap_err()
                .contains("HTTP")
        );
        assert!(
            write_video_response(response("200 OK", MAX_VIDEO_BYTES + 1, vec![]), &file).is_err()
        );
        assert!(write_video_response(response("200 OK", 20, vec![0; 5]), &file).is_err());
        assert_eq!(
            write_video_response(response("200 OK", 5, vec![1, 2, 3, 4, 5]), &file).unwrap(),
            5
        );
        assert_eq!(fs::read(&file).unwrap(), [1, 2, 3, 4, 5]);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn video_validation_accepts_downloaded_frames_and_rejects_html_and_truncation() {
        let directory =
            std::env::temp_dir().join(format!("aidy-download-video-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let ffmpeg = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let original = directory.join("original.mp4");
        let generated = hidden_media_command(&ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-f",
                "lavfi",
                "-i",
                "color=size=64x64:rate=10:color=blue",
                "-t",
                "0.3",
                "-c:v",
                "libx264",
                "-y",
            ])
            .arg(&original)
            .output()
            .unwrap();
        assert!(generated.status.success());
        let bytes = fs::read(&original).unwrap();
        let downloaded = directory.join("download.part");
        write_video_response(
            response("200 OK", bytes.len() as u64, bytes.clone()),
            &downloaded,
        )
        .unwrap();
        assert!(validate_video(&ffmpeg, &downloaded).is_ok());
        fs::write(&downloaded, b"<html>Expired download URL</html>").unwrap();
        assert!(validate_video(&ffmpeg, &downloaded).is_err());
        fs::write(&downloaded, &bytes[..bytes.len() / 2]).unwrap();
        assert!(validate_video(&ffmpeg, &downloaded).is_err());
        fs::remove_dir_all(directory).unwrap();
    }
}
