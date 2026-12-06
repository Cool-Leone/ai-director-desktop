use super::{bundled_ffmpeg, hidden_media_command, read_project_index};
use serde::{Deserialize, Serialize};
use std::{fs, hash::{Hash, Hasher}, path::{Path, PathBuf}};
use tauri::{AppHandle, Manager};

const MAX_FRAMES: usize = 240;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shot { index: usize, start: f64, end: f64 }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame { shot: usize, start: f64, end: f64, time: f64, path: String, supplemental: bool }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Extraction { duration: f64, shots: Vec<Shot>, frames: Vec<Frame> }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input { project_id: String, path: String }

#[tauri::command]
pub fn reveal_learning_video(app: AppHandle, input: Input) -> Result<(), String> {
    let (source, _) = project_source(&app, &input.project_id, &input.path)?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        hidden_media_command(Path::new("explorer.exe"))
            .raw_arg(format!("/select,\"{}\"", source.display()))
            .spawn().map_err(|e| format!("无法定位视频文件：{e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    { let _ = source; Err("当前平台暂不支持定位本地视频。".into()) }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureInput { project_id: String, path: String, time: f64 }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryboardCaptureInput { project_id: String, path: String, times: Vec<f64> }

#[tauri::command]
pub async fn capture_learning_storyboard_frames(app: AppHandle, input: StoryboardCaptureInput) -> Result<Extraction, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (source, directory) = project_source(&app, &input.project_id, &input.path)?;
        let ffmpeg = bundled_ffmpeg(&app)?;
        let probe = hidden_media_command(&ffmpeg).args(["-hide_banner", "-nostdin", "-i"]).arg(&source)
            .output().map_err(|e| format!("无法读取视频：{e}"))?;
        let duration = parse_duration(&String::from_utf8_lossy(&probe.stderr))?;
        if input.times.is_empty() || input.times.len() > MAX_FRAMES || input.times.iter().any(|t| !t.is_finite() || *t < 0.0 || *t >= duration)
            || input.times.windows(2).any(|pair| pair[0] >= pair[1]) {
            return Err("分镜截图时间无效、重复或超出视频时长，原表格已保留。".to_owned());
        }
        let mut frames = Vec::new();
        let mut shots = Vec::new();
        for (index, time) in input.times.iter().copied().enumerate() {
            let start = if index == 0 { 0.0 } else { time };
            let end = input.times.get(index + 1).copied().unwrap_or(duration);
            let path = capture_frame(&ffmpeg, &source, &directory, time)?;
            app.asset_protocol_scope().allow_file(&path).map_err(|e| e.to_string())?;
            shots.push(Shot { index: index + 1, start, end });
            frames.push(Frame { shot: index + 1, start, end, time, path: path.to_string_lossy().into_owned(), supplemental: false });
        }
        Ok(Extraction { duration, shots, frames })
    }).await.map_err(|e| format!("分镜截图任务失败：{e}"))?
}

fn project_source(app: &AppHandle, project_id: &str, path: &str) -> Result<(PathBuf, PathBuf), String> {
    let projects = read_project_index(app)?;
    let project = projects.iter().find(|p| p.id == project_id).ok_or("未找到当前项目。")?;
    let root = fs::canonicalize(&project.path).map_err(|e| e.to_string())?;
    let source = fs::canonicalize(path).map_err(|e| format!("无法读取参考视频：{e}"))?;
    if !source.is_file() || !source.starts_with(&root) {
        return Err("请先将参考视频导入当前项目。".to_owned());
    }
    let directory = root.join("assets").join("learning-shots");
    fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    let directory = fs::canonicalize(directory).map_err(|e| e.to_string())?;
    if !directory.starts_with(&root) { return Err("分镜截图目录不在当前项目中。".to_owned()); }
    Ok((source, directory))
}

pub(crate) fn parse_duration(log: &str) -> Result<f64, String> {
    let duration = log.lines().find_map(|line| {
        let value = line.split_once("Duration: ")?.1.split(',').next()?;
        let parts = value.trim().split(':').map(str::parse::<f64>).collect::<Result<Vec<_>, _>>().ok()?;
        (parts.len() == 3).then(|| parts[0] * 3600.0 + parts[1] * 60.0 + parts[2])
    }).filter(|value| value.is_finite() && *value > 0.0);
    duration.ok_or_else(|| "无法读取视频时长，请重新导入可正常播放的视频。".to_owned())
}

