use super::hidden_media_command;
use std::{fs, path::{Path, PathBuf}, sync::atomic::{AtomicU64, Ordering}};

// Decimal MB also stays below providers that interpret MB as 1,000,000 bytes.
pub const MAX_UPLOAD_BYTES: u64 = 18_000_000;
static NEXT_UPLOAD: AtomicU64 = AtomicU64::new(0);

struct WorkDirectory(PathBuf);
impl Drop for WorkDirectory {
    fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
}

fn duration(log: &str) -> Result<f64, String> {
    log.lines().find_map(|line| {
        let value = line.split_once("Duration: ")?.1.split(',').next()?;
        let parts = value.trim().split(':').map(str::parse::<f64>).collect::<Result<Vec<_>, _>>().ok()?;
        (parts.len() == 3).then(|| parts[0] * 3600.0 + parts[1] * 60.0 + parts[2])
    }).filter(|n| n.is_finite() && *n > 0.0)
        .ok_or_else(|| "无法读取视频时长，未上传视频。".to_owned())
}

// Creates only an upload copy, preserving the source and the entire timeline.
pub fn compressed_bytes(ffmpeg: &Path, source: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let probe = hidden_media_command(ffmpeg).args(["-hide_banner", "-nostdin", "-i"])
        .arg(source).output().map_err(|e| format!("无法检查视频：{e}"))?;
    let log = String::from_utf8_lossy(&probe.stderr);
    let seconds = duration(&log)?;
    let has_audio = log.lines().any(|line| line.contains("Audio:"));
    let audio_rate = if has_audio { 48_000.0 } else { 0.0 };
    let directory = std::env::temp_dir().join(format!("aidy-video-upload-{}-{}-{}",
        std::process::id(), chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default(),
        NEXT_UPLOAD.fetch_add(1, Ordering::Relaxed)));
    fs::create_dir(&directory).map_err(|e| format!("无法创建视频压缩目录：{e}"))?;
    let work = WorkDirectory(directory);
    let output_path = work.0.join("upload.mp4");
    let pass_log = work.0.join("encode");
    for attempt in 0..3 {
        // Reserve space for the MP4 container and bitrate variation, then verify actual bytes.
        let video_rate = ((limit as f64 * 0.90 * 8.0 / seconds - audio_rate)
            * 0.72_f64.powi(attempt)).floor();
        if video_rate < 16_000.0 {
            return Err("视频过长，无法在保留完整内容的情况下压缩至 18MB，请先裁短视频。".to_owned());
        }
        for pass in [1, 2] {
            let mut command = hidden_media_command(ffmpeg);
            command.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"]).arg(source)
                .args(["-map", "0:v:0", "-sn", "-dn", "-vf",
                    "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
                    "-c:v", "libx264", "-preset", "fast", "-pix_fmt", "yuv420p", "-b:v", &format!("{video_rate:.0}"),
                    "-pass", &pass.to_string(), "-passlogfile"]).arg(&pass_log);
            if pass == 1 {
                command.args(["-an", "-f", "null", "-"]);
            } else {
                command.args(["-map", "0:a:0?", "-c:a", "aac", "-b:a", "48000", "-ac", "2", "-movflags", "+faststart"])
                    .arg(&output_path);
            }
            let output = command.output().map_err(|e| format!("无法启动视频压缩：{e}"))?;
            if !output.status.success() {
                return Err(format!("视频压缩失败，未上传视频：{}",
                    String::from_utf8_lossy(&output.stderr).chars().take(500).collect::<String>()));
            }
        }
        let size = fs::metadata(&output_path).map_err(|e| e.to_string())?.len();
        if size > 0 && size <= limit {
            return fs::read(&output_path).map_err(|e| format!("无法读取压缩视频：{e}"));
        }
    }
    Err("视频压缩后仍超过 18MB，未上传，请先裁短视频。".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compression_preserves_full_duration_audio_and_source_within_byte_limit() {
        let ffmpeg = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let directory = std::env::temp_dir().join(format!("aidy-compress-test-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let work = WorkDirectory(directory);
        let source = work.0.join("source.mp4");
        let created = hidden_media_command(&ffmpeg).args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=24:d=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-c:v", "libx264", "-crf", "0", "-c:a", "aac", "-y"]).arg(&source).output().unwrap();
        assert!(created.status.success());
        let original = fs::read(&source).unwrap();
        assert!(original.len() > 200_000);
        let bytes = compressed_bytes(&ffmpeg, &source, 200_000).unwrap();
        assert!(!bytes.is_empty() && bytes.len() <= 200_000);
        assert_eq!(fs::read(&source).unwrap(), original);
        let output = work.0.join("result.mp4");
        fs::write(&output, bytes).unwrap();
        let decoded = hidden_media_command(&ffmpeg).args(["-hide_banner", "-i"]).arg(output)
            .args(["-f", "null", "-"]).output().unwrap();
        assert!(decoded.status.success());
        let log = String::from_utf8_lossy(&decoded.stderr);
        assert!((duration(&log).unwrap() - 4.0).abs() < 0.15);
        assert!(log.contains("Audio: aac"));
    }
}
