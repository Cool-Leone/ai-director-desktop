use super::{bundled_ffmpeg, hidden_media_command, read_project_index, NEXT_GENERATED_IMAGE_ID};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::Ordering,
};
use tauri::{AppHandle, Manager};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    start: f64,
    end: f64,
    speed: f64,
    volume_db: f64,
    fade_in: f64,
    fade_out: f64,
    rotation: u16,
    flip: bool,
    crop: Crop,
}
#[derive(Clone, Deserialize)]
struct Crop {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveInput {
    project_id: String,
    path: String,
    kind: String,
    copy_id: String,
    settings: Settings,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedMedia {
    id: String,
    path: String,
    byte_size: u64,
}

fn validate(settings: &Settings) -> Result<(), String> {
    let c = &settings.crop;
    if ![
        settings.start,
        settings.end,
        settings.speed,
        settings.volume_db,
        settings.fade_in,
        settings.fade_out,
        c.x,
        c.y,
        c.width,
        c.height,
    ]
    .iter()
    .all(|value| value.is_finite())
        || settings.start < 0.0
        || settings.end - settings.start < 0.05
        || !(0.25..=4.0).contains(&settings.speed)
        || !(-60.0..=12.0).contains(&settings.volume_db)
        || settings.fade_in < 0.0
        || settings.fade_out < 0.0
        || settings.fade_in + settings.fade_out
            > (settings.end - settings.start) / settings.speed + 0.00001
        || ![0, 90, 180, 270].contains(&settings.rotation)
        || c.x < 0.0
        || c.y < 0.0
        || c.width <= 0.0
        || c.height <= 0.0
        || c.x + c.width > 1.00001
        || c.y + c.height > 1.00001
    {
        return Err("素材编辑参数无效，请检查截取、速度、音量和裁切范围。".into());
    }
    Ok(())
}
fn audio_filter(settings: &Settings) -> String {
    let mut speed = settings.speed;
    let mut filters = vec!["asetpts=PTS-STARTPTS".to_owned()];
    while speed < 0.5 {
        filters.push("atempo=0.5".into());
        speed /= 0.5;
    }
    while speed > 2.0 {
        filters.push("atempo=2".into());
        speed /= 2.0;
    }
    filters.push(format!("atempo={speed:.8}"));
    filters.push(format!("volume={:.6}dB", settings.volume_db));
    if settings.fade_in > 0.0 {
        filters.push(format!("afade=t=in:st=0:d={:.6}", settings.fade_in));
    }
    if settings.fade_out > 0.0 {
        filters.push(format!(
            "afade=t=out:st={:.6}:d={:.6}",
            (settings.end - settings.start) / settings.speed - settings.fade_out,
            settings.fade_out
        ));
    }
    filters.join(",")
}
fn video_filter(settings: &Settings) -> String {
    let c = &settings.crop;
    let mut filters = vec![format!("setpts=(PTS-STARTPTS)/{:.8}", settings.speed)];
    filters.push(format!("crop=w='max(2,trunc(iw*{:.8}/2)*2)':h='max(2,trunc(ih*{:.8}/2)*2)':x='trunc(iw*{:.8}/2)*2':y='trunc(ih*{:.8}/2)*2'",c.width,c.height,c.x,c.y));
    match settings.rotation {
        90 => filters.push("transpose=1".into()),
        180 => filters.extend(["hflip".into(), "vflip".into()]),
        270 => filters.push("transpose=2".into()),
        _ => {}
    }
    if settings.flip {
        filters.push("hflip".into());
    }
    filters.push("setsar=1".into());
    filters.join(",")
}
fn render_file(
    ffmpeg: &Path,
    source: &Path,
    output: &Path,
    kind: &str,
    settings: &Settings,
) -> Result<(), String> {
    validate(settings)?;
    let mut command = hidden_media_command(ffmpeg);
    command
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-y",
            "-ss",
            &format!("{:.6}", settings.start),
        ])
        .arg("-t")
        .arg(format!("{:.6}", settings.end - settings.start))
        .arg("-i")
        .arg(source);
    if kind == "video" {
        command.args([
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-vf",
            &video_filter(settings),
            "-af",
            &audio_filter(settings),
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
        ]);
    } else if kind == "audio" {
        command.args([
            "-map",
            "0:a:0",
            "-vn",
            "-af",
            &audio_filter(settings),
            "-c:a",
            "pcm_s16le",
        ]);
    } else {
        return Err("仅支持音频和视频编辑。".into());
    }
    let result = command
        .arg("-t")
        .arg(format!(
            "{:.6}",
            (settings.end - settings.start) / settings.speed
        ))
        .arg(output)
        .output()
        .map_err(|error| format!("无法启动素材保存：{error}"))?;
    if !result.status.success() {
        let _ = fs::remove_file(output);
        return Err(format!(
            "素材保存失败：{}",
            String::from_utf8_lossy(&result.stderr)
        ));
    }
    if fs::metadata(output)
        .map_err(|error| error.to_string())?
        .len()
        == 0
    {
        let _ = fs::remove_file(output);
        return Err("编辑结果为空。".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn save_media_edit(app: AppHandle, input: SaveInput) -> Result<SavedMedia, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !input.copy_id.starts_with("media-edit-")
            || input.copy_id.len() > 100
            || !input
                .copy_id
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
        {
            return Err("素材副本标识无效。".into());
        }
        validate(&input.settings)?;
        let projects = read_project_index(&app)?;
        let project = projects
            .iter()
            .find(|project| project.id == input.project_id)
            .ok_or("未找到项目。")?;
        let source =
            fs::canonicalize(&input.path).map_err(|error| format!("无法读取原始素材：{error}"))?;
        if !source.is_file() {
            return Err("原始素材不是文件。".into());
        }
        let directory =
            PathBuf::from(&project.path)
                .join("assets")
                .join(if input.kind == "audio" {
                    "audio"
                } else {
                    "videos"
                });
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        app.asset_protocol_scope()
            .allow_directory(&directory, true)
            .map_err(|error| error.to_string())?;
        // Use a fresh file for each revision so a playing WebView never locks the next save.
        let name = format!(
            "{}-{}-{}",
            input.copy_id,
            chrono::Utc::now().timestamp_millis(),
            NEXT_GENERATED_IMAGE_ID.fetch_add(1, Ordering::Relaxed)
        );
        let output = directory.join(format!(
            "{name}.{}",
            if input.kind == "audio" { "wav" } else { "mp4" }
        ));
        render_file(
            &bundled_ffmpeg(&app)?,
            &source,
            &output,
            &input.kind,
            &input.settings,
        )?;
        Ok(SavedMedia {
            id: input.copy_id,
            byte_size: fs::metadata(&output)
                .map_err(|error| error.to_string())?
                .len(),
            path: output.to_string_lossy().into_owned(),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_audio_waveform(app: AppHandle, path: String) -> Result<Vec<f32>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let output = hidden_media_command(&bundled_ffmpeg(&app)?)
            .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-i"])
            .arg(path)
            .args([
                "-map",
                "0:a:0",
                "-vn",
                "-af",
                "aformat=channel_layouts=mono,aeval=abs(val(0))",
                "-ac",
                "1",
                "-ar",
                "200",
                "-f",
                "s16le",
                "pipe:1",
            ])
            .output()
            .map_err(|error| error.to_string())?;
        if !output.status.success() {
            return Err(format!(
                "无法读取音频波形：{}",
                String::from_utf8_lossy(&output.stderr)
            ));
        }
        let samples = output.stdout.len() / 2;
        if samples == 0 {
            return Ok(vec![]);
        }
        let chunk = samples.div_ceil(256).max(1);
        Ok(output
            .stdout
            .chunks(chunk * 2)
            .map(|bytes| {
                bytes
                    .chunks_exact(2)
                    .map(|sample| {
                        (i16::from_le_bytes([sample[0], sample[1]]) as f32 / 32768.0).abs()
                    })
                    .fold(0.0_f32, f32::max)
            })
            .collect())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractAudioInput {
    project_id: String,
    path: String,
    source_start: f64,
    source_duration: f64,
    duration: f64,
    reverse: bool,
}

#[tauri::command]
pub async fn extract_edit_clip_audio(
    app: AppHandle,
    input: ExtractAudioInput,
) -> Result<SavedMedia, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if ![input.source_start, input.source_duration, input.duration]
            .iter()
            .all(|v| v.is_finite())
            || input.source_start < 0.0
            || input.source_duration <= 0.0
            || input.duration <= 0.0
        {
            return Err("音频分离区间无效。".into());
        }
        let projects = read_project_index(&app)?;
        let project = projects
            .iter()
            .find(|p| p.id == input.project_id)
            .ok_or("未找到项目。")?;
        let source = fs::canonicalize(&input.path).map_err(|e| e.to_string())?;
        let directory = PathBuf::from(&project.path).join("assets").join("audio");
        fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        let id = format!(
            "detached-audio-{}-{}",
            chrono::Utc::now().timestamp_millis(),
            NEXT_GENERATED_IMAGE_ID.fetch_add(1, Ordering::Relaxed)
        );
        let output = directory.join(format!("{id}.wav"));
        render_extracted_audio(&bundled_ffmpeg(&app)?, &source, &output, &input)?;
        app.asset_protocol_scope()
            .allow_file(&output)
            .map_err(|e| e.to_string())?;
        Ok(SavedMedia {
            id,
            path: output.to_string_lossy().into_owned(),
            byte_size: fs::metadata(output).map_err(|e| e.to_string())?.len(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn render_extracted_audio(
    ffmpeg: &Path,
    source: &Path,
    output: &Path,
    input: &ExtractAudioInput,
) -> Result<(), String> {
    let settings = Settings {
        start: 0.0,
        end: input.source_duration,
        speed: input.source_duration / input.duration,
        volume_db: 0.0,
        fade_in: 0.0,
        fade_out: 0.0,
        rotation: 0,
        flip: false,
        crop: Crop {
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
        },
    };
    let filter = format!(
        "{}{},apad",
        if input.reverse { "areverse," } else { "" },
        audio_filter(&settings)
    );
    let result = hidden_media_command(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-ss",
            &input.source_start.to_string(),
            "-t",
            &input.source_duration.to_string(),
            "-i",
        ])
        .arg(source)
        .args([
            "-map",
            "0:a:0",
            "-vn",
            "-af",
            &filter,
            "-t",
            &input.duration.to_string(),
            "-c:a",
            "pcm_s16le",
        ])
        .arg(&output)
        .output()
        .map_err(|e| e.to_string())?;
    if !result.status.success() {
        let _ = fs::remove_file(&output);
        return Err(format!(
            "分离音频失败：{}",
            String::from_utf8_lossy(&result.stderr)
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn defaults() -> Settings {
        Settings {
            start: 0.5,
            end: 1.5,
            speed: 2.0,
            volume_db: -6.0,
            fade_in: 0.1,
            fade_out: 0.1,
            rotation: 90,
            flip: true,
            crop: Crop {
                x: 0.0,
                y: 0.0,
                width: 0.5,
                height: 1.0,
            },
        }
    }
    #[test]
    fn rejects_invalid_edit_ranges() {
        let mut s = defaults();
        s.crop.x = 0.75;
        assert!(validate(&s).is_err());
        s = defaults();
        s.fade_in = 2.0;
        assert!(validate(&s).is_err());
    }
    #[test]
    fn renders_video_and_audio_copies_without_changing_source() {
        let ffmpeg = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let dir = std::env::temp_dir().join(format!(
            "aidy-media-edit-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_millis()
        ));
        fs::create_dir_all(&dir).unwrap();
        let source = dir.join("source.mp4");
        let video = dir.join("copy.mp4");
        let audio = dir.join("copy.wav");
        let result = hidden_media_command(&ffmpeg)
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=160x120:rate=20:duration=2",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=2",
                "-c:v",
                "libx264",
                "-c:a",
                "aac",
                "-shortest",
            ])
            .arg(&source)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let before = fs::read(&source).unwrap();
        render_file(&ffmpeg, &source, &video, "video", &defaults()).unwrap();
        render_file(&ffmpeg, &source, &audio, "audio", &defaults()).unwrap();
        // Extraction bakes the selected range, speed and reverse into an independent file.
        for (index, reverse) in [false, true].iter().enumerate() {
            let extracted = dir.join(format!("extracted-{index}.wav"));
            render_extracted_audio(
                &ffmpeg,
                &source,
                &extracted,
                &ExtractAudioInput {
                    project_id: String::new(),
                    path: String::new(),
                    source_start: 0.5,
                    source_duration: 1.0,
                    duration: 0.5,
                    reverse: *reverse,
                },
            )
            .unwrap();
            let decoded = hidden_media_command(&ffmpeg)
                .args(["-v", "error", "-i"])
                .arg(extracted)
                .args(["-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"])
                .output()
                .unwrap();
            assert!(decoded.status.success());
            assert_eq!(decoded.stdout.len(), 8000);
            assert!(decoded
                .stdout
                .chunks_exact(2)
                .any(|b| i16::from_le_bytes([b[0], b[1]]).unsigned_abs() > 100));
        }
        assert_eq!(before, fs::read(&source).unwrap());
        let probe = hidden_media_command(&ffmpeg)
            .args(["-hide_banner", "-i"])
            .arg(&video)
            .output()
            .unwrap();
        let details = String::from_utf8_lossy(&probe.stderr);
        assert!(details.contains("120x80"), "{details}");
        assert!(details.contains("00:00:00.50"), "{details}");
        let pcm = hidden_media_command(&ffmpeg)
            .args(["-v", "error", "-i"])
            .arg(&audio)
            .args(["-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"])
            .output()
            .unwrap();
        assert!(pcm.status.success());
        assert!(
            (7200..=8400).contains(&pcm.stdout.len()),
            "{}",
            pcm.stdout.len()
        );
        let peak = pcm
            .stdout
            .chunks_exact(2)
            .map(|b| i16::from_le_bytes([b[0], b[1]]).unsigned_abs())
            .max()
            .unwrap();
        assert!(peak < 3000, "{peak}");
        let silent = dir.join("silent.mp4");
        let silent_copy = dir.join("silent-copy.mp4");
        let stripped = hidden_media_command(&ffmpeg)
            .args(["-v", "error", "-i"])
            .arg(&source)
            .args(["-an", "-c:v", "copy"])
            .arg(&silent)
            .output()
            .unwrap();
        assert!(stripped.status.success());
        render_file(&ffmpeg, &silent, &silent_copy, "video", &defaults()).unwrap();
        let waveform = hidden_media_command(&ffmpeg)
            .args(["-v", "error", "-i"])
            .arg(&source)
            .args([
                "-vn",
                "-af",
                "aformat=channel_layouts=mono,aeval=abs(val(0))",
                "-ar",
                "200",
                "-f",
                "s16le",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(waveform.status.success());
        assert!(waveform
            .stdout
            .chunks_exact(2)
            .any(|b| i16::from_le_bytes([b[0], b[1]]) > 100));
        fs::remove_dir_all(&dir).unwrap();
    }
}
