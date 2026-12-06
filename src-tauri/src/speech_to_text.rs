use super::{
    app_data_directory, bundled_ffmpeg, edit_export_audio_effects, hidden_media_command,
    EditExportAudioKeyframe,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{path::BaseDirectory, AppHandle, Emitter, Manager};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    job_id: String,
    duration: f64,
    segments: Vec<AudioSegment>,
    model: String,
    language: String,
    #[serde(default)]
    engine: String,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AudioSegment {
    path: String,
    start: f64,
    duration: f64,
    #[serde(default)]
    source_start: f64,
    source_duration: Option<f64>,
    #[serde(default)]
    reverse: bool,
    #[serde(default)]
    muted: bool,
    #[serde(default)]
    volume_db: f64,
    #[serde(default)]
    fade_in: f64,
    #[serde(default)]
    fade_out: f64,
    #[serde(default)]
    audio_keyframes: Vec<EditExportAudioKeyframe>,
}
#[derive(Debug, Serialize, Deserialize)]
pub struct SpeechSegment {
    pub start: f64,
    pub end: f64,
    pub text: String,
}
#[derive(Default)]
struct Job {
    stopped: AtomicBool,
    child: Mutex<Option<Child>>,
}
static JOBS: OnceLock<Mutex<HashMap<String, Arc<Job>>>> = OnceLock::new();
static EARLY_CANCELLATIONS: OnceLock<Mutex<HashMap<String, std::time::Instant>>> = OnceLock::new();
fn jobs() -> &'static Mutex<HashMap<String, Arc<Job>>> {
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}
fn check(job: &Job) -> Result<(), String> {
    if job.stopped.load(Ordering::Relaxed) {
        Err("已取消字幕识别。".into())
    } else {
        Ok(())
    }
}
fn stop(job: &Job) {
    job.stopped.store(true, Ordering::Relaxed);
    if let Some(child) = job.child.lock().unwrap().as_mut() {
        let _ = child.kill();
    }
}
#[tauri::command]
pub fn cancel_edit_subtitles(job_id: String) {
    let all = jobs().lock().unwrap();
    if let Some(job) = all.get(&job_id) {
        stop(job);
    } else {
        let mut cancelled = EARLY_CANCELLATIONS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap();
        cancelled.retain(|_, at| at.elapsed().as_secs() < 120);
        if cancelled.len() < 128 {
            cancelled.insert(job_id, std::time::Instant::now());
        }
    }
}
pub fn shutdown() {
    for job in jobs().lock().unwrap().values() {
        stop(job);
    }
}
fn progress(app: &AppHandle, id: &str, message: &str, percent: Option<u64>) {
    let _ = app.emit(
        "edit-subtitles-progress",
        serde_json::json!({"jobId": id, "message": message, "progress": percent}),
    );
}
fn resource(app: &AppHandle, relative: &str) -> Result<PathBuf, String> {
    let path = app
        .path()
        .resolve(relative, BaseDirectory::Resource)
        .map_err(|e| e.to_string())?;
    if path.is_file() {
        return Ok(path);
    }
    let dev = Path::new(env!("CARGO_MANIFEST_DIR")).join(relative);
    if cfg!(debug_assertions) && dev.is_file() {
        return Ok(dev);
    }
    Err(format!(
        "缺少本地语音识别组件：{relative}。请重新安装应用。"
    ))
}
fn python(app: &AppHandle) -> Command {
    if let Ok(path) = resource(app, "binaries/faster-whisper-cpu/python/python.exe") {
        return hidden_media_command(&path);
    }
    if cfg!(windows) {
        let mut c = hidden_media_command(Path::new("py"));
        c.arg("-3");
        c
    } else {
        hidden_media_command(Path::new("python3"))
    }
}
fn run(
    command: &mut Command,
    job: &Job,
    stderr: &Path,
    mut on_line: impl FnMut(&str),
) -> Result<(), String> {
    check(job)?;
    let error_file = fs::File::create(stderr).map_err(|e| e.to_string())?;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(error_file)
        .spawn()
        .map_err(|e| format!("无法启动字幕处理组件：{e}"))?;
    let stdout = child.stdout.take().ok_or("无法读取处理结果。")?;
    *job.child.lock().unwrap() = Some(child);
    if job.stopped.load(Ordering::Relaxed) {
        stop(job);
    }
    for line in BufReader::new(stdout).lines() {
        if let Ok(line) = line {
            on_line(&line);
        }
    }
    let status = job
        .child
        .lock()
        .unwrap()
        .take()
        .ok_or("识别任务已结束。")?
        .wait()
        .map_err(|e| e.to_string())?;
    check(job)?;
    if !status.success() {
        let detail = fs::read_to_string(stderr).unwrap_or_default();
        return Err(format!(
            "字幕处理失败：{}",
            detail
                .chars()
                .rev()
                .take(1600)
                .collect::<String>()
                .chars()
                .rev()
                .collect::<String>()
        ));
    }
    Ok(())
}
fn validate(input: &Input) -> Result<(), String> {
    if input.job_id.is_empty() || !input.duration.is_finite() || input.duration <= 0.0 {
        return Err("全片时长无效。".into());
    }
    if input.engine != "local" {
        return Err("识别引擎无效。".into());
    }
    {
        if !["small", "medium", "large-v3"].contains(&input.model.as_str()) {
            return Err("识别模型无效。".into());
        }
        if input.language != "auto"
            && !(input.language.len() >= 2
                && input.language.len() <= 3
                && input.language.bytes().all(|b| b.is_ascii_lowercase()))
        {
            return Err("识别语言无效。".into());
        }
    }
    for s in &input.segments {
        let speed = s.source_duration.unwrap_or(s.duration) / s.duration;
        if !s.start.is_finite()
            || !s.duration.is_finite()
            || !s.source_start.is_finite()
            || s.start < 0.0
            || s.duration <= 0.0
            || s.source_start < 0.0
            || s.source_duration
                .is_some_and(|v| !v.is_finite() || v <= 0.0)
            || !speed.is_finite()
            || speed <= 0.0
        {
            return Err("音频片段时间无效。".into());
        }
    }
    Ok(())
}
fn tempo(speed: f64) -> String {
    let mut remaining = speed;
    let mut filter = String::new();
    while remaining > 2.0 {
        filter.push_str("atempo=2,");
        remaining /= 2.0;
    }
    while remaining < 0.5 {
        filter.push_str("atempo=0.5,");
        remaining /= 0.5;
    }
    if (speed - 1.0).abs() > 1e-6 {
        filter.push_str(&format!("atempo={remaining:.8},"));
    }
    filter
}
#[derive(Clone, Copy, PartialEq)]
enum MixFormat {
    /// 16kHz 单声道 PCM，供内置 faster-whisper 使用。
    Wav,
    /// 16kHz 单声道裸 PCM，供豆包流式 API 直接发送。
    Pcm,
}
fn mix_command(
    ffmpeg: &Path,
    segments: &[&AudioSegment],
    duration: f64,
    output: &Path,
    format: MixFormat,
) -> Command {
    let mut cmd = hidden_media_command(ffmpeg);
    cmd.args(["-hide_banner", "-nostdin", "-loglevel", "error", "-y"]);
    let mut filters = Vec::new();
    for (i, s) in segments.iter().enumerate() {
        cmd.arg("-i").arg(&s.path);
        let source_duration = s.source_duration.unwrap_or(s.duration);
        let effects = edit_export_audio_effects(
            s.volume_db,
            s.fade_in,
            s.fade_out,
            &s.audio_keyframes,
            s.duration,
        );
        let reverse = if s.reverse { "areverse," } else { "" };
        let delay = (s.start * 1000.0).round() as u64;
        filters.push(format!("[{i}:a:0]atrim=start={:.6}:duration={source_duration:.6},asetpts=PTS-STARTPTS,{reverse}{}atrim=duration={:.6},{effects}adelay={delay}:all=1[a{i}]", s.source_start, tempo(source_duration / s.duration), s.duration));
    }
    let labels = (0..segments.len())
        .map(|i| format!("[a{i}]"))
        .collect::<String>();
    filters.push(format!("{labels}amix=inputs={}:duration=longest:dropout_transition=0,aresample=async=1:first_pts=0,apad,atrim=duration={duration:.6}[out]", segments.len()));
    cmd.arg("-filter_complex").arg(filters.join(";"));
    cmd.args(["-map", "[out]", "-vn", "-ac", "1", "-ar", "16000"]);
    match format {
        MixFormat::Wav => {
            cmd.args(["-c:a", "pcm_s16le"]);
        }
        MixFormat::Pcm => {
            cmd.args(["-c:a", "pcm_s16le", "-f", "s16le"]);
        }
    }
    cmd.arg(output);
    cmd
}
fn transcribe(
    app: &AppHandle,
    input: &Input,
    job: &Job,
    scratch: &Path,
) -> Result<Vec<SpeechSegment>, String> {
    validate(input)?;
    let ffmpeg = bundled_ffmpeg(app)?;
    let stderr = scratch.join("stderr.log");
    progress(app, &input.job_id, "正在提取完整预览音轨…", None);
    let mut audible = Vec::new();
    for s in input.segments.iter().filter(|s| !s.muted) {
        check(job)?;
        if !Path::new(&s.path).is_file() {
            return Err(format!("音频素材未保存到本地或文件已丢失：{}", s.path));
        }
        let mut probe = hidden_media_command(&ffmpeg);
        probe.args(["-hide_banner", "-nostdin", "-i"]).arg(&s.path);
        // Probe does not decode media; no audio stream means this visual contributes silence.
        let output = probe.output().map_err(|e| e.to_string())?;
        let log = String::from_utf8_lossy(&output.stderr);
        if log.to_ascii_lowercase().contains("audio:") {
            audible.push(s);
        } else if !log.contains("Video:") {
            return Err(format!("无法读取音频素材：{}", s.path));
        }
    }
    if audible.is_empty() {
        return Err("完整预览中没有可识别的音轨，请检查音频和静音设置。".into());
    }
    let script = resource(app, "resources/faster_whisper_transcribe.py")?;
    let wav = scratch.join("preview.wav");
    run(
        &mut mix_command(&ffmpeg, &audible, input.duration, &wav, MixFormat::Wav),
        job,
        &stderr,
        |_| {},
    )?;
    let mut cmd = python(app);
    // The manifest and model folder are siblings of the bundled worker resources.
    // Deriving this from the resolved script also supports the development checkout.
    let bundled_models = script
        .parent()
        .and_then(Path::parent)
        .ok_or("无法定位内置语音模型目录。")?
        .join("binaries/faster-whisper/models");
    cmd.arg("-u")
        .arg(script)
        .arg("--input")
        .arg(wav)
        .arg("--model")
        .arg(&input.model)
        .arg("--language")
        .arg(&input.language)
        .arg("--model-cache")
        .arg(app_data_directory(app)?.join("speech-models"))
        .arg("--bundled-models")
        .arg(bundled_models)
        .arg("--duration")
        .arg(input.duration.to_string())
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("HF_HUB_DISABLE_SYMLINKS_WARNING", "1");
    let mut result = None;
    let mut worker_error = None;
    let status = run(&mut cmd, job, &stderr, |line| {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(line) {
            match value["stage"].as_str() {
                Some("result") => result = Some(value["segments"].clone()),
                Some("error") => worker_error = value["message"].as_str().map(str::to_owned),
                _ => {
                    if let Some(message) = value["message"].as_str() {
                        progress(app, &input.job_id, message, value["progress"].as_u64());
                    }
                }
            }
        }
    });
    check(job)?;
    if let Some(error) = worker_error {
        return Err(format!("语音识别失败：{error}"));
    }
    status?;
    serde_json::from_value(result.ok_or("语音识别没有返回结果。")?).map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn transcribe_edit_preview(
    app: AppHandle,
    input: Input,
) -> Result<Vec<SpeechSegment>, String> {
    validate(&input)?;
    let job = Arc::new(Job::default());
    {
        let mut all = jobs().lock().unwrap();
        if EARLY_CANCELLATIONS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap()
            .remove(&input.job_id)
            .is_some()
        {
            return Err("已取消字幕识别。".into());
        }
        if !all.is_empty() {
            return Err("已有字幕任务正在运行。".into());
        }
        all.insert(input.job_id.clone(), job.clone());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let token = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let result = (|| {
            let scratch = app_data_directory(&app)?
                .join("speech-jobs")
                .join(format!("{}-{token}", std::process::id()));
            fs::create_dir_all(&scratch).map_err(|e| e.to_string())?;
            let result = transcribe(&app, &input, &job, &scratch);
            let _ = fs::remove_dir_all(scratch);
            result
        })();
        if let Some(mut child) = job.child.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        jobs().lock().unwrap().remove(&input.job_id);
        result
    })
    .await
    .map_err(|e| format!("字幕任务失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_invalid_timing_and_untrusted_models() {
        let mut input: Input = serde_json::from_value(serde_json::json!({"jobId":"test", "duration":4, "segments":[], "model":"small", "language":"auto", "engine":"local"})).unwrap();
        assert!(validate(&input).is_ok());
        input.model = "../other".into();
        assert!(validate(&input).is_err());
        input.model = "small".into();
        input.duration = f64::NAN;
        assert!(validate(&input).is_err());
    }
    #[test]
    fn pcm_mix_is_raw_16khz_mono_s16le() {
        let ffmpeg = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let dir = std::env::temp_dir().join(format!(
            "aidy-speech-pcm-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let source = dir.join("tone.wav");
        assert!(
            hidden_media_command(&ffmpeg)
                .args([
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=440:duration=3",
                    "-y",
                ])
                .arg(&source)
                .output()
                .unwrap()
                .status
                .success()
        );
        let segment = AudioSegment {
            path: source.to_string_lossy().into_owned(),
            start: 0.0,
            duration: 3.0,
            source_start: 0.0,
            source_duration: None,
            reverse: false,
            muted: false,
            volume_db: 0.0,
            fade_in: 0.0,
            fade_out: 0.0,
            audio_keyframes: Vec::new(),
        };
        let pcm = dir.join("preview.pcm");
        run(
            &mut mix_command(&ffmpeg, &[&segment], 3.0, &pcm, MixFormat::Pcm),
            &Job::default(),
            &dir.join("err"),
            |_| {},
        )
        .unwrap();
        let bytes = fs::read(&pcm).unwrap();
        assert_eq!(bytes.len(), 3 * 16000 * 2);
        assert_ne!(&bytes[..4], b"RIFF");
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn full_audio_mix_preserves_trim_speed_delays_and_trailing_silence() {
        let ffmpeg = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let dir = std::env::temp_dir().join(format!(
            "aidy-speech-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let source = dir.join("tone.wav");
        let created = hidden_media_command(&ffmpeg)
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=880:duration=2",
                "-y",
            ])
            .arg(&source)
            .output()
            .unwrap();
        assert!(created.status.success());
        let input: Input = serde_json::from_value(serde_json::json!({"jobId":"mix", "duration":3.0, "model":"small", "language":"auto", "segments":[
            {"path": source, "start":1.25, "duration":0.4, "sourceStart":0.25, "sourceDuration":0.8, "reverse":true},
            {"path": source, "start":2.0, "duration":0.3, "sourceStart":0.5, "volumeDb":-6}
        ]})).unwrap();
        let wav = dir.join("mix.wav");
        run(
            &mut mix_command(
                &ffmpeg,
                &input.segments.iter().collect::<Vec<_>>(),
                3.0,
                &wav,
                MixFormat::Wav,
            ),
            &Job::default(),
            &dir.join("err"),
            |_| {},
        )
        .unwrap();
        let raw = hidden_media_command(&ffmpeg)
            .args(["-v", "error", "-i"])
            .arg(&wav)
            .args(["-f", "f32le", "-"])
            .output()
            .unwrap();
        assert!(raw.status.success());
        let samples = raw
            .stdout
            .chunks_exact(4)
            .map(|v| f32::from_le_bytes(v.try_into().unwrap()))
            .collect::<Vec<_>>();
        assert_eq!(samples.len(), 48000);
        let peak = |a: f64, b: f64| {
            samples[(a * 16000.0) as usize..(b * 16000.0) as usize]
                .iter()
                .map(|v| v.abs())
                .fold(0.0, f32::max)
        };
        assert!(peak(0.0, 1.2) < 0.001);
        assert!(peak(1.3, 1.6) > 0.01);
        assert!(peak(1.75, 1.95) < 0.001);
        assert!(peak(2.05, 2.25) > 0.01);
        assert!(peak(2.4, 3.0) < 0.001);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn cancellation_kills_active_worker() {
        let ffmpeg = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let job = Arc::new(Job::default());
        let other = job.clone();
        let cancel = std::thread::spawn(move || {
            while other.child.lock().unwrap().is_none() {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            stop(&other);
        });
        let err = std::env::temp_dir().join(format!("aidy-cancel-{}.log", std::process::id()));
        let mut cmd = hidden_media_command(&ffmpeg);
        cmd.args([
            "-v",
            "error",
            "-re",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=1000",
            "-f",
            "null",
            "-",
        ]);
        let start = std::time::Instant::now();
        let result = run(&mut cmd, &job, &err, |_| {});
        cancel.join().unwrap();
        assert!(result.unwrap_err().contains("已取消"));
        assert!(start.elapsed().as_secs() < 5);
        let _ = fs::remove_file(err);
    }
}