fn shot_ranges(log: &str, duration: f64) -> Vec<Shot> {
    let mut cuts: Vec<f64> = log.lines().filter(|line| line.contains("showinfo")).filter_map(|line| {
        line.split_once("pts_time:")?.1.split_whitespace().next()?.parse::<f64>().ok()
    }).filter(|time| time.is_finite() && *time > 0.0 && *time < duration).collect();
    cuts.sort_by(f64::total_cmp);
    cuts.dedup_by(|a, b| (*a - *b).abs() < 0.001);
    let mut boundaries = vec![0.0];
    boundaries.extend(cuts);
    boundaries.push(duration);
    boundaries.windows(2).enumerate().map(|(index, range)| Shot { index: index + 1, start: range[0], end: range[1] }).collect()
}

fn detect_shots(ffmpeg: &Path, source: &Path) -> Result<(f64, Vec<Shot>), String> {
    let output = hidden_media_command(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-nostats", "-i"]).arg(source)
        .args(["-map", "0:v:0", "-an", "-sn", "-dn", "-vf", "scale=320:-2,setpts=PTS-STARTPTS,select='gt(scene,0.25)',showinfo", "-fps_mode", "passthrough", "-f", "null", "-"])
        .output().map_err(|e| format!("无法检测视频镜头：{e}"))?;
    if !output.status.success() { return Err(format!("视频镜头检测失败：{}", String::from_utf8_lossy(&output.stderr).chars().rev().take(600).collect::<String>().chars().rev().collect::<String>())); }
    let log = String::from_utf8_lossy(&output.stderr);
    let duration = parse_duration(&log)?;
    let shots = shot_ranges(&log, duration);
    if shots.len() > MAX_FRAMES { return Err(format!("检测到 {} 个镜头，超过单次 {} 张截图的上限，请先裁剪视频后再提取。", shots.len(), MAX_FRAMES)); }
    Ok((duration, shots))
}

fn frame_times(shots: &[Shot]) -> Vec<(Shot, f64, bool)> {
    let mut frames = Vec::new();
    // One frame per shot; add up to two more frames for long uninterrupted shots.
    for shot in shots {
        let count = (((shot.end - shot.start) / 10.0).ceil() as usize).clamp(1, 3);
        for index in 0..count {
            let time = shot.start + (shot.end - shot.start) * (index as f64 + 0.5) / count as f64;
            frames.push((shot.clone(), time, index > 0));
        }
    }
    // Keep every shot represented when the optional long-shot samples exceed the limit.
    if frames.len() > MAX_FRAMES {
        return shots.iter().map(|shot| (shot.clone(), (shot.start + shot.end) / 2.0, false)).collect();
    }
    frames
}

fn capture_frame(ffmpeg: &Path, source: &Path, directory: &Path, time: f64) -> Result<PathBuf, String> {
    if !time.is_finite() || time < 0.0 { return Err("截图时间必须是有效的非负秒数。".to_owned()); }
    let metadata = fs::metadata(source).map_err(|e| e.to_string())?;
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    source.hash(&mut hash); metadata.len().hash(&mut hash); metadata.modified().ok().hash(&mut hash); time.to_bits().hash(&mut hash);
    let path = directory.join(format!("{:016x}.jpg", hash.finish()));
    if fs::metadata(&path).map(|m| m.len() > 0).unwrap_or(false) { return Ok(path); }
    let output = hidden_media_command(ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-ss", &format!("{time:.6}"), "-i"]).arg(source)
        .args(["-map", "0:v:0", "-frames:v", "1", "-an", "-sn", "-vf", "scale='min(960,iw)':-2", "-q:v", "3", "-y"]).arg(&path)
        .output().map_err(|e| format!("无法截取镜头画面：{e}"))?;
    if !output.status.success() || !fs::metadata(&path).map(|m| m.len() > 0).unwrap_or(false) {
        let _ = fs::remove_file(&path);
        return Err(format!("无法截取 {time:.3} 秒处的画面，请检查时间是否在视频范围内。"));
    }
    Ok(path)
}

#[tauri::command]
pub async fn extract_learning_video_shots(app: AppHandle, input: Input) -> Result<Extraction, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (source, directory) = project_source(&app, &input.project_id, &input.path)?;
        let ffmpeg = bundled_ffmpeg(&app)?;
        let (duration, shots) = detect_shots(&ffmpeg, &source)?;
        let mut frames = Vec::new();
        for (shot, time, supplemental) in frame_times(&shots) {
            let path = capture_frame(&ffmpeg, &source, &directory, time)?;
            app.asset_protocol_scope().allow_file(&path).map_err(|e| e.to_string())?;
            frames.push(Frame { shot: shot.index, start: shot.start, end: shot.end, time, path: path.to_string_lossy().into_owned(), supplemental });
        }
        Ok(Extraction { duration, shots, frames })
    }).await.map_err(|e| format!("分镜截图任务失败：{e}"))?
}

