use super::*;

fn input(format: &str) -> EditExportInput {
    serde_json::from_value(serde_json::json!({
        "projectId": "test", "outputPath": "", "outputFormat": format,
        "width": 160, "height": 90, "frameRate": 24, "duration": 1.2,
        "audioBitrate": "192k"
    }))
    .unwrap()
}

fn decode(ffmpeg: &Path, path: &Path) -> Vec<f32> {
    let result = hidden_media_command(ffmpeg)
        .args(["-v", "error", "-i"])
        .arg(path)
        .args(["-f", "f32le", "-ac", "1", "-ar", "48000", "pipe:1"])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    result
        .stdout
        .chunks_exact(4)
        .map(|sample| f32::from_le_bytes(sample.try_into().unwrap()))
        .collect()
}

fn rms(samples: &[f32], start: f64, end: f64) -> f32 {
    let values = &samples[(start * 48000.0) as usize..(end * 48000.0) as usize];
    (values.iter().map(|v| v * v).sum::<f32>() / values.len() as f32).sqrt()
}

#[test]
fn silent_video_audio_does_not_change_music_volume() {
    let ffmpeg = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
    let directory = std::env::temp_dir().join(format!(
        "aidy-audio-level-{}",
        Utc::now().timestamp_nanos_opt().unwrap()
    ));
    fs::create_dir_all(&directory).unwrap();
    let music = directory.join("music.wav");
    let silent_video = directory.join("silent-video.mkv");
    let result = hidden_media_command(&ffmpeg)
        .args([
            "-v", "error", "-f", "lavfi", "-i", "sine=frequency=1000:duration=1.2:sample_rate=48000",
            "-y",
        ])
        .arg(&music)
        .output()
        .unwrap();
    assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    let result = hidden_media_command(&ffmpeg)
        .args([
            "-v", "error", "-f", "lavfi", "-i", "color=black:s=160x90:r=24:d=1.2",
            "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=1.2", "-c:v", "libx264", "-c:a", "pcm_s16le", "-y",
        ])
        .arg(&silent_video)
        .output()
        .unwrap();
    assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    let videos: Vec<EditExportVideoSegment> = [0.0, 0.4]
        .into_iter()
        .map(|start| serde_json::from_value(serde_json::json!({
            "path": silent_video, "kind": "video", "start": start, "duration": 0.4,
            "sourceDuration": 0.4, "track": 0
        })).unwrap())
        .collect();
    let audio: EditExportAudioSegment = serde_json::from_value(serde_json::json!({
        "path": music, "start": 0.0, "duration": 1.2
    })).unwrap();
    let output = directory.join("mix.wav");
    let args = edit_export_arguments(&ffmpeg, &input("wav"), &videos, &[audio]).unwrap();
    let result = hidden_media_command(&ffmpeg).args(args).arg(&output).output().unwrap();
    assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    let original = decode(&ffmpeg, &music);
    let mixed = decode(&ffmpeg, &output);
    for (start, end) in [(0.1, 0.3), (0.5, 0.7), (0.9, 1.1)] {
        let ratio = rms(&mixed, start, end) / rms(&original, start, end);
        assert!((ratio - 1.0).abs() < 0.01, "{start}-{end}: {ratio}");
    }
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn audio_export_encodes_all_formats_with_mixed_sound_and_silent_gaps() {
    let ffmpeg = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
    let directory = std::env::temp_dir().join(format!(
        "aidy-audio-export-{}",
        Utc::now().timestamp_nanos_opt().unwrap()
    ));
    fs::create_dir_all(&directory).unwrap();
    let source = directory.join("source.mkv");
    let result = hidden_media_command(&ffmpeg)
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=red:s=160x90:r=24:d=1",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1:sample_rate=48000",
            "-c:v",
            "libx264",
            "-c:a",
            "pcm_s16le",
            "-y",
        ])
        .arg(&source)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    for format in ["mp3", "m4a", "wav", "mp4"] {
        let input = input(format);
        let video: EditExportVideoSegment = serde_json::from_value(serde_json::json!({
            "path": source, "kind": "video", "start": 0.2, "duration": 0.5,
            "sourceStart": 0.1, "sourceDuration": 0.5, "frameCount": 12, "track": 0,
            "volumeDb": -6.0, "fadeIn": 0.05
        }))
        .unwrap();
        let audio: EditExportAudioSegment = serde_json::from_value(serde_json::json!({
            "path": source, "start": 0.4, "duration": 0.2, "sourceStart": 0.2, "volumeDb": -6.0
        }))
        .unwrap();
        let output = directory.join(format!("mix.{format}"));
        let args = edit_export_arguments(&ffmpeg, &input, &[video], &[audio]).unwrap();
        let result = hidden_media_command(&ffmpeg)
            .args(args)
            .arg(&output)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{format}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        let probe = hidden_media_command(&ffmpeg)
            .args(["-hide_banner", "-i"])
            .arg(&output)
            .output()
            .unwrap();
        let info = String::from_utf8_lossy(&probe.stderr);
        assert!(info.contains("Audio:"), "{info}");
        assert_eq!(info.contains("Video:"), format == "mp4", "{info}");
        let samples = decode(&ffmpeg, &output);
        if format != "mp4" {
            assert!(
                (samples.len() as i64 - 57600).abs() < 2048,
                "{format}: {}",
                samples.len()
            );
            assert!(rms(&samples, 0.9, 1.1) < 0.001, "{format}: trailing gap");
        }
        assert!(rms(&samples, 0.02, 0.15) < 0.001, "{format}: leading gap");
        assert!(rms(&samples, 0.3, 0.5) > 0.01, "{format}: mix missing");
    }
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn audio_export_supports_silence_and_reverse_speed_without_video_frames() {
    let ffmpeg = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
    let directory = std::env::temp_dir().join(format!(
        "aidy-audio-only-{}",
        Utc::now().timestamp_nanos_opt().unwrap()
    ));
    fs::create_dir_all(&directory).unwrap();
    let silent = directory.join("silence.wav");
    let args = edit_export_arguments(&ffmpeg, &input("wav"), &[], &[]).unwrap();
    let result = hidden_media_command(&ffmpeg)
        .args(args)
        .arg(&silent)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(decode(&ffmpeg, &silent).iter().all(|sample| *sample == 0.0));
    let source = directory.join("source.wav");
    let result = hidden_media_command(&ffmpeg)
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=duration=1:sample_rate=48000",
            "-y",
        ])
        .arg(&source)
        .output()
        .unwrap();
    assert!(result.status.success());
    let video: EditExportVideoSegment = serde_json::from_value(serde_json::json!({
        "path": source, "kind": "video", "start": 0.2, "duration": 0.4,
        "sourceDuration": 0.8, "reverse": true, "track": 0,
        "audioKeyframes": [{"time": 0.0, "volumeDb": -12.0}, {"time": 0.35, "volumeDb": 0.0}]
    }))
    .unwrap();
    let args = edit_export_arguments(&ffmpeg, &input("wav"), &[video], &[]).unwrap();
    let output = directory.join("reverse.wav");
    let result = hidden_media_command(&ffmpeg)
        .args(args)
        .arg(&output)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let samples = decode(&ffmpeg, &output);
    assert!(rms(&samples, 0.45, 0.55) > rms(&samples, 0.22, 0.32) * 1.5);
    fs::remove_dir_all(directory).unwrap();
}
