use super::{bundled_ffmpeg, hidden_media_command, read_project_index};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, fs, hash::{Hash, Hasher}, io::{BufRead, BufReader}, path::{Path, PathBuf}, process::{Child, Stdio}, sync::{Arc, atomic::{AtomicBool, Ordering}, Mutex, OnceLock}, time::Duration};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Range { pub index: usize, pub start: f64, pub end: f64, #[serde(default)] pub confidence: Option<f64> }
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clip { pub shot: usize, pub start: f64, pub end: f64, pub path: String, pub byte_size: u64 }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultData { duration: f64, shots: Vec<Range>, clips: Vec<Clip>, detector: &'static str }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input { project_id: String, path: String, job_id: String, #[serde(default)] ranges: Option<Vec<Range>> }
#[derive(Default)]
struct Job { stopped: AtomicBool, child: Mutex<Option<Child>>, scratch_directory: Mutex<Option<PathBuf>> }
static JOBS: OnceLock<Mutex<HashMap<String, Arc<Job>>>> = OnceLock::new();
static EARLY_CANCELLATIONS: OnceLock<Mutex<HashMap<String, std::time::Instant>>> = OnceLock::new();
fn jobs() -> &'static Mutex<HashMap<String, Arc<Job>>> { JOBS.get_or_init(|| Mutex::new(HashMap::new())) }
fn early_cancellations() -> &'static Mutex<HashMap<String, std::time::Instant>> { EARLY_CANCELLATIONS.get_or_init(|| Mutex::new(HashMap::new())) }
fn check(job: &Job) -> Result<(), String> { if job.stopped.load(Ordering::Relaxed) { Err("已停止分镜处理，原片段已保留。".into()) } else { Ok(()) } }
fn stop_child(child: &mut Child) {
    #[cfg(target_os = "windows")]
    { let _ = hidden_media_command(Path::new("taskkill.exe")).args(["/PID", &child.id().to_string(), "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null()).status(); }
    let _ = child.kill();
}
fn cleanup_job(job: &Job) {
    if let Some(mut child) = job.child.lock().unwrap().take() { stop_child(&mut child); let _ = child.wait(); }
    if let Some(directory) = job.scratch_directory.lock().unwrap().take() { let _ = fs::remove_dir_all(directory); }
}
fn progress(app: &AppHandle, id: &str, message: &str, completed: usize, total: usize) {
    let _ = app.emit("learning-clips-progress", serde_json::json!({"jobId":id,"message":message,"completed":completed,"total":total}));
}
fn source(app: &AppHandle, input: &Input) -> Result<(PathBuf, PathBuf), String> {
    let projects = read_project_index(app)?;
    let project = projects.iter().find(|p| p.id == input.project_id).ok_or("未找到当前项目。")?;
    let root = fs::canonicalize(&project.path).map_err(|e| e.to_string())?;
    let path = fs::canonicalize(&input.path).map_err(|e| format!("无法读取参考视频：{e}"))?;
    if !path.is_file() || !path.starts_with(&root) { return Err("请先将参考视频导入当前项目。".into()); }
    let directory = root.join("assets").join("learning-clips");
    fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    let directory = fs::canonicalize(directory).map_err(|e| e.to_string())?;
    if !directory.starts_with(root) { return Err("分镜片段目录不在当前项目中。".into()); }
    Ok((path, directory))
}
fn runtime(app: &AppHandle) -> Result<PathBuf, String> {
    let bundled = app.path().resolve("binaries/transnetv2", tauri::path::BaseDirectory::Resource).map_err(|e| e.to_string())?;
    let directory = if bundled.join("python/python.exe").is_file() { bundled } else { Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/transnetv2") };
    if !directory.join("python/python.exe").is_file() || !directory.join("transnetv2.onnx").is_file() { return Err("本地镜头检测组件缺失，请重新安装应用。".into()); }
    Ok(directory)
}
fn duration(ffmpeg: &Path, source: &Path) -> Result<f64, String> {
    let output = hidden_media_command(ffmpeg).args(["-hide_banner", "-nostdin", "-i"]).arg(source).output().map_err(|e| e.to_string())?;
    super::learning_video::parse_duration(&String::from_utf8_lossy(&output.stderr))
}
fn validate_ranges(ranges: &[Range], duration: f64) -> Result<(), String> {
    if ranges.is_empty() || ranges.len() > 2000 { return Err("请保留 1–2000 个分镜片段。".into()); }
    for (index, range) in ranges.iter().enumerate() {
        if !range.start.is_finite() || !range.end.is_finite() || range.start < 0.0 || range.end <= range.start || range.end > duration + 0.1 || (index > 0 && range.start < ranges[index-1].end - 0.000001) {
            return Err("分镜时间无效、重叠或超出视频时长。".into());
        }
    }
    Ok(())
}
fn detect(app: &AppHandle, input: &Input, job: &Job, ffmpeg: &Path, source: &Path, duration: f64) -> Result<Vec<Range>, String> {
    let directory = runtime(app)?;
    let mut child = hidden_media_command(&directory.join("python/python.exe"))
        .arg(directory.join("detect.py")).arg("--ffmpeg").arg(ffmpeg).arg("--source").arg(source)
        .env("PYTHONDONTWRITEBYTECODE", "1").stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|e| format!("无法启动镜头检测：{e}"))?;
    let output = child.stdout.take().ok_or("无法读取镜头检测结果。")?;
    *job.child.lock().unwrap() = Some(child);
    if job.stopped.load(Ordering::Relaxed) { if let Some(child) = job.child.lock().unwrap().as_mut() { stop_child(child); } }
    let mut result = None;
    for line in BufReader::new(output).lines() {
        check(job)?;
        let line = line.map_err(|e| e.to_string())?;
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) {
            match value["stage"].as_str() {
                Some("error") => return Err(format!("镜头检测失败：{}", value["message"].as_str().unwrap_or("未知错误"))),
                Some("result") => result = Some(value),
                Some(stage) => progress(app, &input.job_id, if stage == "decode" { "正在读取原视频画面…" } else { "正在检测镜头边界…" }, value["completed"].as_u64().unwrap_or(0) as usize, value["total"].as_u64().unwrap_or(0) as usize),
                _ => {},
            }
        }
    }
    let status = job.child.lock().unwrap().take().ok_or("检测任务已停止。")?.wait().map_err(|e| e.to_string())?;
    check(job)?;
    if !status.success() { return Err("镜头检测运行失败，请检查本地检测组件。".into()); }
    let result = result.ok_or("镜头检测没有返回结果。")?;
    let mut cuts = vec![(0.0, None)];
    for boundary in result["boundaries"].as_array().ok_or("镜头边界格式无效。")? {
        let time = boundary["time"].as_f64().ok_or("镜头时间无效。")?;
        if time > 0.0 && time < duration && time > cuts.last().unwrap().0 { cuts.push((time, boundary["confidence"].as_f64())); }
    }
    cuts.push((duration, None));
    Ok(cuts.windows(2).enumerate().map(|(index, pair)| Range { index: index + 1, start: pair[0].0, end: pair[1].0, confidence: pair[0].1 }).collect())
}
fn cut(ffmpeg: &Path, source: &Path, output: &Path, range: &Range, job: &Job) -> Result<(), String> {
    check(job)?;
    let log_path = output.with_extension("log");
    let log = fs::File::create(&log_path).map_err(|e| e.to_string())?;
    // Accurate input seeking decodes from the preceding keyframe. Re-encoding and
    // the output duration enforce a half-open [start,end) range, including VFR.
    let child = hidden_media_command(ffmpeg).args(["-hide_banner", "-loglevel", "error", "-nostdin", "-ss", &format!("{:.9}", range.start), "-i"]).arg(source)
        .args(["-t", &format!("{:.9}", range.end-range.start), "-map", "0:v:0", "-map", "0:a?", "-sn", "-dn", "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-pix_fmt", "yuv420p", "-fps_mode", "vfr", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-y"]).arg(output)
        .stdout(Stdio::null()).stderr(log).spawn().map_err(|e| e.to_string())?;
    *job.child.lock().unwrap() = Some(child);
    let status = loop {
        check(job)?;
        let status = job.child.lock().unwrap().as_mut().ok_or("切割任务已停止。")?.try_wait().map_err(|e| e.to_string())?;
        if let Some(status) = status { break status; }
        std::thread::sleep(Duration::from_millis(100));
    };
    job.child.lock().unwrap().take();
    let log = fs::read_to_string(&log_path).unwrap_or_default();
    let _ = fs::remove_file(log_path);
    if !status.success() || !output.is_file() || fs::metadata(output).map(|m| m.len() == 0).unwrap_or(true) { return Err(format!("片段切割失败：{}", log.chars().take(600).collect::<String>())); }
    Ok(())
}
fn process(app: &AppHandle, input: &Input, job: &Job, render: bool) -> Result<ResultData, String> {
    check(job)?;
    let (source, directory) = source(app, input)?;
    let ffmpeg = bundled_ffmpeg(app)?;
    let duration = duration(&ffmpeg, &source)?;
    check(job)?;
    let ranges = if let Some(ranges) = &input.ranges { ranges.clone() } else { detect(app, input, job, &ffmpeg, &source, duration)? };
    validate_ranges(&ranges, duration)?;
    if !render { return Ok(ResultData { duration, shots: ranges, clips: vec![], detector: "TransNetV2" }); }
    let metadata = fs::metadata(&source).map_err(|e| e.to_string())?;
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    source.hash(&mut hash); metadata.len().hash(&mut hash); metadata.modified().ok().hash(&mut hash);
    for range in &ranges { range.start.to_bits().hash(&mut hash); range.end.to_bits().hash(&mut hash); }
    let output_directory = directory.join(format!("{:016x}", hash.finish()));
    fs::create_dir_all(&output_directory).map_err(|e| e.to_string())?;
    let output_directory = fs::canonicalize(output_directory).map_err(|e| e.to_string())?;
    if !output_directory.starts_with(directory) { return Err("片段输出目录无效。".into()); }
    let safe: String = source.file_stem().and_then(|v| v.to_str()).unwrap_or("视频").chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).take(60).collect();
    let mut clips = Vec::new();
    for (index, range) in ranges.iter().enumerate() {
        check(job)?;
        progress(app, &input.job_id, &format!("正在生成分镜片段 {} / {}…", index + 1, ranges.len()), index, ranges.len());
        let path = output_directory.join(format!("{safe}_镜头{:03}.mp4", index + 1));
        if !fs::metadata(&path).map(|m| m.len() > 0).unwrap_or(false) {
            let partial = output_directory.join(format!(".{}-{:03}.mp4", input.job_id, index + 1));
            let result = cut(&ffmpeg, &source, &partial, range, job);
            if let Err(error) = result {
                if let Some(mut child) = job.child.lock().unwrap().take() { stop_child(&mut child); let _ = child.wait(); }
                let _ = fs::remove_file(&partial); let _ = fs::remove_file(partial.with_extension("log")); return Err(error);
            }
            fs::rename(&partial, &path).map_err(|e| e.to_string())?;
        }
        app.asset_protocol_scope().allow_file(&path).map_err(|e| e.to_string())?;
        clips.push(Clip { shot: index + 1, start: range.start, end: range.end, byte_size: fs::metadata(&path).map_err(|e| e.to_string())?.len(), path: path.to_string_lossy().into_owned() });
    }
    Ok(ResultData { duration, shots: ranges, clips, detector: "TransNetV2" })
}
async fn execute(app: AppHandle, input: Input, render: bool) -> Result<ResultData, String> {
    if input.job_id.is_empty() || input.job_id.len() > 100 || !input.job_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') { return Err("任务编号无效。".into()); }
    let job = Arc::new(Job::default());
    {
        let mut jobs = jobs().lock().unwrap();
        if jobs.contains_key(&input.job_id) { return Err("此任务正在运行。".into()); }
        if early_cancellations().lock().unwrap().remove(&input.job_id).is_some() { return Err("已停止分镜处理。".into()); }
        jobs.insert(input.job_id.clone(), job.clone());
    }
    let id = input.job_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let result = process(&app, &input, &job, render);
        cleanup_job(&job);
        result
    }).await.map_err(|e| e.to_string());
    jobs().lock().unwrap().remove(&id);
    result?
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VadSpeech { start: f64, end: f64 }
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VadResult {
    audio_present: bool, duration: f64, step: f64, probabilities: Vec<f64>, speech: Vec<VadSpeech>, detector: String,
}
fn validate_vad(result: &VadResult) -> Result<(), String> {
    if !result.duration.is_finite() || result.duration < 0.0 || !result.step.is_finite() || (result.step - 0.032).abs() > 0.000001
        || result.probabilities.iter().any(|p| !p.is_finite() || !(0.0..=1.0).contains(p))
        || (result.audio_present && (result.probabilities.is_empty() || (result.probabilities.len() as f64 * result.step - result.duration).abs() > result.step + 0.000001))
        || (!result.audio_present && (!result.probabilities.is_empty() || !result.speech.is_empty()))
        || result.speech.iter().enumerate().any(|(i, s)| !s.start.is_finite() || !s.end.is_finite() || s.start < 0.0 || s.end <= s.start || s.end > result.duration + 0.000001 || (i > 0 && s.start < result.speech[i - 1].end)) {
        return Err("本地人声检测返回无效时间或概率。".into());
    }
    Ok(())
}
fn detect_vad(app: &AppHandle, input: &Input, job: &Job) -> Result<VadResult, String> {
    check(job)?;
    let (source, _) = source(app, input)?;
    let directory = runtime(app)?;
    if !directory.join("silero_vad.onnx").is_file() || !directory.join("detect_vad.py").is_file() { return Err("本地人声检测组件缺失，请重新安装应用。".into()); }
    let ffmpeg = bundled_ffmpeg(app)?;
    let metadata = fs::metadata(&source).map_err(|e| e.to_string())?;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    source.hash(&mut hasher);
    metadata.len().hash(&mut hasher);
    metadata.modified().ok().hash(&mut hasher);
    // Version the decoder/model/postprocessing cache, independent of generation grouping.
    "silero-6.2.3-v1".hash(&mut hasher);
    let cache_directory = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("learning-vad");
    fs::create_dir_all(&cache_directory).map_err(|e| e.to_string())?;
    let cache_path = cache_directory.join(format!("{:016x}.json", hasher.finish()));
    if let Some(result) = fs::read(&cache_path).ok().and_then(|bytes| serde_json::from_slice::<VadResult>(&bytes).ok()) {
        if validate_vad(&result).is_ok() { check(job)?; progress(app, &input.job_id, "已读取本地人声检测缓存", 0, 0); return Ok(result); }
    }
    let scratch = cache_directory.join(format!("job-{}", input.job_id));
    fs::create_dir_all(&scratch).map_err(|e| e.to_string())?;
    *job.scratch_directory.lock().unwrap() = Some(scratch.clone());
    let mut child = hidden_media_command(&directory.join("python/python.exe"))
        .arg(directory.join("detect_vad.py")).arg("--ffmpeg").arg(ffmpeg).arg("--source").arg(&source)
        .arg("--work-directory").arg(&scratch)
        .env("PYTHONDONTWRITEBYTECODE", "1").stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|e| format!("无法启动本地人声检测：{e}"))?;
    let output = child.stdout.take().ok_or("无法读取本地人声检测结果。")?;
    *job.child.lock().unwrap() = Some(child);
    if job.stopped.load(Ordering::Relaxed) { if let Some(child) = job.child.lock().unwrap().as_mut() { stop_child(child); } }
    let mut result = None;
    for line in BufReader::new(output).lines() {
        check(job)?;
        let line = line.map_err(|e| e.to_string())?;
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) {
            match value["stage"].as_str() {
                Some("error") => return Err(format!("本地人声检测失败：{}", value["message"].as_str().unwrap_or("未知错误"))),
                Some("result") => result = Some(serde_json::from_value::<VadResult>(value).map_err(|e| e.to_string())?),
                Some(stage) => progress(app, &input.job_id, if stage == "decode" { "正在本地解码音频…" } else { "正在本地检测人声与停顿…" }, value["completed"].as_u64().unwrap_or(0) as usize, value["total"].as_u64().unwrap_or(0) as usize),
                _ => {},
            }
        }
    }
    let status = job.child.lock().unwrap().take().ok_or("人声检测任务已停止。")?.wait().map_err(|e| e.to_string())?;
    check(job)?;
    if !status.success() { return Err("本地人声检测运行失败，请检查组件。".into()); }
    let result = result.ok_or("本地人声检测未返回结果。")?;
    validate_vad(&result)?;
    check(job)?;
    let current = fs::metadata(&source).map_err(|e| e.to_string())?;
    if current.len() != metadata.len() || current.modified().ok() != metadata.modified().ok() { return Err("分析期间参考视频发生变化，请重新分析。".into()); }
    // A cache write failure must not discard a successfully computed result.
    if let Ok(bytes) = serde_json::to_vec(&result) { let _ = fs::write(cache_path, bytes); }
    Ok(result)
}
#[tauri::command]
pub async fn detect_learning_video_speech(app: AppHandle, input: Input) -> Result<VadResult, String> {
    if input.job_id.is_empty() || input.job_id.len() > 100 || !input.job_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') { return Err("任务编号无效。".into()); }
    let job = Arc::new(Job::default());
    {
        let mut running = jobs().lock().unwrap();
        if running.contains_key(&input.job_id) { return Err("此任务正在运行。".into()); }
        if early_cancellations().lock().unwrap().remove(&input.job_id).is_some() { return Err("已停止本地人声检测。".into()); }
        running.insert(input.job_id.clone(), job.clone());
    }
    let id = input.job_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let result = detect_vad(&app, &input, &job);
        cleanup_job(&job);
        result
    }).await.map_err(|e| e.to_string());
    jobs().lock().unwrap().remove(&id);
    result?
}
#[tauri::command]
pub async fn detect_learning_video_clips(app: AppHandle, input: Input) -> Result<ResultData, String> { execute(app, input, false).await }
#[tauri::command]
pub async fn render_learning_video_clips(app: AppHandle, input: Input) -> Result<ResultData, String> { execute(app, input, true).await }
#[tauri::command]
pub fn cancel_learning_video_clips(job_id: String) -> Result<(), String> {
    let jobs = jobs().lock().unwrap();
    if let Some(job) = jobs.get(&job_id) { job.stopped.store(true, Ordering::Relaxed); if let Some(child) = job.child.lock().unwrap().as_mut() { stop_child(child); } }
    else if !job_id.is_empty() && job_id.len() <= 100 && job_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        // IPC cancellation may reach Rust before the command registers its job.
        let mut pending = early_cancellations().lock().unwrap();
        pending.retain(|_, created| created.elapsed() < Duration::from_secs(60));
        if pending.len() < 512 { pending.insert(job_id, std::time::Instant::now()); }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn vad_results_reject_inconsistent_probabilities_and_timestamps() {
        let valid = VadResult { audio_present: true, duration: 0.32, step: 0.032, probabilities: vec![0.8; 10], speech: vec![VadSpeech { start: 0., end: 0.32 }], detector: "test".into() };
        assert!(validate_vad(&valid).is_ok());
        let mut invalid = valid.clone(); invalid.probabilities[0] = f64::NAN;
        assert!(validate_vad(&invalid).is_err());
        let mut invalid = valid.clone(); invalid.speech[0].end = 1.;
        assert!(validate_vad(&invalid).is_err());
        let mut invalid = valid.clone(); invalid.probabilities.clear();
        assert!(validate_vad(&invalid).is_err());
        let mut invalid = valid.clone(); invalid.audio_present = false;
        assert!(validate_vad(&invalid).is_err());
        let mut absent = valid; absent.audio_present = false; absent.duration = 0.; absent.probabilities.clear(); absent.speech.clear();
        assert!(validate_vad(&absent).is_ok());
    }

    #[test]
    fn cancelling_vad_stops_python_and_cleans_scratch_directory() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let directory = std::env::temp_dir().join(format!("aidy-vad-cancel-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("audio.pcm"), [0u8; 100]).unwrap();
        let runtime = root.join("binaries/transnetv2");
        let mut child = hidden_media_command(&runtime.join("python/python.exe"))
            .arg(runtime.join("detect_vad.py")).arg("--ffmpeg").arg(root.join("binaries/ffmpeg.exe"))
            .arg("--source").arg(root.join("../tests/fixtures/vad-zh.flac")).arg("--work-directory").arg(&directory)
            .env("PYTHONDONTWRITEBYTECODE", "1").stdout(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap();
        let output = child.stdout.take().unwrap();
        let job = Arc::new(Job::default());
        *job.child.lock().unwrap() = Some(child);
        *job.scratch_directory.lock().unwrap() = Some(directory.clone());
        let id = format!("vad-cancel-test-{}", std::process::id());
        jobs().lock().unwrap().insert(id.clone(), job.clone());
        let mut first_line = String::new();
        BufReader::new(output).read_line(&mut first_line).unwrap();
        assert!(first_line.contains("decode"));
        cancel_learning_video_clips(id.clone()).unwrap();
        assert!(check(&job).is_err());
        cleanup_job(&job);
        jobs().lock().unwrap().remove(&id);
        assert!(job.child.lock().unwrap().is_none());
        assert!(!directory.exists());
    }

    #[test]
    fn ranges_reject_overlap_and_allow_explicit_exclusions() {
        let range = |start, end| Range { index: 1, start, end, confidence: None };
        assert!(validate_ranges(&[range(0., 1.), range(1., 2.)], 2.).is_ok());
        assert!(validate_ranges(&[range(0., 1.), range(1.5, 2.)], 2.).is_ok());
        assert!(validate_ranges(&[range(0., 1.1), range(1., 2.)], 2.).is_err());
        assert!(validate_ranges(&[range(f64::NAN, 1.)], 2.).is_err());
        assert!(validate_ranges(&[range(0., 2.5)], 2.).is_err());
    }

    #[test]
    fn variable_frame_rate_cuts_preserve_every_frame_once() {
        let ffmpeg = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let directory = std::env::temp_dir().join(format!("aidy-clips-vfr-test-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let video = directory.join("vfr.mp4");
        let output = hidden_media_command(&ffmpeg).args(["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x90:r=24:d=2", "-vf", "select='if(lt(n,24),1,not(mod(n,2)))'", "-fps_mode", "vfr", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-y"]).arg(&video).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let decode = |path: &Path| {
            let output = hidden_media_command(&ffmpeg).args(["-v", "error", "-i"]).arg(path).args(["-map", "0:v:0", "-pix_fmt", "gray", "-fps_mode", "passthrough", "-f", "rawvideo", "-"]).output().unwrap();
            assert!(output.status.success());
            output.stdout
        };
        let original = decode(&video);
        assert_eq!(original.len(), 160 * 90 * 36);
        let mut joined = Vec::new();
        for (index, (start, end, frames)) in [(0., 1., 24), (1., 1.5, 6), (1.5, 2., 6)].into_iter().enumerate() {
            let output = directory.join(format!("shot-{index}.mp4"));
            cut(&ffmpeg, &video, &output, &Range { index, start, end, confidence: None }, &Job::default()).unwrap();
            let decoded = decode(&output);
            assert_eq!(decoded.len(), 160 * 90 * frames, "VFR shot {index} frame count");
            joined.extend(decoded);
        }
        assert_eq!(joined.len(), original.len());
        for (index, (actual, expected)) in joined.chunks(160 * 90).zip(original.chunks(160 * 90)).enumerate() {
            let error: f64 = actual.iter().zip(expected).map(|(a, b)| (*a as f64 - *b as f64).abs()).sum::<f64>() / actual.len() as f64;
            assert!(error < 3., "VFR frame {index} changed or moved: {error}");
        }
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn transnet_detects_real_cuts_and_ffmpeg_keeps_exact_frames_and_audio() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let ffmpeg = root.join("binaries/ffmpeg.exe");
        let runtime = root.join("binaries/transnetv2");
        let directory = std::env::temp_dir().join(format!("aidy-clips-test-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let video = directory.join("original.mp4");
        let output = hidden_media_command(&ffmpeg).args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=160x90:r=24:d=1", "-f", "lavfi", "-i", "color=white:s=160x90:r=24:d=1", "-f", "lavfi", "-i", "testsrc=s=160x90:r=24:d=1", "-f", "lavfi", "-i", "sine=frequency=800:sample_rate=48000:duration=3", "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]", "-map", "[v]", "-map", "3:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-y"]).arg(&video).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let detection = hidden_media_command(&runtime.join("python/python.exe")).arg(runtime.join("detect.py")).arg("--ffmpeg").arg(&ffmpeg).arg("--source").arg(&video).env("PYTHONDONTWRITEBYTECODE", "1").output().unwrap();
        assert!(detection.status.success(), "{} {}", String::from_utf8_lossy(&detection.stderr), String::from_utf8_lossy(&detection.stdout));
        let result: serde_json::Value = String::from_utf8_lossy(&detection.stdout).lines().filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok()).find(|value| value["stage"] == "result").unwrap();
        assert_eq!(result["frameCount"], 72);
        let boundaries = result["boundaries"].as_array().unwrap();
        assert_eq!(boundaries.len(), 2, "{result}");
        assert!((boundaries[0]["time"].as_f64().unwrap() - 1.).abs() < 0.00001);
        assert!((boundaries[1]["time"].as_f64().unwrap() - 2.).abs() < 0.00001);
        let job = Job::default();
        let clip = directory.join("middle.mp4");
        cut(&ffmpeg, &video, &clip, &Range { index: 2, start: 1., end: 2., confidence: None }, &job).unwrap();
        let raw = hidden_media_command(&ffmpeg).args(["-v", "error", "-i"]).arg(&clip).args(["-map", "0:v:0", "-pix_fmt", "gray", "-f", "rawvideo", "-"]).output().unwrap();
        assert!(raw.status.success());
        assert_eq!(raw.stdout.len(), 160 * 90 * 24, "middle shot must contain exactly 24 frames");
        assert!(raw.stdout.iter().all(|value| *value > 240), "no preceding/following shot may bleed into the white clip");
        let audio = hidden_media_command(&ffmpeg).args(["-v", "error", "-i"]).arg(&clip).args(["-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "s16le", "-"]).output().unwrap();
        assert!(audio.status.success());
        assert!((audio.stdout.len() as i64 - 96000).abs() < 4096, "audio duration must match one second");
        assert!(audio.stdout.iter().any(|value| *value > 0));
        job.stopped.store(true, Ordering::Relaxed);
        assert!(cut(&ffmpeg, &video, &directory.join("cancelled.mp4"), &Range { index: 1, start: 0., end: 1., confidence: None }, &job).is_err());
        assert!(!directory.join("cancelled.mp4").exists());
        fs::remove_dir_all(directory).unwrap();
    }
}