#[tauri::command]
pub async fn capture_learning_video_frame(app: AppHandle, input: CaptureInput) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (source, directory) = project_source(&app, &input.project_id, &input.path)?;
        let path = capture_frame(&bundled_ffmpeg(&app)?, &source, &directory, input.time)?;
        app.asset_protocol_scope().allow_file(&path).map_err(|e| e.to_string())?;
        Ok(path.to_string_lossy().into_owned())
    }).await.map_err(|e| format!("补截图任务失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cuts_cover_every_shot_including_short_and_final_shots() {
        let log = "[showinfo] pts_time:1.0 x\n[showinfo] pts_time:1.2 x\n[showinfo] pts_time:1.2 x\n[showinfo] pts_time:3.0 x\n[showinfo] pts_time:NaN x";
        let shots = shot_ranges(log, 3.0);
        assert_eq!(shots.len(), 3);
        assert_eq!(shots[0].start, 0.0);
        assert_eq!(shots[1].end, 1.2);
        assert_eq!(shots[2].end, 3.0);
        assert_eq!(shot_ranges("", 2.0).len(), 1);
    }
    #[test]
    fn long_shots_get_extra_samples_without_losing_shot_coverage() {
        let frames = frame_times(&[Shot { index: 1, start: 0.0, end: 1.0 }, Shot { index: 2, start: 1.0, end: 31.0 }]);
        assert_eq!(frames.iter().map(|f| f.1).collect::<Vec<_>>(), vec![0.5, 6.0, 16.0, 26.0]);
        let many = (0..MAX_FRAMES).map(|i| Shot { index: i + 1, start: i as f64 * 30.0, end: (i + 1) as f64 * 30.0 }).collect::<Vec<_>>();
        assert_eq!(frame_times(&many).len(), MAX_FRAMES);
        assert_eq!(parse_duration("  Duration: 01:02:03.45, start: 0"), Ok(3723.45));
    }
    #[test]
    fn ffmpeg_detects_real_cuts_and_captures_each_shot() {
        let ffmpeg = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let dir = std::env::temp_dir().join(format!("learning-shots-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let source = dir.join("cuts.mp4");
        let created = hidden_media_command(&ffmpeg).args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=black:s=160x90:r=10:d=1", "-f", "lavfi", "-i", "color=white:s=160x90:r=10:d=0.2", "-f", "lavfi", "-i", "color=black:s=160x90:r=10:d=1", "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]", "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-y"]).arg(&source).output().unwrap();
        assert!(created.status.success(), "{}", String::from_utf8_lossy(&created.stderr));
        let (duration, shots) = detect_shots(&ffmpeg, &source).unwrap();
        assert!((duration - 2.2).abs() < 0.02);
        assert_eq!(shots.len(), 3, "{shots:?}");
        for (shot, time, _) in frame_times(&shots) {
            assert!(time > shot.start && time < shot.end);
            let frame = capture_frame(&ffmpeg, &source, &dir, time).unwrap();
            assert!(fs::metadata(frame).unwrap().len() > 0);
        }
        let _ = fs::remove_dir_all(dir);
    }
}
