mod image_compression;
mod web_generation;
mod chapter_memory;
mod outline_reply;
mod outline_batches;
use outline_batches::*;
mod generation_output;
use generation_output::Contract;
use chapter_memory::*;
mod media_editing;
mod learning_video;
mod learning_clips;
mod learning_document;
mod chapter_document;
mod learning_video_upload;
mod project_images;
use chrono::Utc;
mod comfyui;
mod doubao_accounts;
mod doubao_browser;
mod doubao_download;
mod doubao_web;
mod gradio;
mod local_unified;
mod volc_audio;
mod speech_to_text;
mod ai_completion_transport;
#[cfg(test)]
mod ai_reply_length_tests;
#[cfg(test)]
mod theme_mind_map_tests;
#[cfg(test)]
mod edit_audio_export_tests;
mod portable_project;
mod project_categories;
mod project_storage;
mod project_text_mirror;
mod dialogue_library;
mod asset_library;
mod prompt_template_files;
mod built_in_prompt_defaults;
mod workflow_prompt_files;
mod custom_prompt_files;
mod request_logs;
mod ai_request_cancel;
mod video_archive;
mod yunying;
mod manju;
use quick_xml::{events::Event, Reader};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use std::{
    hash::{Hash, Hasher},
    sync::Mutex,
    time::UNIX_EPOCH,
};
use tauri::{path::BaseDirectory, AppHandle, Emitter, Manager};

static NEXT_GENERATED_IMAGE_ID: AtomicU64 = AtomicU64::new(0);
static EDIT_PREVIEW_RENDER_LOCK: Mutex<()> = Mutex::new(());
static PROJECT_STORAGE_LOCK: Mutex<()> = Mutex::new(());
const MAX_REFERENCE_IMAGES: usize = 50;

/// 判断 URL 是否为可公开访问的 http(s) 图片地址；云映参考图上传复用此校验。
pub(crate) fn public_image_url(value: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(value.trim()) else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    match host.trim_matches(['[', ']']).parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(address)) => {
            !address.is_private()
                && !address.is_loopback()
                && !address.is_link_local()
                && !address.is_broadcast()
                && !address.is_unspecified()
                && !address.is_multicast()
        }
        Ok(std::net::IpAddr::V6(address)) => address.to_ipv4_mapped().map_or(
            !address.is_loopback()
                && !address.is_unique_local()
                && !address.is_unicast_link_local()
                && !address.is_unspecified()
                && !address.is_multicast(),
            |v4| public_image_url(&format!("https://{v4}/")),
        ),
        Err(_) => host != "localhost" && !host.ends_with(".localhost") && !host.ends_with(".local"),
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Project {
    #[serde(default)]
    creation_category: String,
    id: String,
    name: String,
    ratio: String,
    resolution: String,
    created_at: String,
    updated_at: String,
    path: String,
    state: String,
    format: String,
    duration: String,
    color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cover_path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewProjectInput {
    name: String,
    #[serde(default = "default_creation_category")]
    creation_category: String,
    ratio: String,
    resolution: String,
    save_folder: Option<String>,
}

fn default_creation_category() -> String {
    "故事表达".to_owned()
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct OutlineNode {
    id: String,
    title: String,
    description: String,
    #[serde(default)]
    chapter_function: String,
    #[serde(default)]
    plot_progress: String,
    #[serde(default)]
    keywords: String,
    #[serde(default)]
    content: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    summary_content_hash: String,
    #[serde(default)]
    summary_pending: bool,
    #[serde(default)]
    script: String,
    #[serde(default)]
    visual_prompt: String,
    #[serde(default)]
    detail_outline: String,
    #[serde(default)]
    detail_outline_source: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", from = "StoredStoryTheme")]
struct StoryTheme {
    core_idea: String,
    genre: String,
    chapter_count: u32,
    min_chapter_content_word_count: u32,
    max_chapter_content_word_count: u32,
    guide: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredStoryTheme {
    core_idea: String,
    genre: String,
    chapter_count: u32,
    #[serde(default)]
    min_chapter_content_word_count: Option<u32>,
    #[serde(default)]
    max_chapter_content_word_count: Option<u32>,
    #[serde(default, alias = "wordsPerChapter")]
    chapter_content_word_count: Option<u32>,
    guide: String,
}

impl From<StoredStoryTheme> for StoryTheme {
    fn from(stored: StoredStoryTheme) -> Self {
        let legacy_count = stored.chapter_content_word_count.unwrap_or(3000);
        Self {
            core_idea: stored.core_idea,
            genre: stored.genre,
            chapter_count: stored.chapter_count,
            min_chapter_content_word_count: stored
                .min_chapter_content_word_count
                .unwrap_or_else(|| legacy_count.saturating_sub(500).max(1)),
            max_chapter_content_word_count: stored
                .max_chapter_content_word_count
                .unwrap_or_else(|| legacy_count.saturating_add(500).min(100_000)),
            guide: stored.guide,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectContent {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    creation_category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    work_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    category_drafts: Option<serde_json::Value>,
    #[serde(default)]
    theme: String,
    #[serde(default)]
    framework: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    framework_sections: Option<HashMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    framework_agent_service_id: Option<String>,
    #[serde(default)]
    chapter_outline: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    story_theme: Option<StoryTheme>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    theme_mind_map: Option<serde_json::Value>,
    outline: Vec<OutlineNode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    outline_batch_state: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ai_chat: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    media_library: Option<serde_json::Value>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiConfig {
    base_url: String,
    api_key: String,
    model: String,
    #[serde(default = "default_ai_max_tokens")]
    max_tokens: u32,
    #[serde(default)]
    local_unified: bool,
    #[serde(default)]
    structured_output: generation_output::StructuredOutput,
    #[serde(skip)]
    response_format: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiFileUploadInput {
    config: AiConfig,
    path: String,
    #[serde(default)]
    compress_learning_video: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AiUploadedFile {
    file_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
struct AiMessage {
    role: String,
    content: serde_json::Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImageAttachment {
    data_url: String,
    byte_size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MediaAttachment {
    data_url: String,
    byte_size: u64,
    mime_type: String,
    format: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DocumentAttachment {
    text: String,
    byte_size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileAttachmentMetadata {
    byte_size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    frame_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bitrate: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    has_audio: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VideoFrameMetadata {
    frame_count: u64,
    frame_rate: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportLocalMediaInput {
    project_id: String,
    #[serde(default)]
    paths: Vec<String>,
    #[serde(default)]
    files: Vec<DroppedLocalMedia>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DroppedLocalMedia {
    name: String,
    data_url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportedLocalMedia {
    path: String,
    original_path: String,
    byte_size: u64,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct EditExportVideoSegment {
    path: String,
    kind: String,
    start: f64,
    duration: f64,
    #[serde(default)]
    frame_count: Option<u64>,
    #[serde(default)]
    source_duration: Option<f64>,
    #[serde(default)]
    source_start_frame: Option<u64>,
    #[serde(default)]
    source_start: f64,
    track: i32,
    #[serde(default)]
    muted: bool,
    #[serde(default)]
    flip_horizontal: bool,
    #[serde(default)]
    flip_vertical: bool,
    #[serde(default)]
    reverse: bool,
    #[serde(default)]
    opacity: Option<f64>,
    #[serde(default)]
    fade_in_color: Option<String>,
    #[serde(default)]
    fade_in_duration: f64,
    #[serde(default)]
    fade_out_color: Option<String>,
    #[serde(default)]
    fade_out_duration: f64,
    #[serde(default)]
    effect_keyframes: Vec<EditExportEffectKeyframe>,
    #[serde(default)]
    transform: EditExportClipTransform,
    #[serde(default)]
    volume_db: f64,
    #[serde(default)]
    fade_in: f64,
    #[serde(default)]
    fade_out: f64,
    #[serde(default)]
    audio_keyframes: Vec<EditExportAudioKeyframe>,
}

#[derive(Debug, Deserialize, Serialize)]
struct EditExportEffectKeyframe {
    time: f64,
    effects: serde_json::Value,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct EditExportClipTransform {
    #[serde(default)]
    fit: Option<String>,
    scale: Option<f64>,
    scale_x: Option<f64>,
    scale_y: Option<f64>,
    position_unit: Option<String>,
    #[serde(default)]
    rotation: f64,
    #[serde(default)]
    x: f64,
    #[serde(default)]
    y: f64,
}

fn edit_export_video_timing(
    start_frame: u64,
    frames: u64,
    duration: f64,
    fps: f64,
    reverse: bool,
) -> String {
    let direction = if reverse { "reverse," } else { "" };
    format!("trim=start_frame={start_frame}:end_frame={},settb=AVTB,{direction}setpts=N*{duration:.6}/({frames}*TB),fps={fps:.6},tpad=stop_mode=clone:stop_duration={duration:.6},trim=duration={duration:.6},", start_frame + frames)
}

fn edit_export_flip_filters(horizontal: bool, vertical: bool) -> String {
    format!(
        "{}{}",
        if horizontal { "hflip," } else { "" },
        if vertical { "vflip," } else { "" }
    )
}

fn edit_export_fade_color(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .filter(|color| *color == "white" || *color == "black")
}

fn edit_export_video_effects(segment: &EditExportVideoSegment) -> String {
    if segment
        .effect_keyframes
        .iter()
        .any(|frame| frame.time.is_finite() && frame.time >= 0.0 && frame.time < segment.duration)
    {
        return edit_export_keyframed_video_effects(segment);
    }
    let mut filters = Vec::new();
    let fade_in = if edit_export_fade_color(&segment.fade_in_color).is_some() {
        segment.fade_in_duration.max(0.0).min(segment.duration)
    } else {
        0.0
    };
    let fade_out = if edit_export_fade_color(&segment.fade_out_color).is_some() {
        segment
            .fade_out_duration
            .max(0.0)
            .min((segment.duration - fade_in).max(0.0))
    } else {
        0.0
    };
    if fade_in > 0.0 {
        filters.push(format!(
            "fade=t=in:st=0:d={fade_in:.6}:color={}",
            edit_export_fade_color(&segment.fade_in_color).unwrap()
        ));
    }
    if fade_out > 0.0 {
        filters.push(format!(
            "fade=t=out:st={:.6}:d={fade_out:.6}:color={}",
            segment.duration - fade_out,
            edit_export_fade_color(&segment.fade_out_color).unwrap()
        ));
    }
    let opacity = segment.opacity.unwrap_or(100.0).clamp(0.0, 100.0) / 100.0;
    if opacity < 1.0 {
        filters.push(format!("format=rgba,colorchannelmixer=aa={opacity:.6}"));
    }
    filters.join(",")
}

fn edit_export_keyframed_video_effects(segment: &EditExportVideoSegment) -> String {
    let mut frames: Vec<&EditExportEffectKeyframe> = segment
        .effect_keyframes
        .iter()
        .filter(|frame| {
            frame.time.is_finite() && frame.time >= 0.0 && frame.time < segment.duration
        })
        .collect();
    frames.sort_by(|left, right| {
        left.time
            .partial_cmp(&right.time)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let numeric = |key: &str, base: f64| {
        let points: Vec<(f64, f64)> = frames
            .iter()
            .filter_map(|frame| {
                frame
                    .effects
                    .get(key)
                    .and_then(|value| value.as_f64())
                    .filter(|value| value.is_finite())
                    .map(|value| (frame.time, value))
            })
            .collect();
        if points.is_empty() {
            return format!("{base:.6}");
        }
        let mut previous = (0.0, base);
        let mut intervals = Vec::new();
        for point in &points {
            if point.0 > previous.0 + 0.000001 {
                intervals.push((
                    point.0,
                    format!(
                        "({:.6}+({:.6}-{:.6})*(T-{:.6})/{:.6})",
                        previous.1,
                        point.1,
                        previous.1,
                        previous.0,
                        point.0 - previous.0
                    ),
                ));
            }
            previous = *point;
        }
        let mut expression = format!("{:.6}", previous.1);
        for (end, value) in intervals.into_iter().rev() {
            expression = format!("if(lt(T,{end:.6}),{value},{expression})");
        }
        expression
    };
    let color = |key: &str, base: &Option<String>| {
        let code = |value: Option<&str>| match value {
            Some("white") => 1,
            Some("black") => 2,
            _ => 0,
        };
        let mut expression = code(base.as_deref()).to_string();
        for frame in &frames {
            if let Some(value) = frame.effects.get(key) {
                expression = format!(
                    "if(gte(T,{:.6}),{},{expression})",
                    frame.time,
                    code(value.as_str())
                );
            }
        }
        expression
    };
    let opacity = numeric("opacity", segment.opacity.unwrap_or(100.0));
    let in_color = color("fadeInColor", &segment.fade_in_color);
    let out_color = color("fadeOutColor", &segment.fade_out_color);
    let in_duration = format!(
        "if(gt({in_color},0),min({:.6},max(0,{})),0)",
        segment.duration,
        numeric("fadeInDuration", segment.fade_in_duration)
    );
    let out_duration = format!(
        "if(gt({out_color},0),min(max(0,{}),{:.6}-({in_duration})),0)",
        numeric("fadeOutDuration", segment.fade_out_duration),
        segment.duration
    );
    let in_amount =
        format!("if(gt({in_duration},0),max(0,min(1,1-T/max(0.000001,{in_duration}))),0)");
    let out_amount = format!("if(gt({out_duration},0),max(0,min(1,(T-({:.6}-{out_duration}))/max(0.000001,{out_duration}))),0)", segment.duration);
    let white_amount = format!("({in_amount})*eq({in_color},1)+({out_amount})*eq({out_color},1)");
    let total_amount = format!("min(1,({in_amount})+({out_amount}))");
    let component = |name: &str| format!("{name}(X,Y)*(1-({total_amount}))+255*({white_amount})");
    format!(
        "format=rgba,geq=r='{}':g='{}':b='{}':a='alpha(X,Y)*max(0,min(1,({opacity})/100))'",
        component("r"),
        component("g"),
        component("b")
    )
}

fn edit_export_clip_geometry(
    transform: &EditExportClipTransform,
    width: u32,
    height: u32,
    canvas_width: u32,
    canvas_height: u32,
) -> (String, String, String) {
    let axis_scale = |value: Option<f64>| {
        value
            .filter(|scale| scale.is_finite())
            .unwrap_or(1.0)
            .clamp(0.25, 4.0)
    };
    let scale_x = axis_scale(transform.scale_x.or(transform.scale));
    let scale_y = axis_scale(transform.scale_y.or(transform.scale));
    let pixel_position = transform.position_unit.as_deref() == Some("px");
    let offset = |position: f64, output_size: u32, canvas_size: u32| {
        if !position.is_finite() {
            return 0.0;
        }
        if pixel_position {
            position.round() * f64::from(output_size)
                / f64::from(if canvas_size > 0 {
                    canvas_size
                } else {
                    output_size
                })
        } else {
            position / 100.0 * f64::from(output_size)
        }
    };
    let offset_x = offset(transform.x, width, canvas_width);
    let offset_y = offset(transform.y, height, canvas_height);
    let rotation = if transform.rotation.is_finite() {
        transform.rotation.round().rem_euclid(360.0)
    } else {
        0.0
    };
    let rotation_filter = match rotation as u32 {
        0 => String::new(),
        90 => ",format=rgba,transpose=clock".to_owned(),
        180 => ",hflip,vflip".to_owned(),
        270 => ",format=rgba,transpose=cclock".to_owned(),
        _ => {
            let radians = rotation * std::f64::consts::PI / 180.0;
            format!(",format=rgba,rotate={radians:.12}:ow='ceil(rotw({radians:.12})-0.000001)':oh='ceil(roth({radians:.12})-0.000001)':c=none")
        }
    };
    let fit = if transform.fit.as_deref() == Some("cover") { "increase" } else { "decrease" };
    (
        format!("scale={width}:{height}:force_original_aspect_ratio={fit},setsar=1,scale=w='max(1,round(iw*{scale_x:.6}))':h='max(1,round(ih*{scale_y:.6}))',setsar=1{rotation_filter}"),
        format!("(main_w-overlay_w)/2+({offset_x:.6})"),
        format!("(main_h-overlay_h)/2+({offset_y:.6})"),
    )
}

#[cfg(test)]
mod edit_export_transform_tests {
    use super::*;

    #[test]
    fn text_overlay_data_url_materializes_to_a_reusable_png() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-text-cache-test-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        let image = image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(
            2,
            2,
            image::Rgba([255, 255, 255, 128]),
        ));
        let mut buffer = std::io::Cursor::new(Vec::new());
        image
            .write_to(&mut buffer, image::ImageFormat::Png)
            .unwrap();
        let bytes = buffer.into_inner();
        let data_url = format!("data:image/png;base64,{}", encode_base64(&bytes));
        let mut first = data_url.clone();
        let mut second = data_url;
        materialize_edit_text_overlay(&mut first, &directory).unwrap();
        materialize_edit_text_overlay(&mut second, &directory).unwrap();
        assert_eq!(first, second);
        assert_eq!(fs::read(&first).unwrap(), bytes);
        let _ = fs::remove_file(&first);
        let _ = fs::remove_dir(&directory);
    }

    #[test]
    fn ffmpeg_text_overlay_keeps_the_video_visible_around_letters() {
        let executable = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let directory = std::env::temp_dir().join(format!(
            "aidy-text-overlay-test-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("text.png");
        let mut overlay = image::RgbaImage::from_pixel(16, 16, image::Rgba([0, 0, 0, 0]));
        for y in 6..10 {
            for x in 6..10 {
                overlay.put_pixel(x, y, image::Rgba([255, 255, 255, 255]));
            }
        }
        overlay.save(&path).unwrap();
        let filter = "[0:v]setpts=PTS-STARTPTS[base];[1:v]scale=16:16:force_original_aspect_ratio=decrease,setsar=1,setpts=PTS-STARTPTS[media];color=c=black@0.0:s=16x16:r=10:d=1,format=rgba[background];[background][media]overlay=format=auto:shortest=1:eof_action=pass:repeatlast=0[clip];[base][clip]overlay=format=auto:shortest=0:eof_action=pass:repeatlast=0,format=rgb24[out]";
        let output = hidden_media_command(&executable)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=16x16:r=10:d=1",
                "-loop",
                "1",
                "-framerate",
                "10",
                "-t",
                "1",
                "-i",
            ])
            .arg(&path)
            .args([
                "-filter_complex",
                filter,
                "-map",
                "[out]",
                "-frames:v",
                "1",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        let _ = fs::remove_file(&path);
        let _ = fs::remove_dir(&directory);
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let pixel = |x: usize, y: usize| &output.stdout[(y * 16 + x) * 3..(y * 16 + x) * 3 + 3];
        assert!(pixel(0, 0)[0] > 150 && pixel(0, 0)[1] < 50);
        assert!(pixel(7, 7).iter().all(|channel| *channel > 200));
    }

    #[test]
    fn ffmpeg_video_effects_composite_white_black_and_opacity() {
        let executable = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        for kind in ["video", "image"] {
            let segment: EditExportVideoSegment = serde_json::from_str(&format!(r#"{{"path":"test","kind":"{kind}","start":0,"duration":1,"track":0,"opacity":50,"fadeInColor":"white","fadeInDuration":0.3,"fadeOutColor":"black","fadeOutDuration":0.3}}"#)).unwrap();
            let effects = edit_export_video_effects(&segment);
            let filter = format!("[1:v]setpts=PTS-STARTPTS,{effects}[treated];[0:v][treated]overlay=format=auto:shortest=1,format=rgb24[out]");
            let output = hidden_media_command(&executable)
                .args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-nostdin",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=blue:s=16x16:r=10:d=1",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=red:s=16x16:r=10:d=1",
                    "-filter_complex",
                    &filter,
                    "-map",
                    "[out]",
                    "-frames:v",
                    "10",
                    "-pix_fmt",
                    "rgb24",
                    "-f",
                    "rawvideo",
                    "pipe:1",
                ])
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            let pixel = |frame: usize| &output.stdout[frame * 16 * 16 * 3..frame * 16 * 16 * 3 + 3];
            assert_eq!(output.stdout.len(), 10 * 16 * 16 * 3);
            assert!(
                pixel(0)[0] > 80 && pixel(0)[1] > 80,
                "white fade: {:?}",
                pixel(0)
            );
            assert!(
                pixel(4)[0] > 80 && pixel(4)[1] < 30 && pixel(4)[2] > 80,
                "half opacity: {:?}",
                pixel(4)
            );
            assert!(pixel(9)[0] < pixel(4)[0], "black fade: {:?}", pixel(9));
        }
    }

    #[test]
    fn ffmpeg_video_effects_keep_lower_track_visible_at_nonzero_start() {
        let executable = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let segment: EditExportVideoSegment = serde_json::from_str(r#"{"path":"test","kind":"video","start":0.5,"duration":1,"track":1,"opacity":50,"fadeInColor":"white","fadeInDuration":0.3}"#).unwrap();
        let effects = edit_export_video_effects(&segment);
        let filter = format!(
            "[2:v]setpts=PTS-STARTPTS+0.5/TB[media];color=c=black@0.0:s=16x16:r=10:d=1,setpts=PTS-STARTPTS+0.5/TB[background];[background][media]overlay=format=auto:shortest=1:eof_action=pass:repeatlast=0[clip];[clip]setpts=PTS-STARTPTS,{effects},setpts=PTS-STARTPTS+0.5/TB[effected];[0:v][1:v]overlay=format=auto:shortest=1[lower];[lower][effected]overlay=format=auto:shortest=0:eof_action=pass:repeatlast=0,format=rgb24[out]"
        );
        let output = hidden_media_command(&executable)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=16x16:r=10:d=1.5",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=16x16:r=10:d=1.5",
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=16x16:r=10:d=1",
                "-filter_complex",
                &filter,
                "-map",
                "[out]",
                "-frames:v",
                "15",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let pixel = |frame: usize| &output.stdout[frame * 16 * 16 * 3..frame * 16 * 16 * 3 + 3];
        assert_eq!(output.stdout.len(), 15 * 16 * 16 * 3);
        assert!(
            pixel(2)[0] < 30 && pixel(2)[2] > 100,
            "before upper clip: {:?}",
            pixel(2)
        );
        assert!(
            pixel(5)[0] > 80 && pixel(5)[1] > 80,
            "fade begins at upper clip start: {:?}",
            pixel(5)
        );
        assert!(
            pixel(9)[0] > 80 && pixel(9)[2] > 80,
            "lower track through upper opacity: {:?}",
            pixel(9)
        );
    }

    #[test]
    fn ffmpeg_video_effect_keyframes_interpolate_opacity_and_switch_fade_color() {
        let executable = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let segment: EditExportVideoSegment = serde_json::from_str(r#"{"path":"test","kind":"video","start":0,"duration":1,"track":0,"fadeInColor":"white","fadeInDuration":0.4,"effectKeyframes":[{"time":0.1,"effects":{"fadeInColor":null}},{"time":0.2,"effects":{"fadeInColor":"black","fadeInDuration":0.8}},{"time":0.5,"effects":{"opacity":0}},{"time":0.7,"effects":{"fadeOutColor":"white","fadeOutDuration":0.3}},{"time":0.8,"effects":{"opacity":100}}]}"#).unwrap();
        let effects = edit_export_video_effects(&segment);
        let filter = format!("[1:v]setpts=PTS-STARTPTS,{effects}[treated];[0:v][treated]overlay=format=auto:shortest=1,format=rgb24[out]");
        let output = hidden_media_command(&executable)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=16x16:r=10:d=1",
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=16x16:r=10:d=1",
                "-filter_complex",
                &filter,
                "-map",
                "[out]",
                "-frames:v",
                "10",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let pixel = |frame: usize| &output.stdout[frame * 16 * 16 * 3..frame * 16 * 16 * 3 + 3];
        assert_eq!(output.stdout.len(), 10 * 16 * 16 * 3);
        assert!(
            pixel(0)[0] > 180 && pixel(0)[1] > 180,
            "white at start: {:?}",
            pixel(0)
        );
        assert!(
            pixel(1)[0] > 180 && pixel(1)[1] < 30,
            "explicit no-color keyframe: {:?}",
            pixel(1)
        );
        assert!(
            pixel(2)[0] < 150 && pixel(2)[1] < 30,
            "black after color keyframe: {:?}",
            pixel(2)
        );
        assert!(
            pixel(5)[0] < 30 && pixel(5)[2] > 180,
            "opacity keyframe: {:?}",
            pixel(5)
        );
        assert!(
            pixel(8)[0] > 180 && pixel(8)[1] < 30,
            "opacity recovers: {:?}",
            pixel(8)
        );
        assert!(
            pixel(9)[0] > 180 && pixel(9)[1] > 50,
            "white fade out: {:?}",
            pixel(9)
        );
    }

    #[test]
    fn ffmpeg_video_speed_produces_the_requested_timeline_frames() {
        let executable = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        for (duration, expected_frames) in [(0.5, 5), (2.0, 20)] {
            let timing = edit_export_video_timing(0, 10, duration, 10.0, false);
            let output = hidden_media_command(&executable)
                .args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-nostdin",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=64x64:rate=10:duration=1",
                    "-vf",
                    timing.trim_end_matches(','),
                    "-pix_fmt",
                    "rgb24",
                    "-f",
                    "rawvideo",
                    "pipe:1",
                ])
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert_eq!(output.stdout.len(), expected_frames * 64 * 64 * 3);
        }
    }

    #[test]
    fn ffmpeg_reverse_preserves_trim_and_speed_order() {
        let executable = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let source = hidden_media_command(&executable)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=16x16:rate=4:duration=1",
                "-vf",
                "trim=start_frame=1:end_frame=4,setpts=PTS-STARTPTS",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        let timing = edit_export_video_timing(1, 3, 1.5, 4.0, true);
        let reversed = hidden_media_command(&executable)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=16x16:rate=4:duration=1",
                "-vf",
                timing.trim_end_matches(','),
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(
            source.status.success() && reversed.status.success(),
            "{}",
            String::from_utf8_lossy(&reversed.stderr)
        );
        let frame_bytes = 16 * 16 * 3;
        assert_eq!(reversed.stdout.len(), 6 * frame_bytes);
        assert_eq!(
            &reversed.stdout[..frame_bytes],
            &source.stdout[2 * frame_bytes..3 * frame_bytes]
        );
        let audio = hidden_media_command(&executable)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-f",
                "lavfi",
                "-i",
                "aevalsrc=n:sample_rate=8000:duration=1",
                "-af",
                "atrim=start=0.25:duration=0.5,asetpts=PTS-STARTPTS,areverse,atrim=duration=0.5",
                "-ac",
                "1",
                "-ar",
                "8000",
                "-f",
                "f32le",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(
            audio.status.success(),
            "{}",
            String::from_utf8_lossy(&audio.stderr)
        );
        let samples: Vec<f32> = audio
            .stdout
            .chunks_exact(4)
            .map(|chunk| f32::from_le_bytes(chunk.try_into().unwrap()))
            .collect();
        assert_eq!(samples.len(), 4000);
        assert_eq!(samples[0], 5999.0);
        assert_eq!(samples[3999], 2000.0);
    }

    #[test]
    fn ffmpeg_flip_combinations_match_preview_axes() {
        let executable = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let render = |horizontal, vertical| {
            let filters = format!(
                "{}format=rgb24",
                edit_export_flip_filters(horizontal, vertical)
            );
            let output = hidden_media_command(&executable)
                .args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-nostdin",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=16x16:rate=1:duration=1",
                    "-vf",
                    &filters,
                    "-frames:v",
                    "1",
                    "-f",
                    "rawvideo",
                    "pipe:1",
                ])
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            output.stdout
        };
        let original = render(false, false);
        for (horizontal, vertical) in [(true, false), (false, true), (true, true)] {
            let flipped = render(horizontal, vertical);
            for y in 0..16 {
                for x in 0..16 {
                    let from = (y * 16 + x) * 3;
                    let to = ((if vertical { 15 - y } else { y }) * 16
                        + if horizontal { 15 - x } else { x })
                        * 3;
                    assert_eq!(&flipped[to..to + 3], &original[from..from + 3]);
                }
            }
        }
    }

    #[test]
    fn chunked_reverse_keeps_long_video_and_audio_playable() {
        let executable = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let directory = std::env::temp_dir().join(format!(
            "aidy-reverse-test-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        fs::create_dir_all(&directory).unwrap();
        let source = directory.join("source.mp4");
        let output = directory.join("reversed.mp4");
        let generated = hidden_media_command(&executable)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=32x32:rate=4:duration=17",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:sample_rate=16000:duration=17",
                "-c:v",
                "libx264",
                "-c:a",
                "aac",
                "-y",
            ])
            .arg(&source)
            .output()
            .unwrap();
        assert!(
            generated.status.success(),
            "{}",
            String::from_utf8_lossy(&generated.stderr)
        );
        render_chunked_reverse(&executable, &source, &output, 0, 68, 0.0, 17.0, Some(32)).unwrap();
        let decoded = hidden_media_command(&executable)
            .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-i"])
            .arg(&output)
            .args([
                "-map", "0:v:0", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(
            decoded.status.success(),
            "{}",
            String::from_utf8_lossy(&decoded.stderr)
        );
        assert_eq!(decoded.stdout.len(), 68 * 32 * 32 * 3);
        let original = hidden_media_command(&executable)
            .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-i"])
            .arg(&source)
            .args([
                "-map", "0:v:0", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
            ])
            .output()
            .unwrap();
        let frame_bytes = 32 * 32 * 3;
        let average_error = |left: &[u8], right: &[u8]| {
            left.iter()
                .zip(right)
                .map(|(a, b)| (*a as i32 - *b as i32).unsigned_abs() as u64)
                .sum::<u64>()
                / frame_bytes as u64
        };
        assert!(
            average_error(
                &decoded.stdout[..frame_bytes],
                &original.stdout[67 * frame_bytes..68 * frame_bytes]
            ) < 20
        );
        assert!(
            average_error(
                &decoded.stdout[67 * frame_bytes..68 * frame_bytes],
                &original.stdout[..frame_bytes]
            ) < 20
        );
        let probe = hidden_media_command(&executable)
            .args(["-hide_banner", "-i"])
            .arg(&output)
            .output()
            .unwrap();
        assert!(String::from_utf8_lossy(&probe.stderr)
            .to_ascii_lowercase()
            .contains("audio:"));
        fs::remove_file(source).unwrap();
        fs::remove_file(output).unwrap();
        fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn ffmpeg_portrait_cover_crops_equally_without_bars_at_multiple_resolutions() {
        let ffmpeg = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        for (width, height, fit) in [(720, 1280, "cover"), (360, 640, "cover"), (720, 1280, "contain")] {
            let transform = EditExportClipTransform { fit: Some(fit.to_owned()), ..Default::default() };
            let (scale, x, y) = edit_export_clip_geometry(&transform, width, height, 720, 1280);
            let filter = format!("[0:v]{scale}[media];color=c=black:s={width}x{height}:r=1:d=1[base];[base][media]overlay=x='{x}':y='{y}':format=rgb,format=rgb24[out]");
            let output = hidden_media_command(&ffmpeg).args([
                "-v", "error", "-filter_complex_threads", "1", "-f", "lavfi", "-i",
                "color=red:s=736x1280:r=1:d=1,drawbox=x=0:y=0:w=8:h=1280:color=blue:t=fill,drawbox=x=728:y=0:w=8:h=1280:color=blue:t=fill,drawbox=x=360:y=0:w=16:h=1280:color=lime:t=fill",
                "-filter_complex", &filter, "-map", "[out]", "-frames:v", "1", "-threads", "1", "-f", "rawvideo", "pipe:1"
            ]).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            assert_eq!(output.stdout.len(), (width * height * 3) as usize);
            let pixel = |px: u32, py: u32| { let offset = ((py * width + px) * 3) as usize; &output.stdout[offset..offset + 3] };
            if fit == "cover" {
                for (px, py) in [(2, 2), (width - 3, 2), (2, height - 3), (width - 3, height - 3)] {
                    let p = pixel(px, py);
                    assert!(p[0] > 220 && p[1] < 25 && p[2] < 25, "cover edge {px},{py}: {p:?}");
                }
                let p = pixel(width / 2, height / 2);
                assert!(p[0] < 25 && p[1] > 220 && p[2] < 25, "center: {p:?}");
            } else {
                assert!(pixel(width / 2, 2).iter().all(|v| *v < 10));
            }
        }
    }

    #[test]
    fn defaults_to_unscaled_centered_media() {
        let (scale, x, y) =
            edit_export_clip_geometry(&EditExportClipTransform::default(), 1920, 1080, 1920, 1080);
        assert!(scale.contains("iw*1.000000"));
        assert!(scale.contains("ih*1.000000"));
        assert_eq!(x, "(main_w-overlay_w)/2+(0.000000)");
        assert_eq!(y, "(main_h-overlay_h)/2+(0.000000)");
    }

    #[test]
    fn exports_independent_axes_and_percentage_positions() {
        let transform =
            serde_json::from_str(r#"{"scaleX":2,"scaleY":0.5,"x":10,"y":-20,"linked":false}"#)
                .unwrap();
        let (scale, x, y) = edit_export_clip_geometry(&transform, 1920, 1080, 1920, 1080);
        assert!(scale.contains("iw*2.000000"));
        assert!(scale.contains("ih*0.500000"));
        assert_eq!(x, "(main_w-overlay_w)/2+(192.000000)");
        assert_eq!(y, "(main_h-overlay_h)/2+(-216.000000)");
    }

    #[test]
    fn legacy_scale_applies_to_both_axes() {
        let transform = serde_json::from_str(r#"{"scale":1.5,"x":0,"y":0}"#).unwrap();
        let (scale, _, _) = edit_export_clip_geometry(&transform, 1920, 1080, 1920, 1080);
        assert!(scale.contains("iw*1.500000"));
        assert!(scale.contains("ih*1.500000"));
    }

    #[test]
    fn one_project_pixel_is_one_output_pixel_at_project_resolution() {
        let transform = serde_json::from_str(r#"{"positionUnit":"px","x":1,"y":-1}"#).unwrap();
        let (_, x, y) = edit_export_clip_geometry(&transform, 1920, 1080, 1920, 1080);
        assert_eq!(x, "(main_w-overlay_w)/2+(1.000000)");
        assert_eq!(y, "(main_h-overlay_h)/2+(-1.000000)");
    }

    #[test]
    fn project_pixel_positions_scale_with_export_resolution() {
        let transform = serde_json::from_str(r#"{"positionUnit":"px","x":101,"y":-51}"#).unwrap();
        let (_, x, y) = edit_export_clip_geometry(&transform, 960, 540, 1920, 1080);
        assert_eq!(x, "(main_w-overlay_w)/2+(50.500000)");
        assert_eq!(y, "(main_h-overlay_h)/2+(-25.500000)");
    }

    #[test]
    fn rotation_filters_use_integer_angles_without_changing_position() {
        for (rotation, expected) in [
            (90.3, "transpose=clock"),
            (-90.2, "transpose=cclock"),
            (180.0, "hflip,vflip"),
            (45.0, "rotate="),
            (405.0, "rotate="),
        ] {
            let transform = EditExportClipTransform {
                rotation,
                position_unit: Some("px".to_owned()),
                x: 10.0,
                y: -20.0,
                ..Default::default()
            };
            let (filter, x, y) = edit_export_clip_geometry(&transform, 1920, 1080, 1920, 1080);
            assert!(filter.contains(expected));
            assert_eq!(x, "(main_w-overlay_w)/2+(10.000000)");
            assert_eq!(y, "(main_h-overlay_h)/2+(-20.000000)");
        }
        let transform = EditExportClipTransform {
            rotation: f64::NAN,
            ..Default::default()
        };
        let (filter, _, _) = edit_export_clip_geometry(&transform, 1920, 1080, 1920, 1080);
        assert!(!filter.contains("rotate="));
        assert!(!filter.contains("transpose="));
    }

    #[test]
    fn ffmpeg_rotates_clockwise_and_counterclockwise_about_the_media_center() {
        let executable = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        for rotation in [90.0, -90.0] {
            let transform = EditExportClipTransform {
                rotation,
                scale_x: Some(0.5),
                scale_y: Some(0.5),
                position_unit: Some("px".to_owned()),
                ..Default::default()
            };
            let (scale, x, y) = edit_export_clip_geometry(&transform, 160, 90, 160, 90);
            let filter = format!("[1:v]{scale}[media];color=c=black:s=160x90:r=10:d=0.1[background];[background][media]overlay=x='{x}':y='{y}':format=rgb:shortest=1:eof_action=pass:repeatlast=0[clip];[0:v][clip]overlay=shortest=0:eof_action=pass:repeatlast=0,format=rgb24[out]");
            let output = hidden_media_command(&executable)
                .args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-nostdin",
                    "-filter_complex_threads",
                    "1",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=black:s=160x90:r=10:d=0.1",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=white:s=80x40:r=10:d=0.1,drawbox=x=0:y=0:w=40:h=40:color=red:t=fill",
                    "-filter_complex",
                    &filter,
                    "-map",
                    "[out]",
                    "-frames:v",
                    "1",
                    "-threads",
                    "1",
                    "-f",
                    "rawvideo",
                    "pipe:1",
                ])
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert_eq!(output.stdout.len(), 160 * 90 * 3);
            let pixel = |horizontal: usize, vertical: usize| {
                let offset = (vertical * 160 + horizontal) * 3;
                &output.stdout[offset..offset + 3]
            };
            let red = pixel(80, if rotation > 0.0 { 20 } else { 70 });
            let white = pixel(80, if rotation > 0.0 { 70 } else { 20 });
            assert!(red[0] > 200 && red[1] < 20 && red[2] < 20);
            assert!(white.iter().all(|value| *value > 240));
            assert!(pixel(50, 45).iter().all(|value| *value < 10));
            assert!(pixel(80, 3).iter().all(|value| *value < 10));
        }
    }

    #[test]
    fn ffmpeg_keeps_diagonal_rotation_uncropped_with_transparent_corners() {
        let executable = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let transform = EditExportClipTransform {
            rotation: 45.0,
            scale_x: Some(0.5),
            scale_y: Some(0.5),
            ..Default::default()
        };
        let (scale, x, y) = edit_export_clip_geometry(&transform, 160, 90, 160, 90);
        let filter = format!("[1:v]{scale}[media];color=c=black:s=160x90:r=10:d=0.1[background];[background][media]overlay=x='{x}':y='{y}':format=rgb:shortest=1:eof_action=pass:repeatlast=0[clip];[0:v][clip]overlay=shortest=0:eof_action=pass:repeatlast=0,format=rgb24[out]");
        let output = hidden_media_command(&executable)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-filter_complex_threads",
                "1",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=160x90:r=10:d=0.1",
                "-f",
                "lavfi",
                "-i",
                "color=c=white:s=80x40:r=10:d=0.1",
                "-filter_complex",
                &filter,
                "-map",
                "[out]",
                "-frames:v",
                "1",
                "-threads",
                "1",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(output.stdout.len(), 160 * 90 * 3);
        let pixel = |horizontal: usize, vertical: usize| {
            let offset = (vertical * 160 + horizontal) * 3;
            &output.stdout[offset..offset + 3]
        };
        assert!(pixel(80, 45).iter().all(|value| *value > 240));
        assert!(pixel(66, 10).iter().all(|value| *value > 240));
        assert!(pixel(40, 8).iter().all(|value| *value < 10));
        assert!(pixel(119, 8).iter().all(|value| *value < 10));
    }

    #[test]
    fn ffmpeg_preserves_single_pixel_horizontal_and_vertical_offsets() {
        let executable = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let transform =
            serde_json::from_str(r#"{"positionUnit":"px","scaleX":0.5,"scaleY":0.5,"x":1,"y":1}"#)
                .unwrap();
        let (scale, x, y) = edit_export_clip_geometry(&transform, 160, 90, 160, 90);
        let filter = format!("[1:v]{scale}[media];color=c=black:s=160x90:r=10:d=0.1[background];[background][media]overlay=x='{x}':y='{y}':format=rgb:shortest=1:eof_action=pass:repeatlast=0[clip];[0:v][clip]overlay=shortest=0:eof_action=pass:repeatlast=0,format=rgb24[out]");
        let output = hidden_media_command(&executable)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-filter_complex_threads",
                "1",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=160x90:r=10:d=0.1",
                "-f",
                "lavfi",
                "-i",
                "color=c=white:s=80x40:r=10:d=0.1",
                "-filter_complex",
                &filter,
                "-map",
                "[out]",
                "-frames:v",
                "1",
                "-threads",
                "1",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(output.stdout.len(), 160 * 90 * 3);
        let pixel = |horizontal: usize, vertical: usize| {
            let offset = (vertical * 160 + horizontal) * 3;
            &output.stdout[offset..offset + 3]
        };
        assert!(pixel(40, 30).iter().all(|value| *value < 10));
        assert!(pixel(41, 30).iter().all(|value| *value > 240));
        assert!(pixel(80, 25).iter().all(|value| *value < 10));
        assert!(pixel(80, 26).iter().all(|value| *value > 240));
    }

    #[test]
    fn invalid_transform_values_are_sanitized() {
        let transform = EditExportClipTransform {
            scale_x: Some(f64::INFINITY),
            scale_y: Some(8.0),
            x: f64::NAN,
            y: f64::INFINITY,
            ..Default::default()
        };
        let (scale, x, y) = edit_export_clip_geometry(&transform, 1920, 1080, 1920, 1080);
        assert!(scale.contains("iw*1.000000"));
        assert!(scale.contains("ih*4.000000"));
        assert_eq!(x, "(main_w-overlay_w)/2+(0.000000)");
        assert_eq!(y, "(main_h-overlay_h)/2+(0.000000)");
    }

    #[test]
    fn ffmpeg_renders_stretched_and_positioned_media_at_the_clip_time() {
        let executable = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let transform = EditExportClipTransform {
            scale_x: Some(0.5),
            scale_y: Some(0.25),
            x: 10.0,
            y: -10.0,
            ..Default::default()
        };
        let (scale, x, y) = edit_export_clip_geometry(&transform, 160, 90, 160, 90);
        let filter = format!("[0:v]setpts=PTS-STARTPTS[base];[1:v]trim=duration=0.3,setpts=PTS-STARTPTS,{scale},setpts=PTS-STARTPTS+0.1/TB[media];color=c=black:s=160x90:r=10:d=0.3,setpts=PTS-STARTPTS+0.1/TB[background];[background][media]overlay=x='{x}':y='{y}':format=rgb:shortest=1:eof_action=pass:repeatlast=0[clip];[base][clip]overlay=shortest=0:eof_action=pass:repeatlast=0,format=rgb24[out]");
        let output = hidden_media_command(&executable)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-filter_complex_threads",
                "1",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=160x90:r=10:d=0.5",
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=80x80:r=10:d=0.3",
                "-filter_complex",
                &filter,
                "-map",
                "[out]",
                "-frames:v",
                "5",
                "-threads",
                "1",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let frame_bytes = 160 * 90 * 3;
        assert_eq!(output.stdout.len(), frame_bytes * 5);
        let pixel = |frame: usize, horizontal: usize, vertical: usize| {
            let offset = frame * frame_bytes + (vertical * 160 + horizontal) * 3;
            &output.stdout[offset..offset + 3]
        };
        assert!(pixel(0, 96, 36).iter().all(|value| *value < 10));
        let center = pixel(2, 96, 36);
        assert!(center[0] > 200 && center[1] < 20 && center[2] < 20);
        assert!(pixel(2, 65, 36).iter().all(|value| *value < 10));
        assert!(pixel(2, 96, 10).iter().all(|value| *value < 10));
        assert!(pixel(4, 96, 36).iter().all(|value| *value < 10));
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct EditExportAudioSegment {
    path: String,
    start: f64,
    duration: f64,
    #[serde(default)]
    source_start: f64,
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

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct EditExportAudioKeyframe {
    time: f64,
    #[serde(default)]
    volume_db: Option<f64>,
    #[serde(default)]
    fade_in: Option<f64>,
    #[serde(default)]
    fade_out: Option<f64>,
}

fn edit_export_audio_channel_expression(
    base: f64,
    frames: &[EditExportAudioKeyframe],
    duration: f64,
    channel: &str,
) -> String {
    let maximum = if channel == "volumeDb" {
        12.0
    } else {
        duration.max(0.0)
    };
    let minimum = if channel == "volumeDb" { -60.0 } else { 0.0 };
    let base = if base.is_finite() {
        base.clamp(minimum, maximum)
    } else {
        0.0
    };
    let mut points = frames
        .iter()
        .filter_map(|frame| {
            let value = match channel {
                "volumeDb" => frame.volume_db,
                "fadeIn" => frame.fade_in,
                _ => frame.fade_out,
            }?;
            (frame.time.is_finite()
                && value.is_finite()
                && frame.time >= 0.0
                && frame.time < duration)
                .then_some((frame.time, value.clamp(minimum, maximum)))
        })
        .collect::<Vec<_>>();
    points.sort_by(|left, right| {
        left.0
            .partial_cmp(&right.0)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    if points.is_empty() {
        return format!("{base:.6}");
    }
    if points[0].0 > 1e-6 {
        points.insert(0, (0.0, base));
    }
    let mut expression = format!("{:.6}", points.last().unwrap().1);
    for window in points.windows(2).rev() {
        let (start, from) = window[0];
        let (end, to) = window[1];
        if end > start + 1e-6 {
            expression = format!("if(lt(t\\,{end:.6})\\,{from:.6}+({to:.6}-{from:.6})*(t-{start:.6})/{:.6}\\,{expression})", end - start);
        }
    }
    expression
}

fn edit_export_audio_effects(
    volume_db: f64,
    fade_in: f64,
    fade_out: f64,
    frames: &[EditExportAudioKeyframe],
    duration: f64,
) -> String {
    let volume = edit_export_audio_channel_expression(volume_db, frames, duration, "volumeDb");
    let fade_in = edit_export_audio_channel_expression(fade_in, frames, duration, "fadeIn");
    let fade_out = edit_export_audio_channel_expression(fade_out, frames, duration, "fadeOut");
    let gain = format!("pow(10\\,({volume})/20)*if(lte(({fade_in})\\,0)\\,1\\,min(1\\,max(0\\,t/max(0.000001\\,({fade_in})))))*if(lte(({fade_out})\\,0)\\,1\\,min(1\\,max(0\\,({duration:.6}-t)/max(0.000001\\,({fade_out})))))");
    format!("volume='{gain}':eval=frame,")
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum EditExportFormat {
    #[default]
    Mp4,
    Mp3,
    M4a,
    Wav,
}

impl EditExportFormat {
    fn extension(self) -> &'static str {
        match self {
            Self::Mp4 => "mp4",
            Self::Mp3 => "mp3",
            Self::M4a => "m4a",
            Self::Wav => "wav",
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct EditExportInput {
    project_id: String,
    output_path: String,
    #[serde(default)]
    output_format: EditExportFormat,
    #[serde(default)]
    preview_cache_directory: String,
    width: u32,
    height: u32,
    #[serde(default)]
    canvas_width: Option<u32>,
    #[serde(default)]
    canvas_height: Option<u32>,
    #[serde(default)]
    bitrate: String,
    #[serde(default = "default_edit_audio_bitrate")]
    audio_bitrate: String,
    frame_rate: f64,
    duration: f64,
    #[serde(default)]
    video_segments: Vec<EditExportVideoSegment>,
    #[serde(default)]
    audio_segments: Vec<EditExportAudioSegment>,
    #[serde(default)]
    preview: bool,
}

fn default_edit_audio_bitrate() -> String {
    "192k".to_owned()
}

fn materialize_edit_text_overlay(path: &mut String, directory: &Path) -> Result<(), String> {
    if !path.starts_with("data:image/png;base64,") {
        return Ok(());
    }
    let (mime, bytes) = decode_image_data_url(path)?;
    if mime != "image/png"
        || image::load_from_memory_with_format(&bytes, image::ImageFormat::Png).is_err()
    {
        return Err("文字图层格式无效。".to_owned());
    }
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut hasher);
    fs::create_dir_all(directory).map_err(|error| format!("无法创建文字图层缓存：{error}"))?;
    let output = directory.join(format!("{:016x}.png", hasher.finish()));
    if !output.is_file() {
        let temporary = directory.join(format!(
            "{:016x}-{}.tmp.png",
            hasher.finish(),
            Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        fs::write(&temporary, bytes).map_err(|error| format!("无法保存文字图层：{error}"))?;
        if output.is_file() {
            let _ = fs::remove_file(&temporary);
        } else if let Err(error) = fs::rename(&temporary, &output) {
            let _ = fs::remove_file(&temporary);
            if !output.is_file() {
                return Err(format!("无法保存文字图层：{error}"));
            }
        }
    }
    *path = output.to_string_lossy().into_owned();
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReferenceImageExport {
    shot_number: usize,
    shot_label: Option<String>,
    name: String,
    paths: Vec<String>,
    data_url: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReferenceImageExportResult {
    exported: usize,
    folders: usize,
    failed: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LibraryImageExport {
    name: String,
    source_path: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryImageExportResult {
    exported: usize,
    failed: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheGeneratedImagesInput {
    project_id: String,
    config: AiConfig,
    images: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CachedGeneratedImage {
    id: String,
    original_path: String,
    thumbnail_path: String,
    byte_size: u64,
    reference_path: Option<String>,
    reference_byte_size: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveEditScreenshotInput {
    project_id: String,
    data_url: String,
    file_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiChatInput {
    config: AiConfig,
    messages: Vec<AiMessage>,
    #[serde(default)]
    stream: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FrameworkGenerationInput {
    config: AiConfig,
    #[serde(default)]
    system_prompt: String,
    project_name: String,
    core_idea: String,
    genre: String,
    chapter_count: u32,
    min_chapter_content_word_count: u32,
    max_chapter_content_word_count: u32,
    guide: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OutlineGenerationInput {
    config: AiConfig,
    #[serde(default)]
    system_prompt: String,
    project_name: String,
    core_idea: String,
    genre: String,
    chapter_count: u32,
    min_chapter_content_word_count: u32,
    max_chapter_content_word_count: u32,
    guide: String,
    framework_sections: HashMap<String, String>,
    #[serde(default)]
    batch_start_chapter: Option<u32>,
    #[serde(default)]
    batch_chapter_count: Option<u32>,
    #[serde(default)]
    previous_outline_summaries: Vec<OutlineSummaryContext>,
    #[serde(default)]
    previous_chapter_outlines: Vec<OutlineChapterResult>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SingleOutlineGenerationInput {
    config: AiConfig,
    #[serde(default)]
    system_prompt: String,
    project_name: String,
    core_idea: String,
    genre: String,
    chapter_count: u32,
    min_chapter_content_word_count: u32,
    max_chapter_content_word_count: u32,
    guide: String,
    framework_sections: HashMap<String, String>,
    chapter_title: String,
    chapter_index: u32,
    previous_context: String,
    next_context: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChapterContentGenerationInput {
    config: AiConfig,
    #[serde(default)]
    system_prompt: String,
    core_idea: String,
    genre: String,
    chapter_count: u32,
    min_chapter_content_word_count: u32,
    max_chapter_content_word_count: u32,
    guide: String,
    framework_sections: HashMap<String, String>,
    chapter_title: String,
    chapter_index: u32,
    chapter_outline: String,
    #[serde(default)]
    detail_outline: String,
    #[serde(default)]
    all_chapter_outlines: String,
    #[serde(default)]
    previous_chapter_contents: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChapterScriptGenerationInput {
    config: AiConfig,
    #[serde(default)]
    system_prompt: String,
    core_idea: String,
    genre: String,
    chapter_count: u32,
    guide: String,
    framework_sections: HashMap<String, String>,
    chapter_title: String,
    chapter_index: u32,
    chapter_outline: String,
    chapter_content: String,
    previous_context: String,
    next_context: String,
    #[serde(default)]
    previous_chapter_content: String,
    #[serde(default)]
    next_chapter_content: String,
    #[serde(default)]
    previous_chapter_script: String,
    #[serde(default)]
    next_chapter_script: String,
}

fn clean_generated_content(text: &str) -> String {
    text.trim()
        .trim_start_matches("```text")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim()
        .to_owned()
}

fn selected_system_prompt<'a>(custom: &'a str, default: &'a str) -> &'a str {
    if custom.trim().is_empty() {
        default
    } else {
        custom.trim()
    }
}

fn validate_chapter_content_word_range(min: u32, max: u32) -> Result<(), String> {
    if min == 0 || max > 100_000 || min > max {
        return Err("每章正文字数范围无效，请填写 1 到 100000 之间的最小值和最大值，且最小值不能大于最大值。".to_owned());
    }
    Ok(())
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FrameworkGenerationResult {
    core_seed: String,
    character_system: String,
    worldview: String,
    plot_structure: String,
    character_arc: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OutlineChapterResult {
    title: String,
    outline: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OutlineGenerationResult {
    chapters: Vec<OutlineChapterResult>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImageGenerationInput {
    config: AiConfig,
    #[serde(default)]
    project_id: Option<String>,
    api_format: String,
    prompt: String,
    #[serde(default)]
    reference_images: Vec<String>,
    #[serde(default)]
    ratio: Option<String>,
    #[serde(default)]
    image_size: Option<String>,
    #[serde(default)]
    width: Option<u64>,
    #[serde(default)]
    height: Option<u64>,
    #[serde(default)]
    steps: Option<u64>,
    #[serde(default)]
    seed: Option<i64>,
    #[serde(default)]
    request_id: Option<String>,
    #[serde(default)]
    source: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VideoGenerationInput {
    config: AiConfig,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    api_format: String,
    prompt: String,
    #[serde(default)]
    reference_images: Vec<String>,
    #[serde(default)]
    aspect_ratio: Option<String>,
    #[serde(default)]
    seconds: Option<String>,
    #[serde(default)]
    resolution: Option<String>,
    #[serde(default)]
    width: Option<u64>,
    #[serde(default)]
    height: Option<u64>,
    #[serde(default)]
    steps: Option<u64>,
    #[serde(default)]
    engine: Option<String>,
    #[serde(default)]
    lowres_scale: Option<f64>,
    #[serde(default)]
    transition_step: Option<u64>,
    #[serde(default)]
    task_id: Option<String>,
    #[serde(default)]
    request_id: Option<String>,
    #[serde(default)]
    price_version: Option<String>,
    #[serde(default)]
    manju_resume: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VideoPreview {
    source_url: String,
    local_path: String,
    content_type: String,
}

#[derive(Debug, Deserialize)]
struct AiCompletionResponse {
    choices: Vec<AiChoice>,
}

#[derive(Debug, Deserialize)]
struct AiChoice {
    message: AiMessage,
}

fn default_ai_max_tokens() -> u32 {
    4096
}

fn ai_completion_body(config: &AiConfig, messages: &[AiMessage], stream: bool) -> serde_json::Value {
    let mut body = serde_json::json!({
        "model": config.model.trim(), "messages": messages,
        "stream": stream
    });
    if config.local_unified {
        body["max_tokens"] = serde_json::json!(config.max_tokens);
        body["reasoning_effort"] = serde_json::json!("none");
    }
    if let Some(format) = &config.response_format {
        body["response_format"] = format.clone();
    }
    body
}

fn validate_ai_config(config: &AiConfig) -> Result<(), String> {
    if config.local_unified && !(64..=16384).contains(&config.max_tokens) {
        return Err("最大回复长度必须为 64～16384 tokens。".to_owned());
    }
    let base_url = config.base_url.trim();
    if !(base_url.starts_with("https://") || base_url.starts_with("http://")) {
        return Err("API 地址必须以 http:// 或 https:// 开头。".to_owned());
    }
    if !config.local_unified && config.api_key.trim().is_empty() {
        return Err("API Key 不能为空。".to_owned());
    }
    if config.model.trim().is_empty() {
        return Err("模型名称不能为空。".to_owned());
    }
    Ok(())
}

fn ai_completion_url(base_url: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    if base.ends_with("/chat/completions") {
        base.to_owned()
    } else {
        format!("{base}/chat/completions")
    }
}

fn ai_files_url(base_url: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    if base.ends_with("/files") {
        base.to_owned()
    } else {
        format!("{base}/files")
    }
}

fn describe_ai_transport_error(error: &reqwest::Error) -> String {
    let category = if error.is_timeout() {
        "请求超时"
    } else if error.is_connect() {
        "网络或 TLS 连接失败"
    } else {
        "请求发送失败"
    };
    format!("{category}：{error:#}")
}

fn parse_ai_completion_text(response_text: &str) -> Result<String, String> {
    let payload: AiCompletionResponse = match serde_json::from_str(response_text) {
        Ok(payload) => payload,
        Err(error) => {
            let mut data = Vec::new();
            let mut content = String::new();
            for line in response_text.lines().map(str::trim_end) {
                if line.is_empty() {
                    append_ai_sse_event(&mut data, &mut content)?;
                } else if let Some(value) = line.strip_prefix("data:") {
                    data.push(value.trim_start().to_owned());
                }
            }
            append_ai_sse_event(&mut data, &mut content)?;
            if !content.trim().is_empty() {
                return Ok(content);
            }
            let preview = response_text.chars().take(300).collect::<String>();
            return Err(format!("AI 返回数据格式无效：{error}。响应片段：{preview}"));
        }
    };
    let content = payload
        .choices
        .into_iter()
        .next()
        .map(|choice| choice.message.content)
        .ok_or_else(|| "AI 没有返回有效内容。".to_owned())?;
    let text = match content {
        serde_json::Value::String(value) => value,
        serde_json::Value::Array(parts) => parts
            .into_iter()
            .filter_map(|part| {
                part.get("text")
                    .and_then(|text| text.as_str())
                    .map(str::to_owned)
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    };
    if text.trim().is_empty() {
        Err("AI 没有返回有效内容。".to_owned())
    } else {
        Ok(text)
    }
}

fn append_ai_sse_event(data: &mut Vec<String>, content: &mut String) -> Result<bool, String> {
    if data.is_empty() {
        return Ok(false);
    }
    let payload = data.join("\n");
    data.clear();
    if payload.trim() == "[DONE]" {
        return Ok(true);
    }
    let value: serde_json::Value =
        serde_json::from_str(&payload).map_err(|_| "AI 流式响应包含无效的数据片段。".to_owned())?;
    if let Some(error) = value.get("error") {
        let detail = error
            .get("message")
            .and_then(|item| item.as_str())
            .or_else(|| error.as_str())
            .unwrap_or("服务商返回错误");
        return Err(format!("AI 流式响应失败：{detail}"));
    }
    let part = value
        .pointer("/choices/0/delta/content")
        .or_else(|| value.pointer("/choices/0/message/content"));
    match part {
        Some(serde_json::Value::String(text)) => content.push_str(text),
        Some(serde_json::Value::Array(parts)) => {
            for item in parts {
                if let Some(text) = item.get("text").and_then(|value| value.as_str()) {
                    content.push_str(text);
                }
            }
        }
        _ => {}
    }
    Ok(false)
}

async fn read_ai_stream(mut response: reqwest::Response) -> Result<String, String> {
    if !response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .contains("text/event-stream")
    {
        let text = tokio::time::timeout(ai_completion_transport::COMPLETION_WAIT, response.text()).await
            .map_err(|_| "AI 服务未按流式返回结果，等待 20 分钟后仍未完成；未因等待超时自动补发，请先核对服务商后台。".to_owned())?
            .map_err(|error| format!("读取 AI 响应失败：{}；未因读取失败自动补发，请先核对服务商后台。", describe_ai_transport_error(&error)))?;
        return parse_ai_completion_text(text.trim_start_matches('\u{feff}'));
    }
    let mut pending = Vec::new();
    let mut data = Vec::new();
    let mut content = String::new();
    loop {
        let chunk = tokio::time::timeout(ai_completion_transport::COMPLETION_WAIT, response.chunk())
            .await
            .map_err(|_| {
                "AI 流式响应 20 分钟内没有新数据，服务商可能仍在处理；未因等待超时自动补发，请先核对服务商后台。"
                    .to_owned()
            })?
            .map_err(|error| {
                format!(
                    "AI 流式响应中断：{}。未因响应中断自动补发，请先核对服务商后台。",
                    describe_ai_transport_error(&error)
                )
            })?;
        let Some(chunk) = chunk else {
            break;
        };
        pending.extend_from_slice(&chunk);
        while let Some(end) = pending.iter().position(|byte| *byte == b'\n') {
            let line = String::from_utf8_lossy(&pending[..end])
                .trim_end_matches('\r')
                .to_owned();
            pending.drain(..=end);
            if line.is_empty() {
                if append_ai_sse_event(&mut data, &mut content)? {
                    return if content.trim().is_empty() {
                        Err("AI 没有返回有效内容。".to_owned())
                    } else {
                        Ok(content)
                    };
                }
            } else if let Some(value) = line.strip_prefix("data:") {
                data.push(value.trim_start().to_owned());
            }
        }
        if pending.len() > 1024 * 1024 {
            return Err("AI 流式响应的数据行过长。".to_owned());
        }
    }
    if !pending.is_empty() {
        let line = String::from_utf8_lossy(&pending);
        if let Some(value) = line.trim_end_matches('\r').strip_prefix("data:") {
            data.push(value.trim_start().to_owned());
        }
    }
    append_ai_sse_event(&mut data, &mut content)?;
    if content.trim().is_empty() {
        Err("AI 没有返回有效内容。".to_owned())
    } else {
        Ok(content)
    }
}

async fn request_ai_completion_streaming(
    config: &AiConfig,
    messages: &[AiMessage],
) -> Result<String, String> {
    let response = ai_completion_transport::send(config, messages, true).await?;
    read_ai_stream(response).await
}

async fn request_ai_completion(
    config: &AiConfig,
    messages: &[AiMessage],
) -> Result<String, String> {
    if config.local_unified {
        return request_ai_completion_streaming(config, messages).await;
    }
    let response = ai_completion_transport::send(config, messages, false).await?;
    let bytes = response.bytes().await.map_err(|error| format!(
        "读取 AI 响应失败：{}；任务可能仍在生成，未因读取失败自动补发。请先核对服务商后台。",
        describe_ai_transport_error(&error)
    ))?;
    parse_ai_completion_text(String::from_utf8_lossy(&bytes).trim_start_matches('\u{feff}'))
}

#[tauri::command]
async fn test_ai_connection(config: AiConfig) -> Result<String, String> {
    let messages = vec![AiMessage {
        role: "user".to_owned(),
        content: serde_json::json!("请只回复：连接成功"),
    }];
    request_ai_completion(&config, &messages)
        .await
        .map(|_| "连接成功".to_owned())
}

#[tauri::command]
async fn chat_with_model(input: AiChatInput) -> Result<String, String> {
    if input.stream {
        request_ai_completion_streaming(&input.config, &input.messages).await
    } else {
        request_ai_completion(&input.config, &input.messages).await
    }
}

#[tauri::command]
async fn upload_ai_file(app: AppHandle, input: AiFileUploadInput) -> Result<AiUploadedFile, String> {
    validate_ai_config(&input.config)?;
    let path = PathBuf::from(&input.path);
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match extension.as_str() {
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "m4v" => "video/x-m4v",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        _ => return Err("仅支持上传音频或视频附件。".to_owned()),
    };
    let metadata = fs::metadata(&path).map_err(|error| format!("无法读取附件：{error}"))?;
    if !metadata.is_file() {
        return Err("附件路径不是文件。".to_owned());
    }
    if metadata.len() > 200 * 1024 * 1024 {
        return Err("音视频附件不能超过 200MB。".to_owned());
    }
    let compress = input.compress_learning_video && mime.starts_with("video/")
        && metadata.len() > learning_video_upload::MAX_UPLOAD_BYTES;
    let bytes = if compress {
        let ffmpeg = bundled_ffmpeg(&app)?;
        let source = path.clone();
        tauri::async_runtime::spawn_blocking(move || learning_video_upload::compressed_bytes(
            &ffmpeg, &source, learning_video_upload::MAX_UPLOAD_BYTES
        )).await.map_err(|e| format!("视频压缩任务失败：{e}"))??
    } else {
        fs::read(&path).map_err(|error| format!("无法读取附件：{error}"))?
    };
    if input.compress_learning_video && mime.starts_with("video/")
        && bytes.len() as u64 > learning_video_upload::MAX_UPLOAD_BYTES {
        return Err("视频超过 18MB，未上传，请重试压缩。".to_owned());
    }
    let mut file_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("attachment")
        .to_owned();
    let mime = if compress {
        file_name = format!("{}.mp4", path.file_stem().and_then(|s| s.to_str()).unwrap_or("video"));
        "video/mp4"
    } else { mime };
    let part = reqwest::multipart::Part::bytes(bytes)
        .file_name(file_name)
        .mime_str(mime)
        .map_err(|error| format!("无法准备附件上传：{error}"))?;
    let form = reqwest::multipart::Form::new()
        .text("purpose", "user_data")
        .part("file", part);
    let client = reqwest::Client::builder()
        .http1_only()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|error| format!("无法创建上传客户端：{error}"))?;
    let response = client
        .post(ai_files_url(&input.config.base_url))
        .bearer_auth(input.config.api_key.trim())
        .multipart(form)
        .send()
        .await
        .map_err(|error| format!("上传音视频失败：{}", describe_ai_transport_error(&error)))?;
    let status = response.status();
    let content = response.text().await.map_err(|error| {
        format!(
            "无法读取文件上传结果：{}",
            describe_ai_transport_error(&error)
        )
    })?;
    if !status.is_success() {
        return Err(format!(
            "云映文件上传返回 HTTP {}：{}",
            status.as_u16(),
            content.chars().take(500).collect::<String>()
        ));
    }
    let payload: serde_json::Value = serde_json::from_str(&content).map_err(|_| {
        format!(
            "云映文件上传返回格式无效：{}",
            content.chars().take(300).collect::<String>()
        )
    })?;
    let file_id = payload
        .get("id")
        .or_else(|| payload.get("file_id"))
        .and_then(|value| value.as_str())
        .ok_or("云映文件上传成功但未返回文件 ID。")?;
    let url = payload
        .get("url")
        .or_else(|| payload.get("download_url"))
        .and_then(|value| value.as_str())
        .map(str::to_owned);
    Ok(AiUploadedFile {
        file_id: file_id.to_owned(),
        url,
    })
}

fn parse_framework_result(text: &str) -> Result<FrameworkGenerationResult, String> {
    let cleaned = text
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    let start = cleaned
        .find('{')
        .ok_or_else(|| "AI 返回的框架格式无效，未找到 JSON 对象。".to_owned())?;
    let end = cleaned
        .rfind('}')
        .ok_or_else(|| "AI 返回的框架格式无效，JSON 对象不完整。".to_owned())?;
    let result: FrameworkGenerationResult = serde_json::from_str(&cleaned[start..=end])
        .map_err(|error| format!("AI 返回的框架格式无效：{error}"))?;
    if result.core_seed.trim().is_empty()
        || result.character_system.trim().is_empty()
        || result.worldview.trim().is_empty()
        || result.plot_structure.trim().is_empty()
        || result.character_arc.trim().is_empty()
    {
        return Err("AI 返回的框架内容不完整，请重试。".to_owned());
    }
    Ok(result)
}

fn framework_messages(input: &FrameworkGenerationInput) -> Result<Vec<AiMessage>, String> {
    if input.project_name.trim().is_empty()
        || input.core_idea.trim().is_empty()
        || input.genre.trim().is_empty()
    {
        return Err("请先填写项目名称、小说主题 / 核心创意和小说类型。".to_owned());
    }
    validate_chapter_content_word_range(
        input.min_chapter_content_word_count,
        input.max_chapter_content_word_count,
    )?;
    let system = selected_system_prompt(&input.system_prompt, "你是专业的影视与小说策划助手。请根据用户提供的主题设定，生成可继续创作的故事框架。必须只返回一个合法 JSON 对象，不要 Markdown、不要代码块、不要额外解释。JSON 必须包含且只需包含这 5 个字符串字段：coreSeed（核心种子）、characterSystem（角色体系）、worldview（世界观）、plotStructure（情节架构）、characterArc（角色状态）。每个字段都要有具体、可执行的内容，使用简体中文。");
    let system = Contract::Framework.system(system);
    let user = format!("项目名称：{}\n小说主题 / 核心创意：{}\n小说类型：{}\n预计章节数：{}\n每章正文目标字数范围：{}～{} 字\n创作指导：{}\n\n请生成完整故事框架。", input.project_name.trim(), input.core_idea.trim(), input.genre.trim(), input.chapter_count, input.min_chapter_content_word_count, input.max_chapter_content_word_count, if input.guide.trim().is_empty() { "无" } else { input.guide.trim() });
    let messages = vec![
        AiMessage {
            role: "system".to_owned(),
            content: serde_json::json!(system),
        },
        AiMessage {
            role: "user".to_owned(),
            content: serde_json::json!(user),
        },
    ];
    Ok(messages)
}

#[tauri::command]
async fn generate_framework(input: FrameworkGenerationInput) -> Result<FrameworkGenerationResult, String> {
    let messages = framework_messages(&input)?;
    let config = Contract::Framework.config(&input.config);
    let text = request_ai_completion(&config, &messages).await?;
    parse_framework_result(&text)
}

fn parse_outline_result(
    text: &str,
    expected_count: u32,
) -> Result<OutlineGenerationResult, String> {
    parse_outline_batch_result(text, expected_count, 1)
}

fn parse_outline_batch_result(text: &str, expected_count: u32, start_chapter: u32) -> Result<OutlineGenerationResult, String> {
    let cleaned = text
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    let start = cleaned
        .find('{')
        .ok_or_else(|| "AI 返回的大纲格式无效，未找到 JSON 对象。".to_owned())?;
    let end = cleaned
        .rfind('}')
        .ok_or_else(|| "AI 返回的大纲格式无效，JSON 对象不完整。".to_owned())?;
    let result = outline_reply::decode_outline_range(&cleaned[start..=end], expected_count, start_chapter)?;
    if result.chapters.len() != expected_count as usize {
        return Err(format!(
            "AI 返回了 {} 个章节，需要 {} 个，请重试。",
            result.chapters.len(),
            expected_count
        ));
    }
    if result
        .chapters
        .iter()
        .any(|chapter| chapter.title.trim().is_empty() || chapter.outline.trim().is_empty())
    {
        return Err("AI 返回的章节大纲存在空内容，请重试。".to_owned());
    }
    Ok(result)
}

fn format_framework_sections(sections: &HashMap<String, String>) -> String {
    [
        ("coreSeed", "核心种子"),
        ("characterSystem", "角色体系"),
        ("worldview", "世界观"),
        ("plotStructure", "情节架构"),
        ("characterArc", "角色状态"),
    ]
    .into_iter()
    .map(|(key, label)| {
        format!(
            "{}：{}",
            label,
            sections
                .get(key)
                .map(|value| value.trim())
                .filter(|value| !value.is_empty())
                .unwrap_or("（未填写）")
        )
    })
    .collect::<Vec<_>>()
    .join("\n")
}

fn outline_messages(input: &OutlineGenerationInput) -> Result<Vec<AiMessage>, String> {
    if input.project_name.trim().is_empty()
        || input.core_idea.trim().is_empty()
        || input.genre.trim().is_empty()
    {
        return Err("请先填写项目名称、小说主题 / 核心创意和小说类型。".to_owned());
    }
    validate_chapter_content_word_range(
        input.min_chapter_content_word_count,
        input.max_chapter_content_word_count,
    )?;
    if !(1..=1000).contains(&input.chapter_count) {
        return Err("预计章节数需要在 1 到 1000 之间。".to_owned());
    }
    if input
        .framework_sections
        .values()
        .all(|value| value.trim().is_empty())
    {
        return Err("请先完成故事框架，再生成章节大纲。".to_owned());
    }
    let framework = format_framework_sections(&input.framework_sections);
    let batch_context = outline_batch_context(input)?;
    let (_, batch_count) = outline_batch_range(input)?;
    let system = selected_system_prompt(&input.system_prompt, "你是专业的长篇故事策划助手。请根据主题和故事框架，生成严格指定数量的章节大纲。只生成章节大纲，不要写章节正文。章节之间要有连续的故事推进，避免重复。使用简体中文。");
    let system = Contract::Outline.system(system);
    let user = format!("项目名称：{}\n小说主题 / 核心创意：{}\n小说类型：{}\n预计章节数：{}\n每章正文目标字数范围：{}～{} 字\n创作指导：{}\n\n故事框架：\n{}\n\n{}\n\n请严格生成本批 {} 个章节大纲，并遵守系统中的全章节大纲返回协议。本批范围优先于模板中整本一次生成的要求。", input.project_name.trim(), input.core_idea.trim(), input.genre.trim(), input.chapter_count, input.min_chapter_content_word_count, input.max_chapter_content_word_count, if input.guide.trim().is_empty() { "无" } else { input.guide.trim() }, framework, batch_context, batch_count);
    let messages = vec![
        AiMessage {
            role: "system".to_owned(),
            content: serde_json::json!(system),
        },
        AiMessage {
            role: "user".to_owned(),
            content: serde_json::json!(user),
        },
    ];
    Ok(messages)
}

#[tauri::command]
async fn generate_outline(input: OutlineGenerationInput) -> Result<OutlineGenerationResult, String> {
    let messages = outline_messages(&input)?;
    let config = Contract::Outline.config(&input.config);
    let text = request_ai_completion_streaming(&config, &messages).await?;
    let (start, count) = outline_batch_range(&input)?;
    parse_outline_batch_result(&text, count, start)
}

fn parse_single_outline_result(text: &str) -> Result<OutlineChapterResult, String> {
    let cleaned = text
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    let start = cleaned
        .find('{')
        .ok_or_else(|| "AI 返回的本章大纲格式无效，未找到 JSON 对象。".to_owned())?;
    let end = cleaned
        .rfind('}')
        .ok_or_else(|| "AI 返回的本章大纲格式无效，JSON 对象不完整。".to_owned())?;
    let result = outline_reply::decode_single_outline(&cleaned[start..=end])?;
    if result.title.trim().is_empty() || result.outline.trim().is_empty() {
        return Err("AI 返回的本章大纲内容不完整，请重试。".to_owned());
    }
    Ok(result)
}

fn single_outline_messages(input: &SingleOutlineGenerationInput) -> Result<Vec<AiMessage>, String> {
    if input.project_name.trim().is_empty()
        || input.core_idea.trim().is_empty()
        || input.genre.trim().is_empty()
    {
        return Err("请先填写项目名称、小说主题 / 核心创意和小说类型。".to_owned());
    }
    validate_chapter_content_word_range(
        input.min_chapter_content_word_count,
        input.max_chapter_content_word_count,
    )?;
    if !(1..=1000).contains(&input.chapter_count)
        || input.chapter_index == 0
        || input.chapter_index > input.chapter_count
    {
        return Err("章节参数无效，请重新生成完整大纲后再试。".to_owned());
    }
    if input.chapter_title.trim().is_empty() {
        return Err("当前章节标题不能为空。".to_owned());
    }
    if input
        .framework_sections
        .values()
        .all(|value| value.trim().is_empty())
    {
        return Err("请先完成故事框架，再生成本章大纲。".to_owned());
    }
    let framework = format_framework_sections(&input.framework_sections);
    let system = selected_system_prompt(&input.system_prompt, "你是专业的影视与长篇故事策划助手。请只为指定章节重新生成章节大纲。必须保留用户给出的章节标题，不要写章节正文。大纲要与主题、框架和前后章节衔接，避免重复，使用简体中文。");
    let system = Contract::SingleOutline.system(system);
    let user = format!("项目名称：{}\n小说主题 / 核心创意：{}\n小说类型：{}\n总章节数：{}\n每章正文目标字数范围：{}～{} 字\n创作指导：{}\n\n故事框架：\n{}\n\n当前章节：第 {} 章《{}》\n\n前面章节（仅作衔接参考）：\n{}\n\n后面章节（仅作衔接参考）：\n{}\n\n请重新生成当前章节的大纲，保留标题《{}》，并遵守系统中的单章节大纲返回协议。", input.project_name.trim(), input.core_idea.trim(), input.genre.trim(), input.chapter_count, input.min_chapter_content_word_count, input.max_chapter_content_word_count, if input.guide.trim().is_empty() { "无" } else { input.guide.trim() }, framework, input.chapter_index, input.chapter_title.trim(), if input.previous_context.trim().is_empty() { "无" } else { input.previous_context.trim() }, if input.next_context.trim().is_empty() { "无" } else { input.next_context.trim() }, input.chapter_title.trim());
    let messages = vec![
        AiMessage {
            role: "system".to_owned(),
            content: serde_json::json!(system),
        },
        AiMessage {
            role: "user".to_owned(),
            content: serde_json::json!(user),
        },
    ];
    Ok(messages)
}

#[tauri::command]
async fn regenerate_outline_chapter(input: SingleOutlineGenerationInput) -> Result<OutlineChapterResult, String> {
    let messages = single_outline_messages(&input)?;
    let config = Contract::SingleOutline.config(&input.config);
    let text = request_ai_completion(&config, &messages).await?;
    let mut result = parse_single_outline_result(&text)?;
    result.title = input.chapter_title.trim().to_owned();
    Ok(result)
}

fn chapter_content_messages(input: &ChapterContentGenerationInput) -> Result<Vec<AiMessage>, String> {
    if input.core_idea.trim().is_empty() || input.genre.trim().is_empty() {
        return Err("请先填写小说主题 / 核心创意和小说类型。".to_owned());
    }
    if !(1..=1000).contains(&input.chapter_count)
        || input.chapter_index == 0
        || input.chapter_index > input.chapter_count
    {
        return Err("章节参数无效，请重新生成完整大纲后再试。".to_owned());
    }
    validate_chapter_content_word_range(
        input.min_chapter_content_word_count,
        input.max_chapter_content_word_count,
    )?;
    if input.chapter_title.trim().is_empty() || input.chapter_outline.trim().is_empty() {
        return Err("请先完成当前章节大纲，再生成正文。".to_owned());
    }
    if input
        .framework_sections
        .values()
        .all(|value| value.trim().is_empty())
    {
        return Err("请先完成故事框架，再生成正文。".to_owned());
    }
    let framework = format_framework_sections(&input.framework_sections);
    let min_chars = input.min_chapter_content_word_count as usize;
    let max_chars = input.max_chapter_content_word_count as usize;
    let has_detail = !input.detail_outline.trim().is_empty();
    let default_system = if has_detail {
        format!("你是专业的影视剧本与长篇故事写作助手。请根据主题、故事框架和本章细纲，创作当前章节的正文。本章细纲是场景级施工图，是本次写作的首要依据：必须逐一落实其中的场景顺序、在场人物、人物目标、阻碍与转折结果，不得跳场或改写既定事实；细纲只禁止照搬为描写，你要把它扩写为有画面、有对白、有节奏的正文。章节大纲仅作目标与约束参考。只输出正文本身，不包含章节标题、写作说明或额外解释。使用简体中文。严格控制当前章节正文长度，字数范围为 {}～{} 字。", min_chars, max_chars)
    } else {
        format!("你是专业的影视剧本与长篇故事写作助手。请根据主题、故事框架和当前章节大纲，创作当前章节的正文。只输出正文本身，不包含章节标题、写作说明或额外解释。正文要围绕章节大纲展开，人物行动具体，场景和情绪可感知，保持与前后章节的连续性，使用简体中文。严格控制当前章节正文长度，字数范围为 {}～{} 字。", min_chars, max_chars)
    };
    let system = selected_system_prompt(&input.system_prompt, &default_system);
    let previous_contents = clean_chapter_context(&input.previous_chapter_contents);
    let detail_block = if has_detail {
        format!("\n本章细纲（首要依据，必须逐场落实，不得改写既定事实）：\n{}\n", input.detail_outline.trim())
    } else {
        String::new()
    };
    let user = format!("小说主题 / 核心创意：{}\n小说类型：{}\n总章节数：{}\n本章正文字数范围：{}～{} 字\n创作指导：{}\n\n故事框架：\n{}\n\n全部章节大纲（用于保持全书人物、伏笔与情节连续）：\n{}\n\n最近两章完整正文（用于保持文风和细节连续）：\n{}\n\n当前需要生成的章节：第 {} 章《{}》\n当前章节大纲（目标与约束参考）：\n{}{}\n请综合以上全部信息完成当前章节，只返回正文本身，并将正文控制在允许范围内。", input.core_idea.trim(), input.genre.trim(), input.chapter_count, min_chars, max_chars, if input.guide.trim().is_empty() { "无" } else { input.guide.trim() }, framework, if input.all_chapter_outlines.trim().is_empty() { "无" } else { input.all_chapter_outlines.trim() }, if previous_contents.trim().is_empty() { "暂无最近章节正文" } else { previous_contents.trim() }, input.chapter_index, input.chapter_title.trim(), input.chapter_outline.trim(), detail_block);
    let messages = vec![
        AiMessage {
            role: "system".to_owned(),
            content: serde_json::json!(system),
        },
        AiMessage {
            role: "user".to_owned(),
            content: serde_json::json!(user),
        },
    ];
    Ok(messages)
}

#[tauri::command]
async fn generate_chapter_content(input: ChapterContentGenerationInput) -> Result<serde_json::Value, String> {
    let text = generate_chapter_content_raw(input).await?;
    parse_chapter_content_result(&text)
}

async fn generate_chapter_content_raw(input: ChapterContentGenerationInput) -> Result<String, String> {
    let messages = chapter_content_messages(&input)?;
    request_ai_completion_streaming(&input.config, &messages).await
}

fn chapter_script_messages(input: &ChapterScriptGenerationInput) -> Result<Vec<AiMessage>, String> {
    if input.core_idea.trim().is_empty() || input.genre.trim().is_empty() {
        return Err("请先填写小说主题 / 核心创意和小说类型。".to_owned());
    }
    if !(1..=1000).contains(&input.chapter_count)
        || input.chapter_index == 0
        || input.chapter_index > input.chapter_count
    {
        return Err("章节参数无效，请重新生成完整大纲后再试。".to_owned());
    }
    if input.chapter_title.trim().is_empty() || input.chapter_outline.trim().is_empty() {
        return Err("请先完成当前章节大纲，再生成脚本。".to_owned());
    }
    if input.chapter_content.trim().is_empty() {
        return Err("请先生成或填写当前章节正文，再生成脚本。".to_owned());
    }
    if input
        .framework_sections
        .values()
        .all(|value| value.trim().is_empty())
    {
        return Err("请先完成故事框架，再生成脚本。".to_owned());
    }
    let framework = format_framework_sections(&input.framework_sections);
    let system = selected_system_prompt(&input.system_prompt, "你是专业影视编剧。请将指定章节正文改写为可拍摄的影视脚本。必须只返回脚本内容，不要返回 Markdown、JSON、代码块、写作说明或任何额外解释。使用清晰的场景标题、画面与动作描述、人物名加对白、必要的音效或氛围提示。忠于原正文的事件、人物关系、情绪和信息，不要擅自增删关键情节；场次清晰、语言简洁，使用简体中文。");
    let mut user = format!("小说主题 / 核心创意：{}\n小说类型：{}\n总章节数：{}\n创作指导：{}\n\n故事框架：\n{}\n\n当前章节：第 {} 章《{}》\n当前章节大纲：\n{}\n\n当前章节正文（请据此改写，不能遗漏关键事件）：\n{}\n\n前面章节大纲（仅作衔接参考）：\n{}\n\n后面章节大纲（仅作衔接参考）：\n{}", input.core_idea.trim(), input.genre.trim(), input.chapter_count, if input.guide.trim().is_empty() { "无" } else { input.guide.trim() }, framework, input.chapter_index, input.chapter_title.trim(), input.chapter_outline.trim(), input.chapter_content.trim(), if input.previous_context.trim().is_empty() { "无" } else { input.previous_context.trim() }, if input.next_context.trim().is_empty() { "无" } else { input.next_context.trim() });
    if !input.previous_chapter_content.trim().is_empty() {
        user.push_str(&format!(
            "\n\n上一章正文（仅作人物状态与情节衔接参考，不得写入当前章）：\n{}",
            input.previous_chapter_content.trim()
        ));
    }
    if !input.next_chapter_content.trim().is_empty() {
        user.push_str(&format!(
            "\n\n下一章正文（仅作衔接参考，不得提前写入下一章情节）：\n{}",
            input.next_chapter_content.trim()
        ));
    }
    if !input.previous_chapter_script.trim().is_empty() {
        user.push_str(&format!(
            "\n\n上一章脚本（仅供场景格式、人物称呼和情节衔接参考，不得复制到当前章）：\n{}",
            input.previous_chapter_script.trim()
        ));
    }
    if !input.next_chapter_script.trim().is_empty() {
        user.push_str(&format!(
            "\n\n下一章脚本（仅供格式和衔接参考，不得提前写入下一章场景或情节）：\n{}",
            input.next_chapter_script.trim()
        ));
    }
    user.push_str("\n\n请仅根据当前章节正文生成完整影视脚本；相邻章节的正文和脚本仅用于衔接参考，不得复制场景或提前写入后续情节。");
    let messages = vec![
        AiMessage {
            role: "system".to_owned(),
            content: serde_json::json!(system),
        },
        AiMessage {
            role: "user".to_owned(),
            content: serde_json::json!(user),
        },
    ];
    Ok(messages)
}

#[tauri::command]
async fn generate_chapter_script(input: ChapterScriptGenerationInput) -> Result<String, String> {
    let messages = chapter_script_messages(&input)?;
    let script =
        clean_generated_content(&request_ai_completion_streaming(&input.config, &messages).await?);
    if script.is_empty() {
        return Err("AI 没有返回有效脚本，请重试。".to_owned());
    }
    Ok(script)
}

fn image_generation_url(base_url: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    if base.ends_with("/images/generations") {
        base.to_owned()
    } else {
        format!("{base}/images/generations")
    }
}

fn image_chat_url(base_url: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    if base.ends_with("/chat/completions") {
        base.to_owned()
    } else {
        format!("{base}/chat/completions")
    }
}

fn image_ratio(input: &ImageGenerationInput) -> Option<String> {
    input
        .ratio
        .as_deref()
        .map(str::trim)
        .filter(|ratio| {
            matches!(
                *ratio,
                "21:9" | "16:9" | "3:2" | "4:3" | "1:1" | "3:4" | "2:3" | "9:16"
            )
        })
        .map(str::to_owned)
}

fn image_size(input: &ImageGenerationInput) -> Option<String> {
    input
        .image_size
        .as_deref()
        .map(str::trim)
        .map(str::to_ascii_uppercase)
        .filter(|size| matches!(size.as_str(), "1K" | "2K" | "4K"))
}

// 1K / 2K / 4K 是界面中的易懂写法。对于 OpenAI Images 兼容接口，
// 它们映射为生成质量而非像素尺寸：实际尺寸仍由 size 或服务商默认值决定。
fn openai_image_quality(image_size: Option<&str>) -> Option<&'static str> {
    match image_size {
        Some("1K") => Some("low"),
        Some("2K") => Some("medium"),
        Some("4K") => Some("high"),
        _ => None,
    }
}

// OpenAI Images 兼容接口只接受少数固定尺寸。只有比例完全一致时才传 size，
// 不能把 16:9 或 21:9 错误映射为 3:2。
fn openai_image_size(ratio: &str) -> Option<&'static str> {
    match ratio {
        "3:2" => Some("1536x1024"),
        "2:3" => Some("1024x1536"),
        "1:1" => Some("1024x1024"),
        _ => None,
    }
}

fn is_geeknow_image_service(base_url: &str) -> bool {
    reqwest::Url::parse(base_url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_ascii_lowercase))
        .is_some_and(|host| {
            host == "geeknow.ai"
                || host.ends_with(".geeknow.ai")
                || host == "geeknow.top"
                || host.ends_with(".geeknow.top")
        })
}

fn geeknow_reference_model(model: &str) -> bool {
    matches!(
        model,
        "gpt-image-2"
            | "gpt-image-2-pro"
            | "gpt-image-2-vip"
            | "gpt-image-2.5-flare"
            | "gpt-image-2.5-sunburst"
            | "grok-4-2-image"
    ) || model.starts_with("doubao-seedream-")
}

fn geeknow_image_dimensions(
    model: &str,
    ratio: Option<&str>,
    image_size: Option<&str>,
) -> Result<Option<&'static str>, String> {
    if ratio.is_none() && image_size.is_none() {
        return Ok(None);
    }
    let ratio = ratio.unwrap_or("1:1");
    let tier = image_size.unwrap_or(if model == "gpt-image-2-pro" {
        "2K"
    } else {
        "1K"
    });
    let dimensions = if model == "gpt-image-2-vip" {
        match (tier, ratio) {
            ("1K", "1:1") => Some("1024x1024"),
            ("1K", "4:3") => Some("1024x768"),
            ("1K", "3:4") => Some("768x1024"),
            ("1K", "3:2") => Some("1008x672"),
            ("1K", "2:3") => Some("672x1008"),
            ("1K", "16:9") => Some("1280x720"),
            ("1K", "9:16") => Some("720x1280"),
            ("1K", "21:9") => Some("1344x576"),
            ("2K", "1:1") => Some("2048x2048"),
            ("2K", "4:3") => Some("2304x1728"),
            ("2K", "3:4") => Some("1728x2304"),
            ("2K", "3:2") => Some("2496x1664"),
            ("2K", "2:3") => Some("1664x2496"),
            ("2K", "16:9") => Some("2560x1440"),
            ("2K", "9:16") => Some("1440x2560"),
            ("2K", "21:9") => Some("3024x1296"),
            ("4K", "1:1") => Some("2880x2880"),
            ("4K", "4:3") => Some("3264x2448"),
            ("4K", "3:4") => Some("2448x3264"),
            ("4K", "3:2") => Some("3504x2336"),
            ("4K", "2:3") => Some("2336x3504"),
            ("4K", "16:9") => Some("3840x2160"),
            ("4K", "9:16") => Some("2160x3840"),
            ("4K", "21:9") => Some("3808x1632"),
            _ => None,
        }
    } else if model.starts_with("doubao-seedream-") || model == "grok-4-2-image" {
        if image_size.is_some() {
            return Err(format!(
                "GeekNow 模型 {model} 暂不支持当前 1K/2K/4K 质量选项，请设为自动。"
            ));
        }
        match ratio {
            "1:1" => Some("2048x2048"),
            "16:9" => Some("2560x1440"),
            "9:16" => Some("1440x2560"),
            "4:3" => Some("2304x1728"),
            "3:4" => Some("1728x2304"),
            "3:2" => Some("2496x1664"),
            "2:3" => Some("1664x2496"),
            _ => None,
        }
    } else {
        if model == "gpt-image-2" && tier != "1K" {
            return Err(
                "GeekNow 的 gpt-image-2 不支持 2K/4K，请改用 gpt-image-2-pro 或其他高分辨率模型。"
                    .to_owned(),
            );
        }
        if model == "gpt-image-2-pro" && tier == "1K" {
            return Err("GeekNow 的 gpt-image-2-pro 仅支持 2K/4K，请调整质量。".to_owned());
        }
        match (tier, ratio) {
            ("1K", "1:1") => Some("1024x1024"),
            ("1K", "4:3") => Some("1536x1152"),
            ("1K", "3:2") => Some("1536x1024"),
            ("1K", "2:3") => Some("1024x1536"),
            ("1K", "16:9") => Some("1920x1080"),
            ("1K", "9:16") => Some("1080x1920"),
            ("2K", "1:1") => Some("2048x2048"),
            ("2K", "4:3") => Some("2048x1536"),
            ("2K", "3:2") => Some("2560x1712"),
            ("2K", "2:3") => Some("1712x2560"),
            ("2K", "16:9") => Some("2048x1152"),
            ("2K", "9:16") => Some("1152x2048"),
            ("4K", "1:1") => Some("2880x2880"),
            ("4K", "4:3") => Some("3840x2880"),
            ("4K", "3:2") => Some("3840x2560"),
            ("4K", "2:3") => Some("2560x3840"),
            ("4K", "16:9") => Some("3840x2160"),
            ("4K", "9:16") => Some("2160x3840"),
            _ => None,
        }
    };
    dimensions.map(Some).ok_or_else(|| {
        format!("GeekNow 模型 {model} 不支持 {ratio}、{tier} 的组合，请调整比例或质量。")
    })
}

fn video_generation_url(base_url: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    if base.ends_with("/videos") {
        base.to_owned()
    } else {
        format!("{base}/videos")
    }
}

fn video_status_url(base_url: &str, task_id: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    if base.ends_with("/videos") {
        format!("{base}/{task_id}")
    } else {
        format!("{base}/videos/{task_id}")
    }
}

// 新分镜允许写到 30 秒；各家视频接口再按自身上限收紧（H3 等仍为 15 秒）。
fn normalize_video_seconds(value: &str, maximum: u8) -> Result<String, String> {
    let seconds = value
        .trim()
        .parse::<u8>()
        .map_err(|_| format!("视频时长必须是 4 到 {maximum} 秒。"))?;
    if !(4..=maximum).contains(&seconds) {
        return Err(format!("视频时长必须是 4 到 {maximum} 秒。"));
    }
    Ok(seconds.to_string())
}

// GeekNow 的 Grok 1.5 图生视频只接受可公开访问的图片 URL。因此本地
// data URI 要先经 /api/upload/presign 取得对象存储地址，再 PUT 上传。
fn geeknow_upload_presign_url(base_url: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    if base.contains("geeknow.ai")
        || base.contains("td.geeknow.top")
        || base.contains("www.geeknow.top")
    {
        "https://www.geeknow.top/api/upload/presign".to_owned()
    } else if let Some((origin, _)) = base.split_once("/v1") {
        format!("{origin}/api/upload/presign")
    } else {
        format!("{base}/api/upload/presign")
    }
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let mut output = Vec::with_capacity(input.len() * 3 / 4);
    let mut buffer = 0u32;
    let mut bits = 0u8;
    for byte in input.bytes() {
        if byte.is_ascii_whitespace() {
            continue;
        }
        if byte == b'=' {
            break;
        }
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("参考图片编码无效。".to_owned()),
        } as u32;
        buffer = (buffer << 6) | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            output.push(((buffer >> bits) & 0xff) as u8);
            if bits == 0 {
                buffer = 0;
            } else {
                buffer &= (1u32 << bits) - 1;
            }
        }
    }
    Ok(output)
}

fn decode_image_data_url(data_url: &str) -> Result<(String, Vec<u8>), String> {
    let (header, encoded) = data_url
        .split_once(',')
        .ok_or_else(|| "参考图片格式无效。".to_owned())?;
    if !header.starts_with("data:") || !header.to_ascii_lowercase().contains(";base64") {
        return Err("参考图片必须是 Base64 图片数据。".to_owned());
    }
    let mime = header
        .trim_start_matches("data:")
        .split(';')
        .next()
        .filter(|value| !value.is_empty())
        .unwrap_or("image/png")
        .to_owned();
    let bytes = decode_base64(encoded)?;
    if bytes.is_empty() {
        return Err("参考图片内容为空。".to_owned());
    }
    Ok((mime, bytes))
}

async fn upload_geeknow_reference_image(
    client: &reqwest::Client,
    config: &AiConfig,
    data_url: &str,
    index: usize,
) -> Result<String, String> {
    let (mime, bytes) = decode_image_data_url(data_url)?;
    let extension = match mime.as_str() {
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        _ => "png",
    };
    let filename = format!(
        "ai-director-reference-{}-{}.{}",
        Utc::now().timestamp_millis(),
        index + 1,
        extension
    );
    let presign_response = client
        .post(geeknow_upload_presign_url(&config.base_url))
        .bearer_auth(config.api_key.trim())
        .json(
            &serde_json::json!({ "file_name": filename, "content_type": mime, "expires_in": 900 }),
        )
        .send()
        .await
        .map_err(|_| "无法向 GeekNow 申请参考图片上传地址，请检查 API 地址和网络。".to_owned())?;
    let status = presign_response.status();
    let content = presign_response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(response_error(status, content, config.api_key.trim())
            .replace("图片服务", "GeekNow 图片上传服务"));
    }
    let payload: serde_json::Value = serde_json::from_str(&content)
        .map_err(|_| "GeekNow 图片上传服务返回的数据格式无效。".to_owned())?;
    if payload.get("success").and_then(|value| value.as_bool()) == Some(false) {
        let message = payload
            .get("message")
            .and_then(|value| value.as_str())
            .unwrap_or("未知错误");
        return Err(format!("GeekNow 图片上传服务拒绝请求：{message}"));
    }
    let upload_url = payload
        .pointer("/data/upload_url")
        .and_then(|value| value.as_str())
        .ok_or("GeekNow 未返回参考图片上传地址。")?;
    let public_url = payload
        .pointer("/data/public_url")
        .and_then(|value| value.as_str())
        .ok_or("GeekNow 未返回参考图片公网地址。")?
        .to_owned();
    let upload_response = client
        .put(upload_url)
        .header(reqwest::header::CONTENT_TYPE, mime)
        .body(bytes)
        .send()
        .await
        .map_err(|_| "无法上传参考图片到 GeekNow。".to_owned())?;
    if !upload_response.status().is_success() {
        return Err(format!(
            "GeekNow 参考图片上传失败，返回 HTTP {}。",
            upload_response.status().as_u16()
        ));
    }
    Ok(public_url)
}

fn response_error(status: reqwest::StatusCode, detail: String, api_key: &str) -> String {
    let safe_detail = detail
        .replace(api_key, "[已隐藏]")
        .chars()
        .take(700)
        .collect::<String>();
    if safe_detail.trim().is_empty() {
        format!("图片服务返回 HTTP {}。", status.as_u16())
    } else {
        format!("图片服务返回 HTTP {}：{}", status.as_u16(), safe_detail)
    }
}

fn add_image_value(images: &mut Vec<String>, value: &serde_json::Value) {
    if let Some(url) = value.get("url").and_then(|item| item.as_str()) {
        if url.starts_with("https://")
            || url.starts_with("http://")
            || url.starts_with("data:image/")
        {
            images.push(url.to_owned());
        }
    }
    if let Some(encoded) = value.get("b64_json").and_then(|item| item.as_str()) {
        if !encoded.trim().is_empty() {
            images.push(format!("data:image/png;base64,{encoded}"));
        }
    }
    if let Some(encoded) = value.get("b64Json").and_then(|item| item.as_str()) {
        if !encoded.trim().is_empty() {
            images.push(format!("data:image/png;base64,{encoded}"));
        }
    }
    if let Some(image_url) = value.get("image_url") {
        if let Some(url) = image_url.as_str() {
            if url.starts_with("https://")
                || url.starts_with("http://")
                || url.starts_with("data:image/")
            {
                images.push(url.to_owned());
            }
        } else {
            add_image_value(images, image_url);
        }
    }
    if let Some(image_url) = value.get("imageUrl") {
        add_image_value(images, image_url);
    }
}

fn collect_image_urls(value: &serde_json::Value) -> Vec<String> {
    let mut images = Vec::new();
    if let Some(items) = value.get("data").and_then(|item| item.as_array()) {
        for item in items {
            add_image_value(&mut images, item);
        }
    }
    if let Some(items) = value.get("images").and_then(|item| item.as_array()) {
        for item in items {
            add_image_value(&mut images, item);
        }
    }
    if let Some(items) = value.get("results").and_then(|item| item.as_array()) {
        for item in items {
            add_image_value(&mut images, item);
        }
    }
    if let Some(choices) = value.get("choices").and_then(|item| item.as_array()) {
        for choice in choices {
            if let Some(message) = choice.get("message") {
                add_image_value(&mut images, message);
                if let Some(items) = message.get("images").and_then(|item| item.as_array()) {
                    for item in items {
                        add_image_value(&mut images, item);
                    }
                }
                if let Some(parts) = message.get("content").and_then(|item| item.as_array()) {
                    for part in parts {
                        add_image_value(&mut images, part);
                    }
                }
            }
        }
    }
    if let Some(candidates) = value.get("candidates").and_then(|item| item.as_array()) {
        for candidate in candidates {
            if let Some(parts) = candidate
                .pointer("/content/parts")
                .and_then(|item| item.as_array())
            {
                for part in parts {
                    if let Some(inline) = part.get("inlineData").or_else(|| part.get("inline_data"))
                    {
                        if let Some(encoded) = inline.get("data").and_then(|item| item.as_str()) {
                            let mime = inline
                                .get("mimeType")
                                .or_else(|| inline.get("mime_type"))
                                .and_then(|item| item.as_str())
                                .unwrap_or("image/png");
                            if !encoded.trim().is_empty() {
                                images.push(format!("data:{mime};base64,{encoded}"));
                            }
                        }
                    }
                    add_image_value(&mut images, part);
                }
            }
        }
    }
    images.sort();
    images.dedup();
    images
}

fn image_generation_transport_error(error: &reqwest::Error) -> String {
    if error.is_connect() {
        format!("连接图片服务失败：{}", describe_ai_transport_error(error))
    } else if error.is_timeout() {
        "图片生成等待超过 20 分钟；服务商可能仍在处理。请先核对服务商后台结果，不要立即重试，以免重复计费。".to_owned()
    } else {
        format!(
            "图片请求失败：{}。服务商可能已收到任务，请先核对后台结果，避免重复计费。",
            describe_ai_transport_error(error)
        )
    }
}

// 根级 `url` 在部分视频 API（包括 Geeknow）中表示“任务资源地址”，并非
// 成品 MP4。只有结果列表/输出对象中的 url 才能作为下载地址使用。
fn add_video_value(videos: &mut Vec<String>, value: &serde_json::Value, allow_generic_url: bool) {
    for key in [
        "video_url",
        "videoUrl",
        "download_url",
        "downloadUrl",
        "file_url",
        "fileUrl",
    ] {
        if let Some(url) = value.get(key).and_then(|item| item.as_str()) {
            if url.starts_with("https://") || url.starts_with("http://") {
                videos.push(url.to_owned());
            }
        }
    }
    if allow_generic_url {
        if let Some(url) = value.get("url").and_then(|item| item.as_str()) {
            if url.starts_with("https://") || url.starts_with("http://") {
                videos.push(url.to_owned());
            }
        }
    }
    if allow_generic_url {
        if let Some(url) = value.as_str() {
            if url.starts_with("https://") || url.starts_with("http://") {
                videos.push(url.to_owned());
            }
        }
    }
}

fn collect_video_urls(value: &serde_json::Value) -> Vec<String> {
    let mut videos = Vec::new();
    add_video_value(&mut videos, value, false);
    for key in ["data", "results", "result", "videos", "output", "outputs"] {
        if let Some(items) = value.get(key).and_then(|item| item.as_array()) {
            for item in items {
                add_video_value(&mut videos, item, true);
            }
        } else if let Some(item) = value.get(key) {
            // `data` 常是任务对象；其它结果容器的 url 才视为成品链接。
            add_video_value(&mut videos, item, key != "data");
            for nested_key in ["results", "result", "videos", "output", "outputs"] {
                if let Some(nested_items) =
                    item.get(nested_key).and_then(|nested| nested.as_array())
                {
                    for nested in nested_items {
                        add_video_value(&mut videos, nested, true);
                    }
                } else if let Some(nested) = item.get(nested_key) {
                    add_video_value(&mut videos, nested, true);
                }
            }
        }
    }
    videos.sort();
    videos.dedup();
    videos
}

fn video_task_status(value: &serde_json::Value) -> String {
    value
        .get("status")
        .or_else(|| value.get("state"))
        .or_else(|| value.pointer("/data/status"))
        .or_else(|| value.pointer("/data/state"))
        .and_then(|item| item.as_str())
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
}

fn video_task_is_pending(value: &serde_json::Value) -> bool {
    matches!(
        video_task_status(value).as_str(),
        "queued"
            | "pending"
            | "created"
            | "submitted"
            | "running"
            | "processing"
            | "in_progress"
            | "in-progress"
    )
}

fn video_task_id(value: &serde_json::Value) -> Option<&str> {
    value
        .get("id")
        .or_else(|| value.get("task_id"))
        .or_else(|| value.get("taskId"))
        .or_else(|| value.pointer("/data/id"))
        .or_else(|| value.pointer("/data/task_id"))
        .or_else(|| value.pointer("/data/taskId"))
        .and_then(|item| item.as_str())
}

fn video_task_error(value: &serde_json::Value) -> Option<String> {
    let status = video_task_status(value);
    if matches!(
        status.as_str(),
        "failed" | "error" | "cancelled" | "canceled" | "violation"
    ) {
        let detail = value
            .get("error")
            .or_else(|| value.get("message"))
            .and_then(|item| item.as_str())
            .unwrap_or("视频生成任务失败。");
        return Some(format!("视频生成失败：{detail}"));
    }
    None
}

async fn poll_video_task(
    client: &reqwest::Client,
    config: &AiConfig,
    task_id: &str,
) -> Result<Vec<String>, String> {
    for _ in 0..24 {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let response = client
            .get(video_status_url(&config.base_url, task_id))
            .bearer_auth(config.api_key.trim())
            .send()
            .await
            .map_err(|_| "无法查询视频生成进度，请检查网络。".to_owned())?;
        let status = response.status();
        let content = response
            .text()
            .await
            .map_err(|_| "无法读取视频生成进度。".to_owned())?;
        if !status.is_success() {
            return Err(response_error(status, content, config.api_key.trim())
                .replace("图片服务", "视频服务"));
        }
        let payload: serde_json::Value = serde_json::from_str(&content)
            .map_err(|_| "视频服务返回的数据格式无效。".to_owned())?;
        if let Some(error) = video_task_error(&payload) {
            return Err(error);
        }
        // Geeknow 在 queued/processing 阶段返回的是任务 url，不是 MP4 下载地址。
        if !video_task_is_pending(&payload) {
            let videos = collect_video_urls(&payload);
            if !videos.is_empty() {
                return Ok(videos);
            }
        }
    }
    Err(
        "视频任务已创建，但在 2 分钟内没有返回视频。请稍后重新测试或检查服务商任务列表。"
            .to_owned(),
    )
}

async fn cache_video_previews(
    app: &AppHandle,
    client: &reqwest::Client,
    input: &VideoGenerationInput,
    urls: Vec<String>,
) -> Result<Vec<VideoPreview>, String> {
    let config = &input.config;
    let directory = if let Some(project_id) = &input.project_id {
        let projects = read_project_index(app)?;
        let project = projects
            .iter()
            .find(|item| &item.id == project_id)
            .ok_or("未找到项目，无法保存生成视频。")?;
        if !Path::new(&project.path).is_dir() {
            return Err("项目文件夹不存在，无法保存生成视频。".to_owned());
        }
        Path::new(&project.path).join("assets").join("videos")
    } else {
        app_data_directory(app)?.join("video-previews")
    };
    fs::create_dir_all(&directory).map_err(|error| format!("无法创建视频缓存目录：{error}"))?;
    app.asset_protocol_scope()
        .allow_directory(&directory, true)
        .map_err(|error| format!("无法开放视频读取权限：{error}"))?;
    let mut previews = Vec::new();
    for (index, source_url) in urls.into_iter().enumerate() {
        // GeekNow 返回的视频资源可能仍受 API 鉴权保护，下载时也必须携带
        // 与创建任务、查询任务相同的 Bearer Token。
        let mut downloaded: Option<(String, Vec<u8>)> = None;
        let mut last_download_error = String::new();
        for attempt in 0..5 {
            let request = client.get(&source_url);
            let public_yunying_result = input.api_format == "yunying-seedance" &&
                reqwest::Url::parse(&source_url).ok().zip(reqwest::Url::parse(&config.base_url).ok())
                    .is_some_and(|(result, api)| result.origin() != api.origin());
            let request = if config.api_key.trim().is_empty() || public_yunying_result || input.api_format == "manju" {
                request
            } else {
                request.bearer_auth(config.api_key.trim())
            };
            let response = match request.send().await {
                Ok(response) => response,
                Err(error) => {
                    last_download_error = error.to_string();
                    if attempt < 4 {
                        tokio::time::sleep(Duration::from_secs(5)).await;
                        continue;
                    }
                    break;
                }
            };
            let status = response.status();
            if status == reqwest::StatusCode::CONFLICT || status.is_server_error() {
                let detail = response.text().await.unwrap_or_default();
                last_download_error = response_error(status, detail, config.api_key.trim())
                    .replace("图片服务", "视频下载");
                if attempt < 4 {
                    tokio::time::sleep(Duration::from_secs(30)).await;
                    continue;
                }
                break;
            }
            if !status.is_success() {
                let detail = response.text().await.unwrap_or_default();
                return Err(response_error(status, detail, config.api_key.trim())
                    .replace("图片服务", "视频下载"));
            }
            let content_type = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default()
                .to_owned();
            if let Some(length) = response.content_length() {
                if length > 300 * 1024 * 1024 {
                    return Err("生成的视频超过 300MB，无法在测试窗口中缓存播放。".to_owned());
                }
            }
            match response.bytes().await {
                Ok(bytes) => {
                    downloaded = Some((content_type, bytes.to_vec()));
                    break;
                }
                Err(error) => {
                    last_download_error = error.to_string();
                    if attempt < 4 {
                        tokio::time::sleep(Duration::from_secs(5)).await;
                    }
                }
            }
        }
        let (content_type, bytes) = downloaded.ok_or_else(|| {
            if last_download_error.is_empty() {
                "无法读取生成的视频内容，已重试 5 次。".to_owned()
            } else {
                format!("无法读取生成的视频内容，已重试 5 次：{last_download_error}")
            }
        })?;
        if bytes.len() > 300 * 1024 * 1024 {
            return Err("生成的视频超过 300MB，无法在测试窗口中缓存播放。".to_owned());
        }
        let looks_like_video = (input.api_format != "manju" && (content_type.starts_with("video/")
            || content_type.contains("octet-stream")
            ))
            || bytes.get(4..8) == Some(b"ftyp")
            || bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]);
        if !looks_like_video {
            return Err(if content_type.is_empty() {
                "服务返回的链接不是可识别的视频文件。".to_owned()
            } else {
                format!("服务返回的链接不是视频文件（Content-Type: {content_type}）。")
            });
        }
        let extension =
            if content_type.contains("webm") || bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
                "webm"
            } else {
                "mp4"
            };
        let filename = format!(
            "{}-{}-{}-{}-{index}.{extension}",
            if input.project_id.is_some() {
                "video"
            } else {
                "test-video"
            },
            Utc::now().timestamp_millis(),
            std::process::id(),
            NEXT_GENERATED_IMAGE_ID.fetch_add(1, Ordering::Relaxed)
        );
        let path = directory.join(filename);
        project_storage::atomic_write(&path, &bytes)
            .map_err(|error| format!("无法保存生成视频：{error}"))?;
        previews.push(VideoPreview {
            source_url,
            local_path: path.to_string_lossy().into_owned(),
            content_type,
        });
    }
    Ok(previews)
}

#[tauri::command]
async fn generate_test_image(
    app: AppHandle,
    input: ImageGenerationInput,
) -> Result<Vec<String>, String> {
    if input.api_format.trim().eq_ignore_ascii_case("grsai") {
        return Err("Grsai 已从当前版本移除，历史任务无法继续生成。".to_owned());
    }
    if input.api_format == "local-qwen-image" {
        let notify = |status: &str, task_id: &str, message: &str| {
            let _ = app.emit("qwen-image-progress", serde_json::json!({"requestId": input.request_id, "source": input.source, "status": status, "taskId": task_id, "message": message}));
        };
        notify("submitting", "", "正在检查服务并提交图片任务…");
        let result = gradio::generate_qwen_image(&input, &notify).await;
        if let Err(error) = &result {
            notify("error", "", error);
        }
        return result;
    }
    validate_ai_config(&input.config)?;
    let prompt = input.prompt.trim();
    if prompt.is_empty() {
        return Err("图片提示词不能为空。".to_owned());
    }
    let model = input.config.model.trim().to_ascii_lowercase();
    let geeknow_images = input.api_format == "openai-images"
        && is_geeknow_image_service(&input.config.base_url)
        && geeknow_reference_model(&model);
    if !input.reference_images.is_empty() && !geeknow_images {
        return Err(format!("当前图片配置尚未接入多图参考生成（模型：{}），请使用 GeekNow 的 gpt-image-2 系列、Seedream 或 grok-4-2-image。", input.config.model.trim()));
    }
    if input.reference_images.len() > MAX_REFERENCE_IMAGES {
        return Err(format!("最多可使用 {MAX_REFERENCE_IMAGES} 张参考图片。"));
    }
    let ratio = image_ratio(&input);
    let image_size = image_size(&input);
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(20 * 60))
        .build()
        .map_err(|_| "无法初始化图片服务连接。".to_owned())?;
    let response = match input.api_format.as_str() {
        "openai-images" => {
            let mut body = serde_json::json!({ "model": input.config.model.trim(), "prompt": prompt, "n": 1 });
            if geeknow_images {
                if let Some(size) = geeknow_image_dimensions(&model, ratio.as_deref(), image_size.as_deref())? { body["size"] = serde_json::json!(size); }
                if !input.reference_images.is_empty() {
                    let references = input.reference_images.iter().map(|image| {
                        decode_image_data_url(image)?;
                        image.split_once(',').map(|(_, encoded)| encoded).ok_or_else(|| "参考图片格式无效。".to_owned())
                    }).collect::<Result<Vec<_>, _>>()?;
                    body["image"] = serde_json::json!(references);
                }
            } else {
                if let Some(size) = ratio.as_deref().and_then(openai_image_size) { body["size"] = serde_json::json!(size); }
                if let Some(quality) = openai_image_quality(image_size.as_deref()) { body["quality"] = serde_json::json!(quality); }
            }
            client.post(image_generation_url(&input.config.base_url))
                .bearer_auth(input.config.api_key.trim())
                .json(&body)
                .send().await.map_err(|error| image_generation_transport_error(&error))?
        },
        "openai-chat" => client.post(image_chat_url(&input.config.base_url))
            .bearer_auth(input.config.api_key.trim())
            .json(&serde_json::json!({ "model": input.config.model.trim(), "messages": [{ "role": "user", "content": prompt }], "stream": false }))
            .send().await.map_err(|error| image_generation_transport_error(&error))?,
        _ => return Err("不支持的图片接口格式。".to_owned()),
    };
    let status = response.status();
    let payload_text = response.text().await.map_err(|error| {
        if error.is_timeout() {
            image_generation_transport_error(&error)
        } else {
            format!(
                "无法读取图片服务返回结果：{}",
                describe_ai_transport_error(&error)
            )
        }
    })?;
    if !status.is_success() {
        return Err(response_error(status, payload_text, input.config.api_key.trim()));
    }
    let payload: serde_json::Value = serde_json::from_str(&payload_text)
        .map_err(|_| "图片服务返回的数据格式无效。".to_owned())?;
    let images = collect_image_urls(&payload);
    if images.is_empty() {
        return Err(
            "服务已响应，但没有返回可显示的图片。请确认模型支持图片生成，并检查接口格式。"
                .to_owned(),
        );
    }
    Ok(images)
}

fn generated_image_extension(mime: &str, bytes: &[u8]) -> Result<&'static str, String> {
    let mime = mime.to_ascii_lowercase();
    if mime.contains("png") || bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Ok("png");
    }
    if mime.contains("jpeg") || mime.contains("jpg") || bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Ok("jpg");
    }
    if mime.contains("webp")
        || bytes.get(0..4) == Some(b"RIFF") && bytes.get(8..12) == Some(b"WEBP")
    {
        return Ok("webp");
    }
    Err("生成结果不是 PNG、JPG 或 WEBP 图片。".to_owned())
}

async fn read_generated_image_bytes(
    client: &reqwest::Client,
    config: &AiConfig,
    image: &str,
) -> Result<(String, Vec<u8>), String> {
    if image.starts_with("data:image/") {
        return decode_image_data_url(image);
    }
    let response = client
        .get(image)
        .bearer_auth(config.api_key.trim())
        .send()
        .await
        .map_err(|_| "无法下载生成图片，请检查网络或图片链接是否仍有效。".to_owned())?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(
            response_error(status, detail, config.api_key.trim()).replace("图片服务", "图片下载")
        );
    }
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_owned();
    if let Some(length) = response.content_length() {
        if length > 30 * 1024 * 1024 {
            return Err("生成图片超过 30MB，无法保存到项目素材库。".to_owned());
        }
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|_| "无法读取生成图片内容。".to_owned())?
        .to_vec();
    if bytes.len() > 30 * 1024 * 1024 {
        return Err("生成图片超过 30MB，无法保存到项目素材库。".to_owned());
    }
    Ok((mime, bytes))
}

#[tauri::command]
async fn cache_generated_images(
    app: AppHandle,
    input: CacheGeneratedImagesInput,
) -> Result<Vec<CachedGeneratedImage>, String> {
    if input.images.is_empty() {
        return Ok(Vec::new());
    }
    let projects = read_project_index(&app)?;
    let project = projects
        .iter()
        .find(|item| item.id == input.project_id)
        .ok_or("未找到项目，无法保存生成图片。")?;
    let project_directory = PathBuf::from(&project.path);
    if !project_directory.is_dir() {
        return Err("项目文件夹不存在，无法保存生成图片。".to_owned());
    }
    let image_directory = project_directory.join("assets").join("images");
    let thumbnail_directory = project_directory.join("assets").join("thumbnails");
    fs::create_dir_all(&image_directory)
        .map_err(|error| format!("无法创建图片素材目录：{error}"))?;
    fs::create_dir_all(&thumbnail_directory)
        .map_err(|error| format!("无法创建缩略图目录：{error}"))?;
    let assets_directory = fs::canonicalize(project_directory.join("assets"))
        .map_err(|error| format!("无法读取项目素材目录：{error}"))?;
    app.asset_protocol_scope()
        .allow_directory(assets_directory, true)
        .map_err(|error| format!("无法开放项目素材读取权限：{error}"))?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|_| "无法初始化图片下载连接。".to_owned())?;
    let mut cached = Vec::with_capacity(input.images.len());
    for image in &input.images {
        let (mime, bytes) = read_generated_image_bytes(&client, &input.config, image).await?;
        let extension = generated_image_extension(&mime, &bytes)?;
        let decoded = image::ImageReader::new(Cursor::new(bytes.as_slice()))
            .with_guessed_format()
            .map_err(|_| "无法读取生成图片格式。".to_owned())?
            .decode()
            .map_err(|_| "无法生成图片缩略图。")?;
        let thumbnail = decoded.thumbnail(480, 480);
        let mut thumbnail_bytes = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut thumbnail_bytes, 78)
            .encode_image(&thumbnail)
            .map_err(|_| "无法写入图片缩略图。")?;
        let id = format!(
            "image-{}-{}-{}",
            Utc::now().timestamp_millis(),
            std::process::id(),
            NEXT_GENERATED_IMAGE_ID.fetch_add(1, Ordering::Relaxed)
        );
        let original_path = image_directory.join(format!("{id}.{extension}"));
        let thumbnail_path = thumbnail_directory.join(format!("{id}.jpg"));
        let (original_path, byte_size) =
            project_images::store(&project_directory, &original_path, &bytes)?;
        let (reference_path, reference_byte_size) = (None, None);
        fs::write(&thumbnail_path, &thumbnail_bytes)
            .map_err(|error| format!("无法保存图片缩略图：{error}"))?;
        cached.push(CachedGeneratedImage {
            id,
            original_path: original_path.to_string_lossy().into_owned(),
            thumbnail_path: thumbnail_path.to_string_lossy().into_owned(),
            byte_size,
            reference_path,
            reference_byte_size,
        });
    }
    Ok(cached)
}

#[tauri::command]
async fn save_edit_screenshot(
    app: AppHandle,
    input: SaveEditScreenshotInput,
) -> Result<CachedGeneratedImage, String> {
    tauri::async_runtime::spawn_blocking(move || save_edit_screenshot_blocking(app, input))
        .await
        .map_err(|error| format!("保存图片任务失败：{error}"))?
}

fn save_edit_screenshot_blocking(
    app: AppHandle,
    input: SaveEditScreenshotInput,
) -> Result<CachedGeneratedImage, String> {
    let (mime, bytes) = decode_image_data_url(&input.data_url)?;
    save_screenshot_bytes(&app, &input.project_id, &mime, &bytes, input.file_id)
}

fn save_screenshot_bytes(app: &AppHandle, project_id: &str, mime: &str, bytes: &[u8], file_id: Option<String>) -> Result<CachedGeneratedImage, String> {
    let projects = read_project_index(&app)?;
    let project = projects
        .iter()
        .find(|item| item.id == project_id)
        .ok_or("未找到项目，无法保存截图。")?;
    let project_directory = PathBuf::from(&project.path);
    if !project_directory.is_dir() {
        return Err("项目文件夹不存在，无法保存截图。".to_owned());
    }
    let image_directory = project_directory.join("assets").join("images");
    let thumbnail_directory = project_directory.join("assets").join("thumbnails");
    fs::create_dir_all(&image_directory)
        .map_err(|error| format!("无法创建图片素材目录：{error}"))?;
    fs::create_dir_all(&thumbnail_directory)
        .map_err(|error| format!("无法创建缩略图目录：{error}"))?;
    let assets_directory = fs::canonicalize(project_directory.join("assets"))
        .map_err(|error| format!("无法读取项目素材目录：{error}"))?;
    app.asset_protocol_scope()
        .allow_directory(assets_directory, true)
        .map_err(|error| format!("无法开放项目素材读取权限：{error}"))?;
    let extension = generated_image_extension(mime, bytes)?;
    let decoded = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| "无法读取截图格式。".to_owned())?
        .decode()
        .map_err(|_| "无法生成截图缩略图。".to_owned())?;
    let thumbnail = decoded.thumbnail(480, 480);
    let mut thumbnail_bytes = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut thumbnail_bytes, 78)
        .encode_image(&thumbnail)
        .map_err(|_| "无法写入截图缩略图。".to_owned())?;
    let id = if let Some(id) = file_id {
        if !id.starts_with("image-edit-")
            || id.len() > 100
            || !id.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
        {
            return Err("图片编辑副本标识无效。".to_owned());
        }
        id
    } else {
        format!(
            "screenshot-{}-{}-{}",
            Utc::now().timestamp_millis(),
            std::process::id(),
            NEXT_GENERATED_IMAGE_ID.fetch_add(1, Ordering::Relaxed)
        )
    };
    let original_path = image_directory.join(format!("{id}.{extension}"));
    let thumbnail_path = thumbnail_directory.join(format!("{id}.jpg"));
    let (original_path, byte_size) =
        project_images::store(&project_directory, &original_path, &bytes)?;
    fs::write(&thumbnail_path, &thumbnail_bytes)
        .map_err(|error| format!("无法保存截图缩略图：{error}"))?;
    Ok(CachedGeneratedImage {
        id,
        original_path: original_path.to_string_lossy().into_owned(),
        thumbnail_path: thumbnail_path.to_string_lossy().into_owned(),
        byte_size,
        reference_path: None,
        reference_byte_size: None,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CanvasVideoCaptureInput { project_id: String, path: String, time: f64 }

fn capture_canvas_frame_bytes(ffmpeg: &Path, source: &Path, time: f64) -> Result<Vec<u8>, String> {
    if !time.is_finite() || time < 0.0 { return Err("截图时间无效。".to_owned()); }
    let probe = hidden_media_command(ffmpeg).args(["-hide_banner", "-nostdin", "-i"]).arg(source)
        .output().map_err(|e| format!("无法读取视频：{e}"))?;
    let duration = learning_video::parse_duration(&String::from_utf8_lossy(&probe.stderr))?;
    if time > duration + 0.1 { return Err("截图时间超出视频时长。".to_owned()); }
    let mut command = hidden_media_command(ffmpeg);
    command.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
    if time >= duration - 0.001 { command.args(["-sseof", "-0.1"]); } else { command.args(["-ss", &format!("{time:.6}")]); }
    let output = command.arg("-i").arg(source)
        .args(["-map", "0:v:0", "-frames:v", "1", "-an", "-sn", "-f", "image2pipe", "-vcodec", "png", "-"])
        .output().map_err(|e| format!("无法截取视频画面：{e}"))?;
    if !output.status.success() || output.stdout.is_empty() { return Err("无法截取当前画面，请稍微移动播放进度后重试。".to_owned()); }
    Ok(output.stdout)
}

#[tauri::command]
async fn capture_canvas_video_frame(app: AppHandle, input: CanvasVideoCaptureInput) -> Result<CachedGeneratedImage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let projects = read_project_index(&app)?;
        let project = projects.iter().find(|p| p.id == input.project_id).ok_or("未找到当前项目。")?;
        let root = fs::canonicalize(&project.path).map_err(|e| format!("无法读取项目目录：{e}"))?;
        let source = fs::canonicalize(&input.path).map_err(|e| format!("无法读取视频文件：{e}"))?;
        if !source.is_file() || !source.starts_with(&root) { return Err("视频文件不属于当前项目，请重新生成视频。".to_owned()); }
        let bytes = capture_canvas_frame_bytes(&bundled_ffmpeg(&app)?, &source, input.time)?;
        save_screenshot_bytes(&app, &input.project_id, "image/png", &bytes, None)
    }).await.map_err(|e| format!("截图任务失败：{e}"))?
}

#[cfg(test)]
mod canvas_video_capture_tests {
    use super::*;

    #[test]
    fn captures_full_resolution_and_end_frame() {
        let ffmpeg = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let directory = std::env::temp_dir().join(format!("aidy-canvas-capture-{}-{}", std::process::id(), Utc::now().timestamp_millis()));
        fs::create_dir_all(&directory).unwrap();
        let video = directory.join("test.mp4");
        let output = hidden_media_command(&ffmpeg).args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=10:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-y"]).arg(&video).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        for time in [0.3, 1.0] {
            let bytes = capture_canvas_frame_bytes(&ffmpeg, &video, time).unwrap();
            let image = image::load_from_memory(&bytes).unwrap();
            assert_eq!((image.width(), image.height()), (1280, 720));
        }
        assert!(capture_canvas_frame_bytes(&ffmpeg, &video, f64::NAN).is_err());
        let _ = fs::remove_dir_all(directory);
    }
}

#[tauri::command]
async fn generate_test_video(
    app: AppHandle,
    input: VideoGenerationInput,
) -> Result<Vec<VideoPreview>, String> {
    if input.api_format == "manju" {
        return manju::generate(&app, &input).await;
    }
    if input.api_format == "wave2api" {
        return Err("Wave2API 已从当前版本移除，历史 Wave2 任务无法继续查询或下载。".to_owned());
    }
    if input.api_format.trim().eq_ignore_ascii_case("grsai") {
        return Err("Grsai 已从当前版本移除，历史任务无法继续生成。".to_owned());
    }
    if input.api_format == "yunying-seedance" {
        validate_ai_config(&input.config)?;
        let prompt = input.prompt.trim();
        if prompt.is_empty() { return Err("视频提示词不能为空。".to_owned()); }
        if input.reference_images.len() > 9 { return Err("云映最多可使用 9 张参考图片。".to_owned()); }
        let client = reqwest::Client::builder()
            .http1_only()
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(600))
            .build()
            .map_err(|error| format!("无法初始化云映视频服务连接：{error}"))?;
        let id = if let Some(id) = input.task_id.as_deref().filter(|id| !id.trim().is_empty()) {
            id.trim().to_owned()
        } else {
            yunying::submit(&client, &input).await?
        };
        let result = async {
            let url = yunying::poll(&client, &input.config, &id, Duration::from_secs(3), Duration::from_secs(5400)).await?;
            cache_video_previews(&app, &client, &input, vec![url]).await
        }.await;
        return result.map_err(|error| format!("{error}\n云映任务号：{id}。请在请求日志右侧点击“继续查询并下载”，无需重新生成。"));
    }
    if input.api_format == "gradio-minimax-h3" {
        let urls = gradio::generate(&input).await?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(150))
            .build()
            .map_err(|error| error.to_string())?;
        return cache_video_previews(&app, &client, &input, urls).await;
    }
    validate_ai_config(&input.config)?;
    let prompt = input.prompt.trim();
    if prompt.is_empty() {
        return Err("视频提示词不能为空。".to_owned());
    }
    if input.reference_images.len() > MAX_REFERENCE_IMAGES {
        return Err(format!("最多可使用 {MAX_REFERENCE_IMAGES} 张参考图片。"));
    }
    // 为了各视频供应商的统一体验，提示词最多 30 秒；各接口按自身上限收紧。
    let seconds = input
        .seconds
        .as_deref()
        .map(|value| normalize_video_seconds(value, 30))
        .transpose()?;
    // 与 AI 对话使用同一套网络兼容策略。部分国内网络或转发网关会在 HTTP/2
    // 协商时中断连接，显式使用 HTTP/1.1 能避免把这种兼容性问题误报为“无法连接”。
    let client = reqwest::Client::builder()
        .http1_only()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(150))
        .build()
        .map_err(|error| format!("无法初始化视频服务连接：{error}"))?;
    let mut body = serde_json::json!({ "model": input.config.model.trim(), "prompt": prompt });
    if let Some(seconds) = seconds {
        body["seconds"] = serde_json::json!(seconds);
    }
    if let Some(resolution) = input.resolution.as_deref().filter(|value| !value.trim().is_empty()) {
        body["resolution"] = serde_json::json!(resolution);
    }
    if let Some(aspect_ratio) = input
        .aspect_ratio
        .as_deref()
        .filter(|ratio| !ratio.trim().is_empty())
    {
        body["aspect_ratio"] = serde_json::json!(aspect_ratio);
    }
    let reference_images = input
        .reference_images
        .iter()
        .filter(|image| !image.trim().is_empty())
        .collect::<Vec<_>>();
    if !reference_images.is_empty() {
        let mut uploaded_urls = Vec::with_capacity(reference_images.len());
        for (index, image) in reference_images.into_iter().enumerate() {
            uploaded_urls
                .push(upload_geeknow_reference_image(&client, &input.config, image, index).await?);
        }
        body["images"] = serde_json::json!(uploaded_urls);
    }
    let response = client
        .post(video_generation_url(&input.config.base_url))
        .bearer_auth(input.config.api_key.trim())
        .json(&body)
        .send()
        .await
        .map_err(|error| format!("无法连接视频服务：{}", describe_ai_transport_error(&error)))?;
    let status = response.status();
    let content = response
        .text()
        .await
        .map_err(|_| "无法读取视频服务返回结果。".to_owned())?;
    if !status.is_success() {
        return Err(response_error(status, content, input.config.api_key.trim())
            .replace("图片服务", "视频服务"));
    }
    let payload: serde_json::Value =
        serde_json::from_str(&content).map_err(|_| "视频服务返回的数据格式无效。".to_owned())?;
    if let Some(error) = video_task_error(&payload) {
        return Err(error);
    }
    if !video_task_is_pending(&payload) {
        let videos = collect_video_urls(&payload);
        if !videos.is_empty() {
            return cache_video_previews(&app, &client, &input, videos).await;
        }
    }
    let task_id = video_task_id(&payload)
        .ok_or("服务已响应，但未返回视频链接或任务 ID。请确认模型支持文本生成视频。")?;
    let videos = poll_video_task(&client, &input.config, task_id).await?;
    cache_video_previews(&app, &client, &input, videos).await
}

#[tauri::command]
fn recover_generated_video(app: AppHandle, path: String) -> Result<Vec<VideoPreview>, String> {
    let source = PathBuf::from(&path);
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(extension.as_str(), "mp4" | "webm" | "mov" | "mkv") {
        return Err("请选择 MP4、WebM、MOV 或 MKV 视频文件。".to_owned());
    }
    let metadata =
        fs::metadata(&source).map_err(|error| format!("无法读取已生成的视频：{error}"))?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > 300 * 1024 * 1024 {
        return Err("视频文件无效或超过 300MB。".to_owned());
    }
    let directory = app_data_directory(&app)?.join("video-previews");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let destination = directory.join(format!(
        "recovered-video-{}-{}.{}",
        Utc::now().timestamp_millis(),
        NEXT_GENERATED_IMAGE_ID.fetch_add(1, Ordering::Relaxed),
        extension
    ));
    fs::copy(&source, &destination).map_err(|error| format!("无法缓存已生成的视频：{error}"))?;
    Ok(vec![VideoPreview {
        source_url: path,
        local_path: destination.to_string_lossy().into_owned(),
        content_type: if extension == "webm" {
            "video/webm"
        } else {
            "video/mp4"
        }
        .to_owned(),
    }])
}

#[tauri::command]
fn read_image_attachment(path: String) -> Result<ImageAttachment, String> {
    let file_path = PathBuf::from(&path);
    let extension = file_path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mut mime_type = match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => return Err("仅支持 PNG、JPG、JPEG 和 WEBP 图片。".to_owned()),
    };
    let metadata = fs::metadata(&file_path).map_err(|error| format!("无法读取图片：{error}"))?;
    if !metadata.is_file() {
        return Err("所选路径不是文件。".to_owned());
    }
    const MAX_IMAGE_BYTES: u64 = 100 * 1024 * 1024;
    let mut bytes = fs::read(&file_path).map_err(|error| format!("无法读取图片：{error}"))?;
    if bytes.len() as u64 > 20 * 1024 * 1024 {
        if let Some((reduced, extension)) = image_compression::reference_copy(&bytes)? {
            bytes = reduced;
            mime_type = if extension == "png" {
                "image/png"
            } else {
                "image/jpeg"
            };
        }
    }
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err("图片不能超过 100MB。".to_owned());
    }
    Ok(ImageAttachment {
        data_url: format!("data:{mime_type};base64,{}", encode_base64(&bytes)),
        byte_size: bytes.len() as u64,
    })
}

#[tauri::command]
fn read_chat_image_attachment(path: String) -> Result<ImageAttachment, String> {
    let file_path = PathBuf::from(&path);
    let extension = file_path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !["png", "jpg", "jpeg", "webp"].contains(&extension.as_str()) {
        return Err("仅支持 PNG、JPG、JPEG 和 WEBP 图片。".to_owned());
    }
    let metadata = fs::metadata(&file_path).map_err(|error| format!("无法读取图片：{error}"))?;
    if !metadata.is_file() {
        return Err("所选路径不是文件。".to_owned());
    }
    if metadata.len() <= 20 * 1024 * 1024 {
        return read_image_attachment(path);
    }
    let decoded = image::ImageReader::open(&file_path)
        .map_err(|error| format!("无法打开图片：{error}"))?
        .with_guessed_format()
        .map_err(|error| format!("无法识别图片格式：{error}"))?
        .decode()
        .map_err(|error| format!("无法解码图片：{error}"))?;
    let resized = decoded.thumbnail(2048, 2048).to_rgb8();
    let mut bytes = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 85)
        .encode_image(&resized)
        .map_err(|error| format!("无法制作对话图片：{error}"))?;
    if bytes.len() > 20 * 1024 * 1024 {
        return Err("无法将图片缩小到 20MB 以下。".to_owned());
    }
    Ok(ImageAttachment {
        data_url: format!("data:image/jpeg;base64,{}", encode_base64(&bytes)),
        byte_size: bytes.len() as u64,
    })
}

#[tauri::command]
fn read_chat_media_attachment(path: String) -> Result<MediaAttachment, String> {
    let file_path = PathBuf::from(&path);
    let extension = file_path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let (mime_type, format) = match extension.as_str() {
        "mp4" => ("video/mp4", "mp4"),
        "mov" => ("video/quicktime", "mov"),
        "webm" => ("video/webm", "webm"),
        "m4v" => ("video/x-m4v", "m4v"),
        "mp3" => ("audio/mpeg", "mp3"),
        "wav" => ("audio/wav", "wav"),
        "m4a" => ("audio/mp4", "m4a"),
        "ogg" => ("audio/ogg", "ogg"),
        "aac" => ("audio/aac", "aac"),
        "flac" => ("audio/flac", "flac"),
        _ => {
            return Err(
                "仅支持 MP4、MOV、WEBM、M4V、MP3、WAV、M4A、OGG、AAC 和 FLAC 媒体。".to_owned(),
            )
        }
    };
    let metadata = fs::metadata(&file_path).map_err(|error| format!("无法读取媒体：{error}"))?;
    if !metadata.is_file() {
        return Err("所选路径不是文件。".to_owned());
    }
    const MAX_MEDIA_BYTES: u64 = 200 * 1024 * 1024;
    if metadata.len() > MAX_MEDIA_BYTES {
        return Err("音视频附件不能超过 200MB。".to_owned());
    }
    let bytes = fs::read(&file_path).map_err(|error| format!("无法读取媒体：{error}"))?;
    Ok(MediaAttachment {
        data_url: format!("data:{mime_type};base64,{}", encode_base64(&bytes)),
        byte_size: bytes.len() as u64,
        mime_type: mime_type.to_owned(),
        format: format.to_owned(),
    })
}

fn readable_document_text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes)
        .replace("\r\n", "\n")
        .replace('\r', "\n")
}

fn extract_docx_text(path: &Path) -> Result<String, String> {
    let file = fs::File::open(path).map_err(|error| format!("无法读取 Word 文档：{error}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|error| format!("Word 文档格式无效：{error}"))?;
    let mut document = archive
        .by_name("word/document.xml")
        .map_err(|_| "未找到 Word 正文内容。".to_owned())?;
    let mut xml = String::new();
    document
        .read_to_string(&mut xml)
        .map_err(|error| format!("无法读取 Word 正文：{error}"))?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    let mut output = String::new();
    let mut buffer = Vec::new();
    loop {
        match reader.read_event_into(&mut buffer) {
            Ok(Event::Text(value)) => {
                let text = value.xml10_content();
                if !text.trim().is_empty() {
                    if !output.is_empty() && !output.ends_with([' ', '\n']) {
                        output.push(' ');
                    }
                    output.push_str(&text);
                }
            }
            Ok(Event::End(value))
                if value.name().into_inner().ends_with(":p")
                    || value.name().into_inner() == "w:p" =>
            {
                output.push('\n')
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(format!("无法解析 Word 文档：{error}")),
            _ => {}
        }
        buffer.clear();
    }
    Ok(output)
}

fn extract_pdf_text(bytes: &[u8]) -> String {
    let source = String::from_utf8_lossy(bytes);
    let mut output = String::new();
    let mut depth = 0usize;
    let mut escaped = false;
    let mut current = String::new();
    for character in source.chars() {
        if depth == 0 {
            if character == '(' {
                depth = 1;
                current.clear();
            }
            continue;
        }
        if escaped {
            current.push(match character {
                'n' => '\n',
                'r' => '\r',
                't' => '\t',
                other => other,
            });
            escaped = false;
        } else if character == '\\' {
            escaped = true;
        } else if character == '(' {
            depth += 1;
            current.push(character);
        } else if character == ')' {
            depth -= 1;
            if depth == 0 && current.chars().any(|item| item.is_alphanumeric()) {
                if !output.is_empty() {
                    output.push(' ');
                }
                output.push_str(&current);
            } else if depth > 0 {
                current.push(character);
            }
        } else {
            current.push(character);
        }
    }
    output
}

#[tauri::command]
fn read_document_attachment(path: String) -> Result<DocumentAttachment, String> {
    let file_path = PathBuf::from(&path);
    let extension = file_path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let supported = [
        "txt", "md", "markdown", "csv", "json", "log", "xml", "html", "htm", "docx", "pdf",
    ];
    if !supported.contains(&extension.as_str()) {
        return Err("仅支持 TXT、Markdown、CSV、JSON、DOCX 和 PDF 文档。".to_owned());
    }
    let metadata = fs::metadata(&file_path).map_err(|error| format!("无法读取文档：{error}"))?;
    if !metadata.is_file() {
        return Err("所选路径不是文件。".to_owned());
    }
    const MAX_DOCUMENT_BYTES: u64 = 200 * 1024 * 1024;
    if metadata.len() > MAX_DOCUMENT_BYTES {
        return Err("文档不能超过 200MB。".to_owned());
    }
    let text = if extension == "docx" {
        extract_docx_text(&file_path)?
    } else {
        let bytes = fs::read(&file_path).map_err(|error| format!("无法读取文档：{error}"))?;
        if extension == "pdf" {
            extract_pdf_text(&bytes)
        } else {
            readable_document_text(&bytes)
        }
    };
    if text.trim().is_empty() {
        return Err(if extension == "pdf" {
            "PDF 中未提取到可读文字；扫描件或受保护 PDF 需要先进行 OCR。".to_owned()
        } else {
            "文档中没有可读取的文字。".to_owned()
        });
    }
    Ok(DocumentAttachment {
        text,
        byte_size: metadata.len(),
    })
}

#[tauri::command]
fn read_video_attachment_metadata(path: String) -> Result<FileAttachmentMetadata, String> {
    let file_path = PathBuf::from(&path);
    let extension = file_path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !["mp4", "mov", "webm", "m4v"].contains(&extension.as_str()) {
        return Err("仅支持 MP4、MOV、WEBM 和 M4V 视频。".to_owned());
    }
    let metadata = fs::metadata(&file_path).map_err(|error| format!("无法读取视频：{error}"))?;
    if !metadata.is_file() {
        return Err("所选路径不是文件。".to_owned());
    }
    const MAX_VIDEO_BYTES: u64 = 200 * 1024 * 1024;
    if metadata.len() > MAX_VIDEO_BYTES {
        return Err("视频不能超过 200MB。".to_owned());
    }
    Ok(FileAttachmentMetadata {
        byte_size: metadata.len(),
        frame_rate: None,
        bitrate: None,
        has_audio: None,
    })
}

#[tauri::command]
fn read_media_file_metadata(
    app: AppHandle,
    path: String,
) -> Result<FileAttachmentMetadata, String> {
    let file_path = PathBuf::from(path);
    let metadata =
        fs::metadata(&file_path).map_err(|error| format!("无法读取素材文件：{error}"))?;
    if !metadata.is_file() {
        return Err("所选路径不是文件。".to_owned());
    }
    let extension = file_path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let (frame_rate, bitrate, has_audio) =
        if ["mp4", "mov", "webm", "m4v"].contains(&extension.as_str()) {
            match bundled_ffmpeg(&app).and_then(|ffmpeg| {
                hidden_media_command(&ffmpeg)
                    .args(["-hide_banner", "-i"])
                    .arg(&file_path)
                    .output()
                    .map_err(|error| error.to_string())
            }) {
                Ok(probe) => {
                    let output = String::from_utf8_lossy(&probe.stderr);
                    let (frame_rate, bitrate) = parse_video_stream_metadata(&output);
                    (
                        frame_rate,
                        bitrate,
                        Some(
                            output
                                .lines()
                                .any(|line| line.to_ascii_lowercase().contains("audio:")),
                        ),
                    )
                }
                Err(_) => (None, None, None),
            }
        } else if ["mp3", "wav", "m4a", "ogg", "aac", "flac"].contains(&extension.as_str()) {
            (
                None,
                read_audio_stream_bitrate(&app, &file_path).unwrap_or(None),
                Some(true),
            )
        } else {
            (None, None, None)
        };
    Ok(FileAttachmentMetadata {
        byte_size: metadata.len(),
        frame_rate,
        bitrate,
        has_audio,
    })
}

#[tauri::command]
async fn read_video_frame_metadata(
    app: AppHandle,
    path: String,
) -> Result<VideoFrameMetadata, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source = PathBuf::from(path);
        if !source.is_file() {
            return Err("找不到视频素材文件。".to_owned());
        }
        let ffmpeg = bundled_ffmpeg(&app)?;
        let probe = hidden_media_command(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-i"])
            .arg(&source)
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
            .map_err(|error| format!("无法统计视频帧数：{error}"))?;
        if !probe.status.success() {
            return Err(format!(
                "无法统计视频帧数：{}",
                String::from_utf8_lossy(&probe.stderr).trim()
            ));
        }
        let frame_count = String::from_utf8_lossy(&probe.stdout)
            .lines()
            .filter_map(|line| {
                line.strip_prefix("frame=")
                    .and_then(|value| value.trim().parse::<u64>().ok())
            })
            .last()
            .filter(|count| *count > 0)
            .ok_or("未读取到视频帧。")?;
        let (frame_rate, _) = read_video_stream_metadata(&app, &source)?;
        Ok(VideoFrameMetadata {
            frame_count,
            frame_rate,
        })
    })
    .await
    .map_err(|error| format!("视频帧统计任务失败：{error}"))?
}

#[tauri::command]
async fn generate_video_thumbnail(app: AppHandle, path: String, time: Option<f64>) -> Result<String, String> {
    let time = time.unwrap_or(0.1);
    if !time.is_finite() || time < 0.0 {
        return Err("缩略图时间必须是非负秒数。".to_owned());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let source = PathBuf::from(&path);
        let metadata =
            fs::metadata(&source).map_err(|error| format!("无法读取视频素材：{error}"))?;
        if !metadata.is_file() {
            return Err("视频素材文件不存在。".to_owned());
        }
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        path.hash(&mut hasher);
        time.to_bits().hash(&mut hasher);
        metadata.len().hash(&mut hasher);
        metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_nanos())
            .hash(&mut hasher);
        let directory = app_data_directory(&app)?.join("video-thumbnails");
        fs::create_dir_all(&directory)
            .map_err(|error| format!("无法创建视频缩略图目录：{error}"))?;
        let output = directory.join(format!("{:016x}.jpg", hasher.finish()));
        if !output.is_file() || fs::metadata(&output).map(|item| item.len()).unwrap_or(0) == 0 {
            let ffmpeg = bundled_ffmpeg(&app)?;
            let result = hidden_media_command(&ffmpeg)
                .args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-nostdin",
                    "-ss",
                ])
                .arg(time.to_string())
                .arg("-i")
                .arg(&source)
                .args([
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale='min(480,iw)':-2",
                    "-q:v",
                    "5",
                    "-y",
                ])
                .arg(&output)
                .output()
                .map_err(|error| format!("无法生成视频缩略图：{error}"))?;
            if !result.status.success() || !output.is_file() {
                return Err(format!(
                    "无法生成视频缩略图：{}",
                    String::from_utf8_lossy(&result.stderr).trim()
                ));
            }
        }
        app.asset_protocol_scope()
            .allow_file(&output)
            .map_err(|error| format!("无法开放视频缩略图读取权限：{error}"))?;
        Ok(output.to_string_lossy().into_owned())
    })
    .await
    .map_err(|error| format!("视频缩略图任务失败：{error}"))?
}

fn parse_media_bitrate(value: &str, unit: &str) -> Option<u64> {
    let number = value
        .trim_matches(|character: char| !character.is_ascii_digit() && character != '.')
        .parse::<f64>()
        .ok()?;
    let normalized = unit
        .trim_matches(|character: char| !character.is_ascii_alphabetic() && character != '/')
        .to_ascii_lowercase();
    let multiplier = if normalized.starts_with("g") {
        1_000_000_000.0
    } else if normalized.starts_with("m") {
        1_000_000.0
    } else if normalized.starts_with("k") {
        1_000.0
    } else {
        1.0
    };
    Some((number * multiplier).round() as u64)
}

fn parse_video_stream_metadata(output: &str) -> (Option<f64>, Option<u64>) {
    let mut frame_rate = None;
    let mut bitrate = None;
    for line in output
        .lines()
        .filter(|line| line.to_ascii_lowercase().contains("video:"))
    {
        let tokens = line.split_whitespace().collect::<Vec<_>>();
        for index in 1..tokens.len() {
            if tokens[index]
                .trim_matches(|character: char| !character.is_ascii_alphabetic())
                .eq_ignore_ascii_case("fps")
            {
                frame_rate = tokens[index - 1]
                    .trim_matches(|character: char| !character.is_ascii_digit() && character != '.')
                    .parse::<f64>()
                    .ok();
            }
            if tokens[index].to_ascii_lowercase().contains("b/s") {
                bitrate = parse_media_bitrate(tokens[index - 1], tokens[index]);
            }
        }
    }
    (frame_rate, bitrate)
}

fn parse_audio_stream_bitrate(output: &str) -> Option<u64> {
    for line in output
        .lines()
        .filter(|line| line.to_ascii_lowercase().contains("audio:"))
    {
        let tokens = line.split_whitespace().collect::<Vec<_>>();
        for index in 1..tokens.len() {
            if tokens[index].to_ascii_lowercase().contains("b/s") {
                return parse_media_bitrate(tokens[index - 1], tokens[index]);
            }
        }
    }
    None
}

fn read_video_stream_metadata(
    app: &AppHandle,
    path: &Path,
) -> Result<(Option<f64>, Option<u64>), String> {
    let ffmpeg = bundled_ffmpeg(app)?;
    let probe = hidden_media_command(&ffmpeg)
        .args(["-hide_banner", "-i"])
        .arg(path)
        .output()
        .map_err(|error| error.to_string())?;
    Ok(parse_video_stream_metadata(&String::from_utf8_lossy(
        &probe.stderr,
    )))
}

fn read_audio_stream_bitrate(app: &AppHandle, path: &Path) -> Result<Option<u64>, String> {
    let ffmpeg = bundled_ffmpeg(app)?;
    let probe = hidden_media_command(&ffmpeg)
        .args(["-hide_banner", "-i"])
        .arg(path)
        .output()
        .map_err(|error| error.to_string())?;
    Ok(parse_audio_stream_bitrate(&String::from_utf8_lossy(
        &probe.stderr,
    )))
}

fn export_image_name(name: &str) -> String {
    let cleaned = name
        .chars()
        .map(|character| {
            if character.is_control() || "<>:\"/\\|?*".contains(character) {
                '_'
            } else {
                character
            }
        })
        .collect::<String>();
    let cleaned = cleaned.trim().trim_end_matches(['.', ' ']);
    let cleaned = cleaned.chars().take(80).collect::<String>();
    let cleaned = cleaned.trim_end_matches(['.', ' ']);
    if cleaned.is_empty() {
        return "参考素材".to_owned();
    }
    let stem = cleaned
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    if [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ]
    .contains(&stem.as_str())
    {
        format!("_{cleaned}")
    } else {
        cleaned.to_owned()
    }
}

#[tauri::command]
fn export_reference_images(
    directory: String,
    images: Vec<ReferenceImageExport>,
) -> Result<ReferenceImageExportResult, String> {
    let destination =
        fs::canonicalize(directory).map_err(|error| format!("无法读取导出文件夹：{error}"))?;
    if !destination.is_dir() {
        return Err("请选择一个文件夹导出参考素材。".to_owned());
    }
    let mut result = ReferenceImageExportResult {
        exported: 0,
        folders: 0,
        failed: Vec::new(),
    };
    let mut exported_folders = HashSet::new();
    for image in images {
        let label = image
            .shot_label
            .unwrap_or_else(|| format!("{:02}", image.shot_number));
        let digits = label.bytes().take_while(u8::is_ascii_digit).count();
        if label.len() > 64
            || digits == 0
            || !label[digits..]
                .bytes()
                .all(|byte| byte.is_ascii_lowercase())
        {
            result.failed.push(format!("无效镜号 · {}", image.name));
            continue;
        }
        let folder_name = format!("镜号{label}");
        let mut source = None;
        for path in &image.paths {
            if let Ok(bytes) = fs::read(path) {
                if let Ok(extension) = generated_image_extension("", &bytes) {
                    source = Some((extension, bytes));
                    break;
                }
            }
        }
        if source.is_none() {
            if let Some(data_url) = image.data_url.as_deref() {
                if let Ok((mime, bytes)) = decode_image_data_url(data_url) {
                    if let Ok(extension) = generated_image_extension(&mime, &bytes) {
                        source = Some((extension, bytes));
                    }
                }
            }
        }
        let Some((extension, bytes)) = source else {
            result
                .failed
                .push(format!("{folder_name} · {}", image.name));
            continue;
        };
        let shot_directory = destination.join(&folder_name);
        if let Err(error) = fs::create_dir_all(&shot_directory) {
            result
                .failed
                .push(format!("{folder_name} · {}：{error}", image.name));
            continue;
        }
        let base_name = export_image_name(&image.name);
        let mut written = false;
        for index in 1..=10_000 {
            let file_name = if index == 1 {
                format!("{base_name}.{extension}")
            } else {
                format!("{base_name} ({index}).{extension}")
            };
            let path = shot_directory.join(file_name);
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(mut file) => {
                    if let Err(error) = file.write_all(&bytes) {
                        drop(file);
                        let _ = fs::remove_file(&path);
                        result
                            .failed
                            .push(format!("{folder_name} · {}：{error}", image.name));
                    } else {
                        result.exported += 1;
                        exported_folders.insert(folder_name.clone());
                    }
                    written = true;
                    break;
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    result
                        .failed
                        .push(format!("{folder_name} · {}：{error}", image.name));
                    written = true;
                    break;
                }
            }
        }
        if !written {
            result
                .failed
                .push(format!("{folder_name} · {}：重名文件过多", image.name));
        }
    }
    result.folders = exported_folders.len();
    Ok(result)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LibraryAssetExport {
    name: String,
    kind: String,
    source_path: Option<String>,
}

#[tauri::command]
async fn export_library_assets(directory: String, assets: Vec<LibraryAssetExport>) -> Result<LibraryImageExportResult, String> {
    tauri::async_runtime::spawn_blocking(move || export_library_assets_to_directory(directory, assets))
        .await.map_err(|error| error.to_string())?
}

fn export_library_assets_to_directory(directory: String, assets: Vec<LibraryAssetExport>) -> Result<LibraryImageExportResult, String> {
    let destination = fs::canonicalize(directory).map_err(|error| format!("无法读取导出文件夹：{error}"))?;
    if !destination.is_dir() { return Err("请选择一个文件夹导出素材。".to_owned()); }
    let mut result = LibraryImageExportResult { exported: 0, failed: Vec::new() };
    for asset in assets {
        let Some(source_path) = asset.source_path else {
            result.failed.push(format!("{}：没有本地原文件", asset.name));
            continue;
        };
        let source = PathBuf::from(source_path);
        let mut input = match fs::File::open(&source) {
            Ok(file) => file,
            Err(error) => { result.failed.push(format!("{}：无法读取原文件（{error}）", asset.name)); continue; }
        };
        let source_extension = source.extension().and_then(|value| value.to_str()).filter(|value| !value.is_empty() && value.chars().all(|c| c.is_ascii_alphanumeric()));
        let extension = if asset.kind == "image" {
            use std::io::{Read, Seek, SeekFrom};
            let mut header = [0u8; 32];
            let count = match input.read(&mut header) {
                Ok(count) => count,
                Err(error) => { result.failed.push(format!("{}：无法读取原文件（{error}）", asset.name)); continue; }
            };
            if let Err(error) = input.seek(SeekFrom::Start(0)) { result.failed.push(format!("{}：无法读取原文件（{error}）", asset.name)); continue; }
            match image::guess_format(&header[..count]) {
                Ok(image::ImageFormat::Png) => Some("png"),
                Ok(image::ImageFormat::Jpeg) => Some("jpg"),
                Ok(image::ImageFormat::WebP) => Some("webp"),
                _ => source_extension,
            }
        } else { source_extension };
        let mut base_name = export_image_name(&asset.name);
        if let Some((stem, suffix)) = base_name.rsplit_once('.') {
            if extension.is_some_and(|ext| suffix.eq_ignore_ascii_case(ext)) || (asset.kind == "image" && ["png", "jpg", "jpeg", "webp"].contains(&suffix.to_ascii_lowercase().as_str())) {
                base_name = stem.to_owned();
            }
        }
        let mut written = false;
        for index in 1..=10_000 {
            let suffix = if index == 1 { String::new() } else { format!(" ({index})") };
            let ext = extension.map(|value| format!(".{value}")).unwrap_or_default();
            let path = destination.join(format!("{base_name}{suffix}{ext}"));
            match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(mut output) => {
                    if let Err(error) = std::io::copy(&mut input, &mut output) {
                        drop(output); let _ = fs::remove_file(&path);
                        result.failed.push(format!("{}：写入失败（{error}）", asset.name));
                    } else { result.exported += 1; }
                    written = true; break;
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => { result.failed.push(format!("{}：导出失败（{error}）", asset.name)); written = true; break; }
            }
        }
        if !written { result.failed.push(format!("{}：重名文件过多", asset.name)); }
    }
    Ok(result)
}

#[tauri::command]
async fn export_library_images(
    directory: String,
    images: Vec<LibraryImageExport>,
) -> Result<LibraryImageExportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        export_library_images_to_directory(directory, images)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn export_library_images_to_directory(
    directory: String,
    images: Vec<LibraryImageExport>,
) -> Result<LibraryImageExportResult, String> {
    let destination =
        fs::canonicalize(directory).map_err(|error| format!("无法读取导出文件夹：{error}"))?;
    if !destination.is_dir() {
        return Err("请选择一个文件夹导出图片。".to_owned());
    }
    let mut result = LibraryImageExportResult {
        exported: 0,
        failed: Vec::new(),
    };
    for image in images {
        let Some(source_path) = image.source_path else {
            result.failed.push(format!("{}：没有本地原图", image.name));
            continue;
        };
        let source = PathBuf::from(source_path);
        let bytes = match fs::read(&source) {
            Ok(bytes) => bytes,
            Err(error) => {
                result
                    .failed
                    .push(format!("{}：无法读取原图（{error}）", image.name));
                continue;
            }
        };
        let extension = match image::guess_format(&bytes) {
            Ok(image::ImageFormat::Png) => "png",
            Ok(image::ImageFormat::Jpeg) => "jpg",
            Ok(image::ImageFormat::WebP) => "webp",
            _ => {
                result
                    .failed
                    .push(format!("{}：无法识别原图格式", image.name));
                continue;
            }
        };
        let mut base_name = export_image_name(&image.name);
        if let Some((stem, suffix)) = base_name.rsplit_once('.') {
            if ["png", "jpg", "jpeg", "webp"].contains(&suffix.to_ascii_lowercase().as_str()) {
                base_name = stem.to_owned();
            }
        }
        let mut written = false;
        for index in 1..=10_000 {
            let file_name = if index == 1 {
                format!("{base_name}.{extension}")
            } else {
                format!("{base_name} ({index}).{extension}")
            };
            let path = destination.join(file_name);
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(mut file) => {
                    if let Err(error) = file.write_all(&bytes) {
                        drop(file);
                        let _ = fs::remove_file(&path);
                        result
                            .failed
                            .push(format!("{}：写入失败（{error}）", image.name));
                    } else {
                        result.exported += 1;
                    }
                    written = true;
                    break;
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    result
                        .failed
                        .push(format!("{}：导出失败（{error}）", image.name));
                    written = true;
                    break;
                }
            }
        }
        if !written {
            result.failed.push(format!("{}：重名文件过多", image.name));
        }
    }
    Ok(result)
}

#[cfg(test)]
mod reference_export_tests {
    use super::*;

    #[test]
    fn library_asset_export_copies_mixed_originals_and_reports_missing() {
        let directory = std::env::temp_dir().join(format!("aidy-assets-{}-{}", std::process::id(), Utc::now().timestamp_nanos_opt().unwrap()));
        fs::create_dir(&directory).unwrap();
        let output = directory.join("output");
        fs::create_dir(&output).unwrap();
        let sources = [("image.jpg", b"\x89PNG\r\n\x1a\noriginal".as_slice(), "image"), ("movie.mp4", b"video bytes".as_slice(), "video"), ("sound.wav", b"audio bytes".as_slice(), "audio")];
        let mut assets = Vec::new();
        for (filename, bytes, kind) in sources {
            let source = directory.join(filename);
            fs::write(&source, bytes).unwrap();
            assets.push(LibraryAssetExport { name: "同名".into(), kind: kind.into(), source_path: Some(source.to_string_lossy().into_owned()) });
        }
        assets.push(LibraryAssetExport { name: "缺失".into(), kind: "video".into(), source_path: None });
        fs::write(output.join("同名.mp4"), b"existing").unwrap();
        let result = export_library_assets_to_directory(output.to_string_lossy().into_owned(), assets).unwrap();
        assert_eq!(result.exported, 3);
        assert_eq!(result.failed.len(), 1);
        assert_eq!(fs::read(output.join("同名.png")).unwrap(), b"\x89PNG\r\n\x1a\noriginal");
        assert_eq!(fs::read(output.join("同名 (2).mp4")).unwrap(), b"video bytes");
        assert_eq!(fs::read(output.join("同名.mp4")).unwrap(), b"existing");
        assert_eq!(fs::read(output.join("同名.wav")).unwrap(), b"audio bytes");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn library_export_preserves_originals_names_and_existing_files() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-library-export-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir(&directory).unwrap();
        let source = directory.join("source.jpg");
        let bytes = b"\x89PNG\r\n\x1a\noriginal bytes";
        fs::write(&source, bytes).unwrap();
        fs::write(directory.join("裴北棠.png"), b"existing").unwrap();
        let image = |name: &str| LibraryImageExport {
            name: name.to_owned(),
            source_path: Some(source.to_string_lossy().into_owned()),
        };
        let result = export_library_images_to_directory(
            directory.to_string_lossy().into_owned(),
            vec![
                image("裴北棠"),
                image("裴北棠"),
                image("裴北棠 · 版本 2"),
                image("新名字.jpg"),
                image("CON"),
                image("../非法:名称"),
                LibraryImageExport {
                    name: "原图缺失".to_owned(),
                    source_path: Some(directory.join("missing.png").to_string_lossy().into_owned()),
                },
                LibraryImageExport {
                    name: "未归档".to_owned(),
                    source_path: None,
                },
            ],
        )
        .unwrap();
        assert_eq!(result.exported, 6);
        assert_eq!(result.failed.len(), 2);
        assert_eq!(fs::read(directory.join("裴北棠.png")).unwrap(), b"existing");
        for name in [
            "裴北棠 (2).png",
            "裴北棠 (3).png",
            "裴北棠 · 版本 2.png",
            "新名字.png",
            "_CON.png",
            ".._非法_名称.png",
        ] {
            assert_eq!(fs::read(directory.join(name)).unwrap(), bytes);
        }
        // Exporting into the source folder cannot overwrite the source either.
        let result = export_library_images_to_directory(
            directory.to_string_lossy().into_owned(),
            vec![image("source.jpg")],
        )
        .unwrap();
        assert_eq!(result.exported, 1);
        assert_eq!(fs::read(&source).unwrap(), bytes);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn library_export_rejects_invalid_data_and_destination() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-library-export-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir(&directory).unwrap();
        let source = directory.join("broken.png");
        fs::write(&source, b"not an image").unwrap();
        let result = export_library_images_to_directory(
            directory.to_string_lossy().into_owned(),
            vec![LibraryImageExport {
                name: "坏图片".to_owned(),
                source_path: Some(source.to_string_lossy().into_owned()),
            }],
        )
        .unwrap();
        assert_eq!(result.exported, 0);
        assert_eq!(result.failed.len(), 1);
        assert!(!directory.join("坏图片.png").exists());
        assert!(
            export_library_images_to_directory(source.to_string_lossy().into_owned(), vec![]).is_err()
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn parses_video_bitrate_without_using_audio_bitrate() {
        let output = "Stream #0:0: Video: h264, 1470x630, 24 fps, 4886 kb/s\nStream #0:1: Audio: aac, 129 kb/s";
        let (frame_rate, bitrate) = parse_video_stream_metadata(output);
        assert_eq!(frame_rate, Some(24.0));
        assert_eq!(bitrate, Some(4_886_000));
    }

    #[test]
    fn parses_audio_stream_bitrate() {
        let output = "Stream #0:0: Audio: aac, 48000 Hz, stereo, fltp, 192 kb/s";
        assert_eq!(parse_audio_stream_bitrate(output), Some(192_000));
    }

    #[test]
    fn audio_export_effects_accept_interpolated_keyframes() {
        let ffmpeg = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        let frames = vec![
            EditExportAudioKeyframe {
                time: 0.0,
                volume_db: Some(-12.0),
                fade_in: Some(0.2),
                fade_out: None,
            },
            EditExportAudioKeyframe {
                time: 0.5,
                volume_db: Some(6.0),
                fade_in: None,
                fade_out: Some(0.2),
            },
        ];
        let filter = format!(
            "[0:a]{}anull[out]",
            edit_export_audio_effects(0.0, 0.0, 0.0, &frames, 1.0)
        );
        let output = hidden_media_command(&ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-filter_complex",
                &filter,
                "-map",
                "[out]",
                "-f",
                "null",
                "-",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[test]
    fn exports_original_without_overwriting_existing_name() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-reference-export-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir(&directory).unwrap();
        let source = directory.join("source.png");
        let shot_directory = directory.join("镜号01");
        fs::create_dir(&shot_directory).unwrap();
        let existing = shot_directory.join("角色_阿明.png");
        let exported = shot_directory.join("角色_阿明 (2).png");
        let bytes = b"\x89PNG\r\n\x1a\noriginal";
        fs::write(&source, bytes).unwrap();
        fs::write(&existing, b"existing").unwrap();

        let result = export_reference_images(
            directory.to_string_lossy().into_owned(),
            vec![ReferenceImageExport {
                shot_number: 1,
                shot_label: None,
                name: "角色/阿明".to_owned(),
                paths: vec![source.to_string_lossy().into_owned()],
                data_url: None,
            }],
        )
        .unwrap();
        assert_eq!(result.exported, 1);
        assert_eq!(result.folders, 1);
        assert!(result.failed.is_empty());
        assert_eq!(fs::read(&existing).unwrap(), b"existing");
        assert_eq!(fs::read(&exported).unwrap(), bytes);

        fs::remove_file(source).unwrap();
        fs::remove_file(existing).unwrap();
        fs::remove_file(exported).unwrap();
        fs::remove_dir(shot_directory).unwrap();
        fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn exports_shared_image_per_shot_without_empty_folder() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-reference-export-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir(&directory).unwrap();
        let source = directory.join("source.png");
        let bytes = b"\x89PNG\r\n\x1a\nshared";
        fs::write(&source, bytes).unwrap();
        let image = |shot_number| ReferenceImageExport {
            shot_number,
            shot_label: None,
            name: "场景 · 药铺".to_owned(),
            paths: vec![source.to_string_lossy().into_owned()],
            data_url: None,
        };
        let result = export_reference_images(
            directory.to_string_lossy().into_owned(),
            vec![
                image(1),
                ReferenceImageExport {
                    shot_number: 2,
                    shot_label: None,
                    name: "缺失素材".to_owned(),
                    paths: vec![],
                    data_url: None,
                },
                image(3),
            ],
        )
        .unwrap();
        assert_eq!(result.exported, 2);
        assert_eq!(result.folders, 2);
        assert_eq!(result.failed.len(), 1);
        assert_eq!(
            fs::read(directory.join("镜号01").join("场景 · 药铺.png")).unwrap(),
            bytes
        );
        assert!(!directory.join("镜号02").exists());
        assert_eq!(
            fs::read(directory.join("镜号03").join("场景 · 药铺.png")).unwrap(),
            bytes
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn avoids_windows_reserved_names() {
        assert_eq!(export_image_name("CON"), "_CON");
        assert_eq!(export_image_name("LPT1.test"), "_LPT1.test");
    }

    #[test]
    fn exports_supplements_to_distinct_folders_and_rejects_invalid_labels() {
        let directory = std::env::temp_dir().join(format!(
            "aidy-reference-supplements-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir(&directory).unwrap();
        let source = directory.join("source.png");
        let bytes = b"\x89PNG\r\n\x1a\nshared";
        fs::write(&source, bytes).unwrap();
        let mut images = Vec::new();
        for label in [
            "01",
            "01a",
            "01b",
            "02",
            "../../outside",
            "01/extra",
            "01A",
            "01a💡",
        ] {
            images.push(ReferenceImageExport {
                shot_number: 1,
                shot_label: Some(label.to_owned()),
                name: "参考图".to_owned(),
                paths: vec![source.to_string_lossy().into_owned()],
                data_url: None,
            });
        }
        let result =
            export_reference_images(directory.to_string_lossy().into_owned(), images).unwrap();
        assert_eq!(result.exported, 4);
        assert_eq!(result.folders, 4);
        assert_eq!(result.failed.len(), 4);
        for label in ["01", "01a", "01b", "02"] {
            assert_eq!(
                fs::read(directory.join(format!("镜号{label}")).join("参考图.png")).unwrap(),
                bytes
            );
        }
        fs::remove_dir_all(directory).unwrap();
    }
}

fn bundled_ffmpeg(app: &AppHandle) -> Result<PathBuf, String> {
    let bundled = app
        .path()
        .resolve("binaries/ffmpeg.exe", BaseDirectory::Resource)
        .map_err(|error| error.to_string())?;
    if bundled.is_file() {
        return Ok(bundled);
    }
    #[cfg(debug_assertions)]
    {
        let development = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg.exe");
        if development.is_file() {
            return Ok(development);
        }
    }
    Err("未找到随应用提供的 FFmpeg，无法转换 HEVC 视频。".to_owned())
}

fn hidden_media_command(executable: &Path) -> Command {
    let mut command = Command::new(executable);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command
}

fn render_chunked_reverse(
    ffmpeg: &Path,
    source: &Path,
    output: &Path,
    start_frame: u64,
    frame_count: u64,
    source_start: f64,
    source_duration: f64,
    max_width: Option<u32>,
) -> Result<(), String> {
    let probe = hidden_media_command(ffmpeg)
        .args(["-hide_banner", "-i"])
        .arg(source)
        .output()
        .map_err(|error| error.to_string())?;
    let has_audio = String::from_utf8_lossy(&probe.stderr)
        .to_ascii_lowercase()
        .contains("audio:");
    let fps = frame_count as f64 / source_duration;
    let frames_per_part = (fps * 8.0).round().max(1.0) as u64;
    let parts_dir = output.with_extension(format!(
        "parts-{}",
        Utc::now().timestamp_nanos_opt().unwrap_or_default()
    ));
    fs::create_dir_all(&parts_dir).map_err(|error| format!("无法创建倒放临时目录：{error}"))?;
    let mut created = Vec::new();
    let result = (|| {
        let mut remaining = frame_count;
        let mut part_index = 0;
        let mut list = String::new();
        while remaining > 0 {
            let part_frames = remaining.min(frames_per_part);
            let offset = remaining - part_frames;
            let first = start_frame.checked_add(offset).ok_or("倒放帧范围无效。")?;
            let last = first.checked_add(part_frames).ok_or("倒放帧范围无效。")?;
            let audio_start = source_start + source_duration * offset as f64 / frame_count as f64;
            let audio_duration = source_duration * part_frames as f64 / frame_count as f64;
            let name = format!("part-{part_index:05}.mkv");
            let part = parts_dir.join(&name);
            created.push(part.clone());
            let scale = max_width
                .map(|width| format!(",scale='min({width},iw)':-2"))
                .unwrap_or_default();
            let video_filter = format!("[0:v]trim=start_frame={first}:end_frame={last}{scale},reverse,setpts=N/({fps:.8}*TB)[v]");
            let audio_filter = format!("[0:a]atrim=start={audio_start:.6}:duration={audio_duration:.6},areverse,asetpts=PTS-STARTPTS[a]");
            let filter = if has_audio {
                format!("{video_filter};{audio_filter}")
            } else {
                video_filter
            };
            let mut command = hidden_media_command(ffmpeg);
            command
                .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-i"])
                .arg(source)
                .args(["-filter_complex", &filter, "-map", "[v]"]);
            if has_audio {
                command.args(["-map", "[a]", "-c:a", "pcm_s16le"]);
            } else {
                command.arg("-an");
            }
            let encoded = command
                .args([
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    if max_width.is_some() { "24" } else { "18" },
                    "-pix_fmt",
                    "yuv420p",
                    "-fps_mode",
                    "passthrough",
                    "-y",
                ])
                .arg(&part)
                .output()
                .map_err(|error| format!("无法生成倒放分段：{error}"))?;
            if !encoded.status.success()
                || !fs::metadata(&part)
                    .map(|item| item.len() > 0)
                    .unwrap_or(false)
            {
                return Err(format!(
                    "倒放分段失败：{}",
                    String::from_utf8_lossy(&encoded.stderr).trim()
                ));
            }
            list.push_str(&format!("file '{name}'\n"));
            remaining = offset;
            part_index += 1;
        }
        let list_path = parts_dir.join("parts.txt");
        created.push(list_path.clone());
        fs::write(&list_path, list).map_err(|error| format!("无法写入倒放分段列表：{error}"))?;
        let mut join = hidden_media_command(ffmpeg);
        join.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
        ])
        .arg(&list_path)
        .args(["-c:v", "copy"]);
        if has_audio {
            join.args(["-c:a", "aac", "-b:a", "160k"]);
        } else {
            join.arg("-an");
        }
        let joined = join
            .args(["-movflags", "+faststart", "-y"])
            .arg(output)
            .output()
            .map_err(|error| format!("无法拼接倒放分段：{error}"))?;
        if !joined.status.success()
            || !fs::metadata(output)
                .map(|item| item.len() > 0)
                .unwrap_or(false)
        {
            return Err(format!(
                "倒放分段拼接失败：{}",
                String::from_utf8_lossy(&joined.stderr).trim()
            ));
        }
        Ok(())
    })();
    for file in created {
        let _ = fs::remove_file(file);
    }
    let _ = fs::remove_dir(&parts_dir);
    if result.is_err() {
        let _ = fs::remove_file(output);
    }
    result
}

#[tauri::command]
async fn prepare_reverse_edit_preview(
    app: AppHandle,
    project_id: String,
    path: String,
    source_start_frame: u64,
    frame_count: u64,
    source_start: f64,
    source_duration: f64,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if frame_count == 0
            || !source_start.is_finite()
            || source_start < 0.0
            || !source_duration.is_finite()
            || source_duration <= 0.0
        {
            return Err("倒放片段的源区间无效。".to_owned());
        }
        let projects = read_project_index(&app)?;
        let project = projects
            .iter()
            .find(|item| item.id == project_id)
            .ok_or("未找到当前项目。")?;
        let project_dir = fs::canonicalize(&project.path)
            .map_err(|error| format!("无法读取项目目录：{error}"))?;
        let source =
            fs::canonicalize(&path).map_err(|error| format!("无法读取视频素材：{error}"))?;
        if !source.is_file() || !source.starts_with(&project_dir) {
            return Err("只能预处理当前项目的视频。".to_owned());
        }
        let metadata = fs::metadata(&source).map_err(|error| error.to_string())?;
        use std::hash::{Hash, Hasher};
        let mut hash = std::collections::hash_map::DefaultHasher::new();
        "chunked-reverse-v1".hash(&mut hash);
        source.hash(&mut hash);
        metadata.len().hash(&mut hash);
        metadata.modified().ok().hash(&mut hash);
        source_start_frame.hash(&mut hash);
        frame_count.hash(&mut hash);
        source_start.to_bits().hash(&mut hash);
        source_duration.to_bits().hash(&mut hash);
        let directory = app
            .path()
            .app_cache_dir()
            .map_err(|error| error.to_string())?
            .join("reverse-previews");
        fs::create_dir_all(&directory).map_err(|error| format!("无法创建倒放缓存：{error}"))?;
        let output = directory.join(format!("{:016x}.mp4", hash.finish()));
        if fs::metadata(&output)
            .map(|item| item.len() > 0)
            .unwrap_or(false)
        {
            app.asset_protocol_scope()
                .allow_file(&output)
                .map_err(|error| error.to_string())?;
            return Ok(output.to_string_lossy().into_owned());
        }
        let ffmpeg = bundled_ffmpeg(&app)?;
        let temporary = directory.join(format!(
            "{:016x}-{}.tmp.mp4",
            hash.finish(),
            Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        render_chunked_reverse(
            &ffmpeg,
            &source,
            &temporary,
            source_start_frame,
            frame_count,
            source_start,
            source_duration,
            Some(960),
        )?;
        if fs::metadata(&output)
            .map(|item| item.len() > 0)
            .unwrap_or(false)
        {
            let _ = fs::remove_file(&temporary);
        } else {
            if output.exists() {
                fs::remove_file(&output)
                    .map_err(|error| format!("无法替换损坏的倒放缓存：{error}"))?;
            }
            fs::rename(&temporary, &output)
                .map_err(|error| format!("无法保存倒放缓存：{error}"))?;
        }
        app.asset_protocol_scope()
            .allow_file(&output)
            .map_err(|error| error.to_string())?;
        Ok(output.to_string_lossy().into_owned())
    })
    .await
    .map_err(|error| format!("倒放任务失败：{error}"))?
}

fn ensure_compatible_video_path(app: &AppHandle, source: &Path) -> Result<PathBuf, String> {
    let ffmpeg = bundled_ffmpeg(app)?;
    let probe = hidden_media_command(&ffmpeg)
        .args(["-hide_banner", "-i"])
        .arg(source)
        .output()
        .map_err(|error| format!("无法检测视频编码：{error}"))?;
    let details = String::from_utf8_lossy(&probe.stderr).to_ascii_lowercase();
    if !details.contains("video:") {
        return Err("无法读取视频轨道，导入已取消。".to_owned());
    }
    if !details.lines().any(|line| line.contains("video: hevc")) {
        return Ok(source.to_path_buf());
    }

    let stem = source
        .file_stem()
        .and_then(|value| value.to_str())
        .ok_or("视频文件名无效。")?;
    let compatible = source.with_file_name(format!("{stem}.h264.mp4"));
    if compatible.is_file()
        && fs::metadata(&compatible)
            .map(|item| item.len() > 0)
            .unwrap_or(false)
    {
        return Ok(compatible);
    }
    let temporary = source.with_file_name(format!(
        "{stem}.h264-{}.tmp.mp4",
        Utc::now().timestamp_millis()
    ));
    let result = hidden_media_command(&ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-i"])
        .arg(source)
        .args([
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-movflags",
            "+faststart",
            "-y",
        ])
        .arg(&temporary)
        .output()
        .map_err(|error| format!("无法启动 HEVC 转换：{error}"))?;
    if !result.status.success()
        || !fs::metadata(&temporary)
            .map(|item| item.len() > 0)
            .unwrap_or(false)
    {
        let _ = fs::remove_file(&temporary);
        let detail = String::from_utf8_lossy(&result.stderr);
        return Err(format!("HEVC 转换失败：{}", detail.trim()));
    }
    if let Err(error) = fs::rename(&temporary, &compatible) {
        let _ = fs::remove_file(&temporary);
        return Err(format!("无法保存兼容视频：{error}"));
    }
    Ok(compatible)
}

#[tauri::command]
async fn ensure_compatible_edit_video(
    app: AppHandle,
    project_id: String,
    path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let projects = read_project_index(&app)?;
        let project = projects
            .iter()
            .find(|item| item.id == project_id)
            .ok_or("未找到当前项目。")?;
        let source =
            fs::canonicalize(path).map_err(|error| format!("无法读取视频素材：{error}"))?;
        if !video_archive::is_project_video(&source, Path::new(&project.path)) {
            return Err(
                "只能转换当前项目 assets/local-imports、assets/videos 或 assets/素材库 目录中的视频。".to_owned(),
            );
        }
        let compatible = ensure_compatible_video_path(&app, &source)?;
        app.asset_protocol_scope()
            .allow_file(&compatible)
            .map_err(|error| format!("无法开放兼容视频读取权限：{error}"))?;
        Ok(compatible.to_string_lossy().into_owned())
    })
    .await
    .map_err(|error| format!("视频转换任务失败：{error}"))?
}

fn edit_export_arguments(
    ffmpeg: &Path,
    input: &EditExportInput,
    video_segments: &[EditExportVideoSegment],
    audio_segments: &[EditExportAudioSegment],
) -> Result<Vec<String>, String> {
    let audio_only = input.output_format != EditExportFormat::Mp4;
    let fps = format!("{:.6}", input.frame_rate);
    let total_duration = format!("{:.6}", input.duration);
    let mut args: Vec<String> = vec![
        "-hide_banner".to_owned(),
        "-loglevel".to_owned(),
        "error".to_owned(),
        "-nostdin".to_owned(),
        "-y".to_owned(),
    ];
    if audio_only {
        args.extend([
            "-f".to_owned(),
            "lavfi".to_owned(),
            "-i".to_owned(),
            format!("anullsrc=r=48000:cl=stereo:d={total_duration}"),
        ]);
    } else {
        args.extend([
            "-f".to_owned(),
            "lavfi".to_owned(),
            "-i".to_owned(),
            format!(
                "color=c=black:s={}x{}:r={}:d={}",
                input.width, input.height, fps, total_duration
            ),
        ]);
    }

    let mut video_input_indices = Vec::with_capacity(video_segments.len());
    for segment in video_segments {
        let input_index = video_input_indices.len() + 1;
        video_input_indices.push(input_index);
        let duration = format!("{:.6}", segment.duration);
        if segment.kind == "image" {
            args.extend([
                "-loop".to_owned(),
                "1".to_owned(),
                "-framerate".to_owned(),
                fps.clone(),
                "-t".to_owned(),
                duration,
                "-i".to_owned(),
                segment.path.clone(),
            ]);
        } else {
            args.extend(["-i".to_owned(), segment.path.clone()]);
        }
    }

    let mut audio_input_indices = Vec::with_capacity(audio_segments.len());
    for segment in audio_segments {
        let input_index = video_segments.len() + audio_input_indices.len() + 1;
        audio_input_indices.push(input_index);
        args.extend(["-i".to_owned(), segment.path.clone()]);
    }

    let mut filters = Vec::new();
    let mut current_video_label = "base".to_owned();
    if !audio_only {
        filters.push(format!("[0:v]setpts=PTS-STARTPTS[{}]", current_video_label));
        let mut sorted_video_indices: Vec<usize> = (0..video_segments.len()).collect();
        sorted_video_indices.sort_by(|left, right| {
            video_segments[*left]
                .track
                .cmp(&video_segments[*right].track)
                .then_with(|| {
                    video_segments[*left]
                        .start
                        .partial_cmp(&video_segments[*right].start)
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
        });
        for (layer, index) in sorted_video_indices.iter().enumerate() {
            let segment = &video_segments[*index];
            let start = format!("{:.6}", segment.start);
            let duration = format!("{:.6}", segment.duration);
            let source_label = format!("clip{}", layer);
            let media_label = format!("media{}", layer);
            let background_label = format!("background{}", layer);
            let effected_label = format!("effected{}", layer);
            let output_label = format!("mix{}", layer);
            let timing = if segment.kind == "video" {
                let frames = segment
                    .frame_count
                    .ok_or("视频帧数尚未读取完成，无法导出。")?;
                edit_export_video_timing(
                    segment.source_start_frame.unwrap_or(0),
                    frames,
                    segment.duration,
                    input.frame_rate,
                    segment.reverse,
                )
            } else {
                format!("trim=duration={duration},setpts=PTS-STARTPTS,")
            };
            let (scale, x, y) = edit_export_clip_geometry(
                &segment.transform,
                input.width,
                input.height,
                input.canvas_width.unwrap_or(input.width),
                input.canvas_height.unwrap_or(input.height),
            );
            let flips = edit_export_flip_filters(segment.flip_horizontal, segment.flip_vertical);
            filters.push(format!(
                "[{}:v]{}{}{},setpts=PTS-STARTPTS+{}/TB[{}]",
                video_input_indices[*index], timing, flips, scale, start, media_label
            ));
            filters.push(format!(
                "color=c=black@0.0:s={}x{}:r={}:d={},format=rgba,setpts=PTS-STARTPTS+{}/TB[{}]",
                input.width, input.height, fps, duration, start, background_label
            ));
            filters.push(format!(
            "[{}][{}]overlay=x='{}':y='{}':format=auto:shortest=1:eof_action=pass:repeatlast=0[{}]",
            background_label, media_label, x, y, source_label
        ));
            let effects = edit_export_video_effects(segment);
            let overlay_source = if effects.is_empty() {
                &source_label
            } else {
                filters.push(format!("[{source_label}]setpts=PTS-STARTPTS,{effects},setpts=PTS-STARTPTS+{start}/TB[{effected_label}]"));
                &effected_label
            };
            filters.push(format!(
                "[{}][{}]overlay=format=auto:shortest=0:eof_action=pass:repeatlast=0[{}]",
                current_video_label, overlay_source, output_label
            ));
            current_video_label = output_label;
        }
        filters.push(format!("[{}]format=yuv420p[vout]", current_video_label));
    }

    let mut audio_labels = Vec::new();
    for (index, segment) in video_segments.iter().enumerate() {
        if segment.muted || segment.kind == "image" {
            continue;
        }
        let probe = hidden_media_command(&ffmpeg)
            .args(["-hide_banner", "-i"])
            .arg(&segment.path)
            .output()
            .map_err(|error| format!("无法检测音频轨道：{error}"))?;
        if !String::from_utf8_lossy(&probe.stderr)
            .to_ascii_lowercase()
            .contains("audio:")
        {
            continue;
        }
        let label = format!("va{}", index);
        let delay = (segment.start * 1000.0).round() as i64;
        let source_duration = segment.source_duration.unwrap_or(segment.duration);
        let speed = source_duration / segment.duration;
        if !speed.is_finite() || speed <= 0.0 {
            return Err("视频原声播放速度无效。".to_owned());
        }
        let mut remaining_speed = speed;
        let mut tempo = String::new();
        if (speed - 1.0).abs() > 1e-6 {
            while remaining_speed > 2.0 {
                tempo.push_str("atempo=2,");
                remaining_speed /= 2.0;
            }
            while remaining_speed < 0.5 {
                tempo.push_str("atempo=0.5,");
                remaining_speed /= 0.5;
            }
            tempo.push_str(&format!("atempo={remaining_speed:.8},"));
        }
        let effects = edit_export_audio_effects(
            segment.volume_db,
            segment.fade_in,
            segment.fade_out,
            &segment.audio_keyframes,
            segment.duration,
        );
        let direction = if segment.reverse { "areverse," } else { "" };
        filters.push(format!("[{}:a]atrim=start={:.6}:duration={source_duration:.6},asetpts=PTS-STARTPTS,{direction}{tempo}atrim=duration={:.6},{}adelay={}|{}[{}]", video_input_indices[index], segment.source_start, segment.duration, effects, delay, delay, label));
        audio_labels.push(label);
    }
    for (index, segment) in audio_segments.iter().enumerate() {
        let label = format!("aa{}", index);
        let delay = (segment.start * 1000.0).round() as i64;
        let effects = edit_export_audio_effects(
            segment.volume_db,
            segment.fade_in,
            segment.fade_out,
            &segment.audio_keyframes,
            segment.duration,
        );
        filters.push(format!(
            "[{}:a]atrim=start={:.6}:duration={},asetpts=PTS-STARTPTS,{}adelay={}|{}[{}]",
            audio_input_indices[index],
            segment.source_start,
            format!("{:.6}", segment.duration),
            effects,
            delay,
            delay,
            label
        ));
        audio_labels.push(label);
    }
    if audio_only && audio_labels.is_empty() {
        filters.push("[0:a]anull[silence]".to_owned());
        audio_labels.push("silence".to_owned());
    }
    if !audio_labels.is_empty() {
        let joined = audio_labels
            .iter()
            .map(|label| format!("[{}]", label))
            .collect::<String>();
        let padding = if audio_only {
            format!(",apad=whole_dur={total_duration}")
        } else {
            String::new()
        };
        filters.push(format!("{}amix=inputs={}:duration=longest:dropout_transition=0:normalize=0,aresample=async=1:first_pts=0{}[aout]", joined, audio_labels.len(), padding));
    }

    args.extend(["-filter_complex".to_owned(), filters.join(";")]);
    if !audio_only {
        args.extend(["-map".to_owned(), "[vout]".to_owned()]);
    }
    if !audio_labels.is_empty() {
        args.extend(["-map".to_owned(), "[aout]".to_owned()]);
    }
    if !audio_only {
        args.extend([
            "-r".to_owned(),
            fps,
            "-c:v".to_owned(),
            "libx264".to_owned(),
            "-pix_fmt".to_owned(),
            "yuv420p".to_owned(),
        ]);
        if input.preview {
            args.extend([
                "-preset".to_owned(),
                "veryfast".to_owned(),
                "-threads".to_owned(),
                "2".to_owned(),
                "-g".to_owned(),
                input.frame_rate.round().max(1.0).to_string(),
            ]);
        }
        if input.bitrate.trim().is_empty() {
            args.extend([
                "-crf".to_owned(),
                "18".to_owned(),
                "-preset".to_owned(),
                "medium".to_owned(),
            ]);
        } else {
            args.extend([
                "-b:v".to_owned(),
                input.bitrate.trim().to_owned(),
                "-maxrate".to_owned(),
                input.bitrate.trim().to_owned(),
                "-bufsize".to_owned(),
                input.bitrate.trim().to_owned(),
            ]);
        }
    }
    if !audio_labels.is_empty() {
        let audio_bitrate = if input.audio_bitrate.trim().is_empty() {
            "192k"
        } else {
            input.audio_bitrate.trim()
        };
        args.extend([
            "-c:a".to_owned(),
            match input.output_format {
                EditExportFormat::Mp3 => "libmp3lame",
                EditExportFormat::Wav => "pcm_s16le",
                _ => "aac",
            }
            .to_owned(),
            "-ar".to_owned(),
            "48000".to_owned(),
            "-ac".to_owned(),
            "2".to_owned(),
        ]);
        if input.output_format != EditExportFormat::Wav {
            args.extend(["-b:a".to_owned(), audio_bitrate.to_owned()]);
        }
        if matches!(
            input.output_format,
            EditExportFormat::Mp4 | EditExportFormat::M4a
        ) {
            args.extend(["-aac_coder".to_owned(), "twoloop".to_owned()]);
        }
    } else {
        args.push("-an".to_owned());
    }
    args.extend(["-t".to_owned(), total_duration]);

    if matches!(
        input.output_format,
        EditExportFormat::Mp4 | EditExportFormat::M4a
    ) {
        args.extend(["-movflags".to_owned(), "+faststart".to_owned()]);
    }
    Ok(args)
}

fn export_edit_timeline_impl(app: AppHandle, mut input: EditExportInput) -> Result<(), String> {
    let audio_only = input.output_format != EditExportFormat::Mp4;
    if !audio_only
        && (input.width < 160 || input.height < 90 || input.width % 2 != 0 || input.height % 2 != 0)
    {
        return Err("导出分辨率必须是至少 160×90 的偶数尺寸。".to_owned());
    }
    if !input.frame_rate.is_finite() || input.frame_rate <= 0.0 || input.frame_rate > 120.0 {
        return Err("导出帧率无效。".to_owned());
    }
    if !input.duration.is_finite() || input.duration <= 0.0 || input.duration > 86_400.0 {
        return Err("时间线时长无效。".to_owned());
    }
    let projects = read_project_index(&app)?;
    if !projects
        .iter()
        .any(|project| project.id == input.project_id)
    {
        return Err("未找到当前项目。".to_owned());
    }
    let mut video_segments = std::mem::take(&mut input.video_segments);
    if audio_only {
        video_segments.retain(|segment| segment.kind == "video" && !segment.muted);
    }
    let text_overlay_directory = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?
        .join("edit-text-overlays");
    for segment in &mut video_segments {
        materialize_edit_text_overlay(&mut segment.path, &text_overlay_directory)?;
    }
    video_segments.retain(|segment| segment.duration > 0.0 && segment.start < input.duration);
    let mut audio_segments = std::mem::take(&mut input.audio_segments);
    audio_segments.retain(|segment| {
        segment.duration > 0.0 && segment.start < input.duration && !segment.muted
    });
    for segment in video_segments.iter_mut() {
        segment.start = segment.start.max(0.0);
        segment.duration = segment
            .duration
            .min(input.duration - segment.start)
            .max(0.0);
    }
    for segment in audio_segments.iter_mut() {
        segment.start = segment.start.max(0.0);
        segment.duration = segment
            .duration
            .min(input.duration - segment.start)
            .max(0.0);
    }
    video_segments.retain(|segment| segment.duration > 0.0);
    audio_segments.retain(|segment| segment.duration > 0.0);
    for segment in &video_segments {
        if !Path::new(&segment.path).is_file() {
            return Err(format!("找不到素材文件：{}", segment.path));
        }
    }
    for segment in &audio_segments {
        if !Path::new(&segment.path).is_file() {
            return Err(format!("找不到素材文件：{}", segment.path));
        }
    }

    let ffmpeg = bundled_ffmpeg(&app)?;
    for segment in video_segments
        .iter_mut()
        .filter(|segment| !audio_only && segment.kind == "video" && segment.reverse)
    {
        let frame_count = segment
            .frame_count
            .ok_or("视频帧数尚未读取完成，无法倒放导出。")?;
        let source_duration = segment.source_duration.unwrap_or(segment.duration);
        if frame_count == 0 || !source_duration.is_finite() || source_duration <= 0.0 {
            return Err("倒放片段的源区间无效。".to_owned());
        }
        let source = Path::new(&segment.path);
        let metadata = fs::metadata(source).map_err(|error| error.to_string())?;
        use std::hash::{Hash, Hasher};
        let mut hash = std::collections::hash_map::DefaultHasher::new();
        "chunked-reverse-v1".hash(&mut hash);
        source.hash(&mut hash);
        metadata.len().hash(&mut hash);
        metadata.modified().ok().hash(&mut hash);
        segment.source_start_frame.unwrap_or(0).hash(&mut hash);
        frame_count.hash(&mut hash);
        segment.source_start.to_bits().hash(&mut hash);
        source_duration.to_bits().hash(&mut hash);
        let directory = app
            .path()
            .app_cache_dir()
            .map_err(|error| error.to_string())?
            .join("reverse-exports");
        fs::create_dir_all(&directory).map_err(|error| format!("无法创建倒放导出缓存：{error}"))?;
        let output = directory.join(format!("{:016x}.mp4", hash.finish()));
        if !fs::metadata(&output)
            .map(|item| item.len() > 0)
            .unwrap_or(false)
        {
            let temporary = directory.join(format!(
                "{:016x}-{}.tmp.mp4",
                hash.finish(),
                Utc::now().timestamp_nanos_opt().unwrap_or_default()
            ));
            render_chunked_reverse(
                &ffmpeg,
                source,
                &temporary,
                segment.source_start_frame.unwrap_or(0),
                frame_count,
                segment.source_start,
                source_duration,
                None,
            )?;
            if fs::metadata(&output)
                .map(|item| item.len() > 0)
                .unwrap_or(false)
            {
                let _ = fs::remove_file(&temporary);
            } else {
                if output.exists() {
                    fs::remove_file(&output)
                        .map_err(|error| format!("无法替换损坏的倒放导出缓存：{error}"))?;
                }
                fs::rename(&temporary, &output)
                    .map_err(|error| format!("无法保存倒放导出缓存：{error}"))?;
            }
        }
        segment.path = output.to_string_lossy().into_owned();
        segment.source_start_frame = Some(0);
        segment.source_start = 0.0;
        segment.reverse = false;
    }
    let args = edit_export_arguments(&ffmpeg, &input, &video_segments, &audio_segments)?;

    let output = PathBuf::from(&input.output_path);
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("无法创建导出目录：{error}"))?;
    }
    let stem = output
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("export");
    let temporary = output.with_file_name(format!(
        "{}.export-{}.tmp.{}",
        stem,
        Utc::now().timestamp_millis(),
        input.output_format.extension()
    ));
    let result = hidden_media_command(&ffmpeg)
        .args(args)
        .arg(&temporary)
        .output()
        .map_err(|error| format!("无法启动导出：{error}"))?;
    if !result.status.success()
        || !fs::metadata(&temporary)
            .map(|metadata| metadata.len() > 0)
            .unwrap_or(false)
    {
        let _ = fs::remove_file(&temporary);
        let detail = String::from_utf8_lossy(&result.stderr);
        return Err(format!("导出失败：{}", detail.trim()));
    }
    if output.exists() {
        fs::remove_file(&output).map_err(|error| format!("无法覆盖已有导出文件：{error}"))?;
    }
    fs::rename(&temporary, &output).map_err(|error| format!("无法保存导出文件：{error}"))?;
    Ok(())
}

#[tauri::command]
async fn export_edit_timeline(app: AppHandle, input: EditExportInput) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || export_edit_timeline_impl(app, input))
        .await
        .map_err(|error| format!("导出任务失败：{error}"))?
}

#[tauri::command]
async fn prepare_edit_timeline_preview(
    app: AppHandle,
    input: EditExportInput,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = EDIT_PREVIEW_RENDER_LOCK
            .lock()
            .map_err(|error| error.to_string())?;
        let mut input = input;
        input.output_path.clear();
        input.preview = true;
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        "edit-preview-audio-mix-v2".hash(&mut hasher);
        serde_json::to_vec(&input)
            .map_err(|error| error.to_string())?
            .hash(&mut hasher);
        for path in input
            .video_segments
            .iter()
            .map(|segment| &segment.path)
            .chain(input.audio_segments.iter().map(|segment| &segment.path))
        {
            path.hash(&mut hasher);
            if path.starts_with("data:image/png;base64,") {
                continue;
            }
            let metadata =
                fs::metadata(path).map_err(|error| format!("无法读取预览素材：{error}"))?;
            metadata.len().hash(&mut hasher);
            metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|time| time.as_nanos())
                .hash(&mut hasher);
        }
        let directory = edit_preview_cache_directory(&app, &input.preview_cache_directory)?;
        let output = directory.join(format!("{:016x}.mp4", hasher.finish()));
        if fs::metadata(&output)
            .map(|metadata| metadata.len() > 0)
            .unwrap_or(false)
        {
            app.asset_protocol_scope()
                .allow_file(&output)
                .map_err(|error| error.to_string())?;
            return Ok(output.to_string_lossy().into_owned());
        }
        input.output_path = output.to_string_lossy().into_owned();
        export_edit_timeline_impl(app.clone(), input)?;
        app.asset_protocol_scope()
            .allow_file(&output)
            .map_err(|error| error.to_string())?;
        let mut entries = fs::read_dir(&directory)
            .map_err(|error| error.to_string())?
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let metadata = entry.metadata().ok()?;
                edit_preview_cache_file_name(&entry.file_name().to_string_lossy()).then_some((
                    entry.path(),
                    metadata.len(),
                    metadata.modified().ok(),
                ))
            })
            .collect::<Vec<_>>();
        entries.sort_by_key(|entry| entry.2);
        let mut total = entries.iter().map(|entry| entry.1).sum::<u64>();
        while entries.len() > 8 || total > 512 * 1024 * 1024 {
            let (path, size, _) = entries.remove(0);
            if path != output && fs::remove_file(path).is_ok() {
                total = total.saturating_sub(size);
            }
            if entries.is_empty() {
                break;
            }
        }
        Ok(output.to_string_lossy().into_owned())
    })
    .await
    .map_err(|error| format!("预览缓存任务失败：{error}"))?
}

fn edit_preview_cache_directory(app: &AppHandle, requested: &str) -> Result<PathBuf, String> {
    if requested.trim().is_empty() {
        let directory = app_data_directory(app)?.join("edit-previews");
        fs::create_dir_all(&directory)
            .map_err(|error| format!("无法创建默认预览缓存目录：{error}"))?;
        return Ok(directory);
    }
    let directory = custom_edit_preview_cache_directory(requested)?;
    fs::create_dir_all(&directory).map_err(|error| format!("无法创建预览缓存目录：{error}"))?;
    let marker = directory.join(".ai-director-edit-preview-cache");
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&marker)
        .map_err(|error| format!("预览缓存目录不可写：{error}"))?;
    Ok(directory)
}

fn custom_edit_preview_cache_directory(requested: &str) -> Result<PathBuf, String> {
    let requested = PathBuf::from(requested.trim());
    if !requested.is_absolute() || !requested.is_dir() {
        return Err("预览缓存位置必须是已存在的本地文件夹。".to_owned());
    }
    let root =
        fs::canonicalize(&requested).map_err(|error| format!("无法读取预览缓存目录：{error}"))?;
    Ok(root.join("ai-director-edit-previews"))
}

fn edit_preview_cache_file_name(name: &str) -> bool {
    name.strip_suffix(".mp4")
        .is_some_and(|stem| stem.len() == 16 && stem.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

#[cfg(test)]
#[test]
fn preview_cache_cleanup_only_matches_generated_video_names() {
    assert!(edit_preview_cache_file_name("ce00115cd65d761a.mp4"));
    assert!(!edit_preview_cache_file_name("my-video.mp4"));
    assert!(!edit_preview_cache_file_name(
        "ce00115cd65d761a.export.tmp.mp4"
    ));
    assert!(!edit_preview_cache_file_name("ce00115cd65d761a.mp4.bak"));
}

#[tauri::command]
fn get_default_edit_preview_cache_directory(app: AppHandle) -> Result<String, String> {
    Ok(edit_preview_cache_directory(&app, "")?
        .to_string_lossy()
        .into_owned())
}

#[tauri::command]
fn validate_edit_preview_cache_directory(
    app: AppHandle,
    directory: String,
) -> Result<String, String> {
    edit_preview_cache_directory(&app, &directory)?;
    if directory.trim().is_empty() {
        return Ok(String::new());
    }
    fs::canonicalize(directory.trim())
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|error| format!("无法读取预览缓存位置：{error}"))
}

#[tauri::command]
fn open_edit_preview_cache_directory(app: AppHandle, directory: String) -> Result<(), String> {
    let directory = edit_preview_cache_directory(&app, &directory)?;
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer.exe")
            .arg(directory)
            .spawn()
            .map_err(|error| error.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = directory;
        return Err("当前平台暂不支持打开预览缓存目录。".to_owned());
    }
    Ok(())
}

#[tauri::command]
fn open_export_directory(directory: String) -> Result<(), String> {
    let directory =
        fs::canonicalize(directory).map_err(|error| format!("无法读取文件夹：{error}"))?;
    if !directory.is_dir() {
        return Err("目标文件夹不存在。".to_owned());
    }
    #[cfg(target_os = "windows")]
    Command::new("explorer.exe")
        .arg(directory)
        .spawn()
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    Command::new("open")
        .arg(directory)
        .spawn()
        .map_err(|error| error.to_string())?;
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    Command::new("xdg-open")
        .arg(directory)
        .spawn()
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
async fn clear_edit_preview_cache_directory(
    app: AppHandle,
    directory: String,
) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = EDIT_PREVIEW_RENDER_LOCK
            .lock()
            .map_err(|error| error.to_string())?;
        let directory = if directory.trim().is_empty() {
            edit_preview_cache_directory(&app, "")?
        } else {
            if !Path::new(directory.trim()).is_dir() {
                return Ok(0);
            }
            let path = custom_edit_preview_cache_directory(&directory)?;
            if !path.is_dir() {
                return Ok(0);
            }
            if !path.join(".ai-director-edit-preview-cache").is_file() {
                return Err("该文件夹不是应用创建的预览缓存目录。".to_owned());
            }
            path
        };
        let mut removed = 0;
        for entry in fs::read_dir(directory).map_err(|error| error.to_string())? {
            let entry = entry.map_err(|error| error.to_string())?;
            if !entry
                .file_type()
                .map_err(|error| error.to_string())?
                .is_file()
            {
                continue;
            }
            if !edit_preview_cache_file_name(&entry.file_name().to_string_lossy()) {
                continue;
            }
            fs::remove_file(entry.path())
                .map_err(|error| format!("无法删除正在使用的预览缓存：{error}"))?;
            removed += 1;
        }
        Ok(removed)
    })
    .await
    .map_err(|error| format!("清理预览缓存失败：{error}"))?
}

#[tauri::command]
async fn import_local_media(
    app: AppHandle,
    input: ImportLocalMediaInput,
) -> Result<Vec<ImportedLocalMedia>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if input.files.is_empty() {
            return import_local_media_impl(app, input);
        }
        // HTML file drops expose bytes rather than paths in WebView2. Stage them
        // temporarily, then use the same project archive and video conversion.
        let staging = app_data_directory(&app)?.join("media-drop-staging").join(format!(
            "{}-{}", std::process::id(), Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        fs::create_dir_all(&staging).map_err(|error| format!("无法准备导入目录：{error}"))?;
        let result = (|| {
            let mut paths = input.paths;
            for (index, file) in input.files.into_iter().enumerate() {
                if file.name.is_empty() || file.name.contains(['/', '\\', ':']) || file.name == "." || file.name == ".." {
                    return Err("导入文件名无效。".to_owned());
                }
                let extension = Path::new(&file.name).extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase();
                if !["png", "jpg", "jpeg", "webp", "mp4", "mov", "webm", "m4v", "mp3", "wav", "m4a", "ogg", "aac", "flac"].contains(&extension.as_str()) {
                    return Err(format!("不支持导入文件：{}", file.name));
                }
                let (header, data) = file.data_url.split_once(',').ok_or("无法读取拖入的素材。")?;
                if !header.starts_with("data:") || !header.ends_with(";base64") {
                    return Err("拖入的素材编码无效。".to_owned());
                }
                let path = staging.join(format!("{index}-{}", file.name));
                fs::write(&path, decode_base64(data)?).map_err(|error| format!("无法读取拖入的素材：{error}"))?;
                paths.push(path.to_string_lossy().into_owned());
            }
            import_local_media_impl(app, ImportLocalMediaInput { project_id: input.project_id, paths, files: Vec::new() })
        })();
        let _ = fs::remove_dir_all(&staging);
        result
    })
        .await
        .map_err(|error| format!("素材导入任务失败：{error}"))?
}

fn import_local_media_impl(
    app: AppHandle,
    input: ImportLocalMediaInput,
) -> Result<Vec<ImportedLocalMedia>, String> {
    if input.paths.is_empty() {
        return Ok(Vec::new());
    }
    let projects = read_project_index(&app)?;
    let project = projects
        .iter()
        .find(|item| item.id == input.project_id)
        .ok_or("未找到当前项目。")?;
    let import_directory = PathBuf::from(&project.path)
        .join("assets")
        .join("local-imports");
    fs::create_dir_all(&import_directory)
        .map_err(|error| format!("无法创建项目素材目录：{error}"))?;
    let import_directory = fs::canonicalize(&import_directory)
        .map_err(|error| format!("无法读取项目素材目录：{error}"))?;
    let mut imported = Vec::with_capacity(input.paths.len());
    for (index, source_path) in input.paths.iter().enumerate() {
        let source =
            fs::canonicalize(source_path).map_err(|error| format!("无法读取本地素材：{error}"))?;
        let metadata =
            fs::metadata(&source).map_err(|error| format!("无法读取本地素材：{error}"))?;
        if !metadata.is_file() {
            return Err("所选路径不是文件。".to_owned());
        }
        let extension = source
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ![
            "png", "jpg", "jpeg", "webp", "mp4", "mov", "webm", "m4v", "mp3", "wav", "m4a", "ogg",
            "aac", "flac",
        ]
        .contains(&extension.as_str())
        {
            return Err("仅支持 PNG、JPG、JPEG、WEBP、MP4、MOV、WEBM、M4V、MP3、WAV、M4A、OGG、AAC 和 FLAC 素材。".to_owned());
        }
        let file_name = source
            .file_name()
            .and_then(|value| value.to_str())
            .ok_or("素材文件名无效。")?;
        let destination = import_directory.join(format!(
            "{}-{}-{}",
            Utc::now().timestamp_millis(),
            index,
            file_name
        ));
        let (destination, byte_size) =
            if ["png", "jpg", "jpeg", "webp"].contains(&extension.as_str()) {
                project_images::store(
                    Path::new(&project.path),
                    &destination,
                    &fs::read(&source).map_err(|e| e.to_string())?,
                )?
            } else {
                fs::copy(&source, &destination)
                    .map_err(|error| format!("无法复制本地素材到项目：{error}"))?;
                (destination, metadata.len())
            };
        app.asset_protocol_scope()
            .allow_file(&destination)
            .map_err(|error| format!("无法开放项目素材读取权限：{error}"))?;
        let playable = if ["mp4", "mov", "m4v", "webm"].contains(&extension.as_str()) {
            match ensure_compatible_video_path(&app, &destination) {
                Ok(path) => path,
                Err(error) => {
                    let _ = fs::remove_file(&destination);
                    return Err(error);
                }
            }
        } else {
            destination.clone()
        };
        app.asset_protocol_scope()
            .allow_file(&playable)
            .map_err(|error| format!("无法开放兼容素材读取权限：{error}"))?;
        imported.push(ImportedLocalMedia {
            path: playable.to_string_lossy().into_owned(),
            original_path: destination.to_string_lossy().into_owned(),
            byte_size,
        });
    }
    Ok(imported)
}

#[tauri::command]
fn delete_cached_media(app: AppHandle, path: String) -> Result<(), String> {
    let cache_directory = app_data_directory(&app)?.join("video-previews");
    if !cache_directory.exists() {
        return Ok(());
    }
    let target = PathBuf::from(path);
    if !target.exists() {
        return Ok(());
    }
    let cache_directory = fs::canonicalize(cache_directory)
        .map_err(|error| format!("无法读取视频缓存目录：{error}"))?;
    let target = fs::canonicalize(target).map_err(|error| format!("无法读取视频缓存：{error}"))?;
    if !target.starts_with(&cache_directory) || !target.is_file() {
        return Err("只能删除应用生成的视频缓存。".to_owned());
    }
    fs::remove_file(target).map_err(|error| format!("无法删除视频缓存：{error}"))
}

#[tauri::command]
fn copy_media_file(source_path: String, output_path: String) -> Result<(), String> {
    let source = PathBuf::from(source_path);
    let output = PathBuf::from(output_path);
    if !source.is_file() {
        return Err("素材文件不存在或不可读取。".to_owned());
    }
    if source == output {
        return Err("保存位置不能与原素材相同。".to_owned());
    }
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("无法创建保存目录：{error}"))?;
    }
    fs::copy(&source, &output).map_err(|error| format!("无法保存素材：{error}"))?;
    Ok(())
}

#[tauri::command]
fn delete_project_media_files(
    app: AppHandle,
    project_id: String,
    paths: Vec<String>,
) -> Result<(), String> {
    let projects = read_project_index(&app)?;
    let project = projects
        .iter()
        .find(|item| item.id == project_id)
        .ok_or("未找到项目。")?;
    let assets_directory = PathBuf::from(&project.path).join("assets");
    if !assets_directory.exists() {
        return Ok(());
    }
    let assets_directory = fs::canonicalize(assets_directory)
        .map_err(|error| format!("无法读取项目素材目录：{error}"))?;
    for path in paths {
        let target = PathBuf::from(path);
        if !target.exists() {
            continue;
        }
        let target =
            fs::canonicalize(target).map_err(|error| format!("无法读取项目素材：{error}"))?;
        if !target.starts_with(&assets_directory) || !target.is_file() {
            return Err("只能删除当前项目中的素材文件。".to_owned());
        }
        fs::remove_file(target).map_err(|error| format!("无法删除项目素材：{error}"))?;
    }
    Ok(())
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut encoded = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0];
        let second = *chunk.get(1).unwrap_or(&0);
        let third = *chunk.get(2).unwrap_or(&0);
        encoded.push(TABLE[(first >> 2) as usize] as char);
        encoded.push(TABLE[((first & 0b0000_0011) << 4 | (second >> 4)) as usize] as char);
        encoded.push(if chunk.len() > 1 {
            TABLE[((second & 0b0000_1111) << 2 | (third >> 6)) as usize] as char
        } else {
            '='
        });
        encoded.push(if chunk.len() > 2 {
            TABLE[(third & 0b0011_1111) as usize] as char
        } else {
            '='
        });
    }
    encoded
}

fn app_data_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

fn api_credentials_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_directory(app)?.join("ai-credentials.json"))
}

#[cfg(target_os = "windows")]
#[repr(C)]
struct WindowsDataBlob {
    cb_data: u32,
    pb_data: *mut u8,
}

#[cfg(target_os = "windows")]
#[link(name = "crypt32")]
extern "system" {
    fn CryptProtectData(
        data_in: *const WindowsDataBlob,
        description: *const u16,
        entropy: *const WindowsDataBlob,
        reserved: *mut std::ffi::c_void,
        prompt: *mut std::ffi::c_void,
        flags: u32,
        data_out: *mut WindowsDataBlob,
    ) -> i32;
    fn CryptUnprotectData(
        data_in: *const WindowsDataBlob,
        description: *mut *mut u16,
        entropy: *const WindowsDataBlob,
        reserved: *mut std::ffi::c_void,
        prompt: *mut std::ffi::c_void,
        flags: u32,
        data_out: *mut WindowsDataBlob,
    ) -> i32;
}

#[cfg(target_os = "windows")]
#[link(name = "kernel32")]
extern "system" {
    fn LocalFree(memory: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
}

#[cfg(target_os = "windows")]
fn protect_api_key(value: &str) -> Result<Vec<u8>, String> {
    let input = value.as_bytes();
    let input_blob = WindowsDataBlob {
        cb_data: input.len() as u32,
        pb_data: input.as_ptr() as *mut u8,
    };
    let mut output_blob = WindowsDataBlob {
        cb_data: 0,
        pb_data: std::ptr::null_mut(),
    };
    let success = unsafe {
        CryptProtectData(
            &input_blob,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
            &mut output_blob,
        )
    };
    if success == 0 || output_blob.pb_data.is_null() {
        return Err("无法安全保存 API Key。".to_owned());
    }
    let result = unsafe {
        std::slice::from_raw_parts(output_blob.pb_data, output_blob.cb_data as usize).to_vec()
    };
    unsafe {
        LocalFree(output_blob.pb_data as *mut std::ffi::c_void);
    }
    Ok(result)
}

#[cfg(target_os = "windows")]
fn unprotect_api_key(value: &[u8]) -> Result<String, String> {
    let input_blob = WindowsDataBlob {
        cb_data: value.len() as u32,
        pb_data: value.as_ptr() as *mut u8,
    };
    let mut output_blob = WindowsDataBlob {
        cb_data: 0,
        pb_data: std::ptr::null_mut(),
    };
    let success = unsafe {
        CryptUnprotectData(
            &input_blob,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
            &mut output_blob,
        )
    };
    if success == 0 || output_blob.pb_data.is_null() {
        return Err("无法读取已保存的 API Key。".to_owned());
    }
    let result = String::from_utf8(unsafe {
        std::slice::from_raw_parts(output_blob.pb_data, output_blob.cb_data as usize).to_vec()
    })
    .map_err(|_| "已保存的 API Key 格式无效。".to_owned());
    unsafe {
        LocalFree(output_blob.pb_data as *mut std::ffi::c_void);
    }
    result
}

#[cfg(target_os = "windows")]
#[tauri::command]
fn load_api_keys(app: AppHandle) -> Result<HashMap<String, String>, String> {
    let path = api_credentials_path(&app)?;
    if !path.exists() {
        return Ok(HashMap::new());
    }
    let encrypted: HashMap<String, Vec<u8>> =
        serde_json::from_slice(&fs::read(path).map_err(|error| error.to_string())?)
            .map_err(|error| format!("凭据文件格式无效：{error}"))?;
    Ok(encrypted
        .into_iter()
        .filter_map(|(id, value)| unprotect_api_key(&value).ok().map(|key| (id, key)))
        .collect::<HashMap<_, _>>())
}

#[cfg(target_os = "windows")]
#[tauri::command]
fn save_api_keys(app: AppHandle, keys: HashMap<String, String>) -> Result<(), String> {
    let encrypted = keys
        .into_iter()
        .filter(|(_, value)| !value.trim().is_empty())
        .map(|(id, value)| protect_api_key(&value).map(|key| (id, key)))
        .collect::<Result<HashMap<_, _>, _>>()?;
    let data = serde_json::to_vec_pretty(&encrypted).map_err(|error| error.to_string())?;
    fs::write(api_credentials_path(&app)?, data).map_err(|error| error.to_string())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn load_api_keys(_app: AppHandle) -> Result<HashMap<String, String>, String> {
    Ok(HashMap::new())
}

#[tauri::command]
fn remove_api_keys(app: AppHandle, key_ids: Vec<String>) -> Result<(), String> {
    let path = api_credentials_path(&app)?;
    if !path.exists() {
        return Ok(());
    }
    // Remove only the requested encrypted entries, leaving other credentials intact.
    let mut encrypted: HashMap<String, Vec<u8>> =
        serde_json::from_slice(&fs::read(&path).map_err(|error| error.to_string())?)
            .map_err(|error| format!("凭据文件格式无效：{error}"))?;
    let original_len = encrypted.len();
    for id in key_ids {
        encrypted.remove(&id);
    }
    if encrypted.len() != original_len {
        let data = serde_json::to_vec_pretty(&encrypted).map_err(|error| error.to_string())?;
        project_storage::atomic_write(&path, &data)?;
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn save_api_keys(_app: AppHandle, _keys: HashMap<String, String>) -> Result<(), String> {
    Err("当前平台暂不支持安全凭据存储。".to_owned())
}

fn project_index_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_directory(app)?.join("projects-index.json"))
}

fn read_project_index(app: &AppHandle) -> Result<Vec<Project>, String> {
    let index_path = project_index_path(app)?;
    if !index_path.exists() {
        return Ok(Vec::new());
    }
    let content = fs::read_to_string(index_path).map_err(|error| error.to_string())?;
    serde_json::from_str(&content).map_err(|error| format!("项目索引格式无效：{error}"))
}

fn write_project_index(app: &AppHandle, projects: &[Project]) -> Result<(), String> {
    let content = serde_json::to_string_pretty(projects).map_err(|error| error.to_string())?;
    project_storage::atomic_write(&project_index_path(app)?, content.as_bytes())
}

fn default_projects_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .document_dir()
        .unwrap_or_else(|_| app_data_directory(app).unwrap_or_else(|_| std::env::temp_dir()));
    let directory = base.join("AI导演项目");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

fn safe_folder_name(name: &str) -> String {
    let sanitized: String = name
        .chars()
        .filter(|character| {
            !matches!(
                character,
                '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'
            )
        })
        .collect();
    let trimmed = sanitized.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        "未命名项目".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn unique_project_directory(base: &Path, name: &str) -> PathBuf {
    let safe_name = safe_folder_name(name);
    let first_choice = base.join(&safe_name);
    if !first_choice.exists() {
        return first_choice;
    }
    for index in 2.. {
        let candidate = base.join(format!("{safe_name} ({index})"));
        if !candidate.exists() {
            return candidate;
        }
    }
    unreachable!()
}

fn write_project_file(project: &Project) -> Result<(), String> {
    let project_file = Path::new(&project.path).join("project.json");
    let content = serde_json::to_string_pretty(project).map_err(|error| error.to_string())?;
    project_storage::atomic_write(&project_file, content.as_bytes())
}

fn project_content_path(project: &Project) -> PathBuf {
    Path::new(&project.path).join("project-content.json")
}

fn starter_project_content() -> ProjectContent {
    ProjectContent {
        creation_category: Some("故事表达".to_owned()),
        work_name: None,
        category_drafts: None,
        theme: String::new(),
        framework: String::new(),
        framework_sections: None,
        framework_agent_service_id: None,
        chapter_outline: String::new(),
        story_theme: None,
        theme_mind_map: None,
        outline_batch_state: None,
        outline: vec![
            OutlineNode {
                id: "outline-1".to_owned(),
                title: "开场：雨夜的车票".to_owned(),
                description: "建立人物、环境和故事悬念".to_owned(),
                chapter_function: String::new(),
                plot_progress: String::new(),
                keywords: String::new(),
                content: String::new(),
                summary: String::new(),
                summary_content_hash: String::new(),
                summary_pending: false,
                script: String::new(),
                visual_prompt: String::new(),
                detail_outline: String::new(),
                detail_outline_source: String::new(),
            },
            OutlineNode {
                id: "outline-2".to_owned(),
                title: "转机：列车进站".to_owned(),
                description: "让人物做出第一次选择".to_owned(),
                chapter_function: String::new(),
                plot_progress: String::new(),
                keywords: String::new(),
                content: String::new(),
                summary: String::new(),
                summary_content_hash: String::new(),
                summary_pending: false,
                script: String::new(),
                visual_prompt: String::new(),
                detail_outline: String::new(),
                detail_outline_source: String::new(),
            },
        ],
        ai_chat: None,
        media_library: None,
    }
}

fn write_project_content(project: &Project, content: &ProjectContent) -> Result<(), String> {
    let serialized = serde_json::to_vec(content).map_err(|error| error.to_string())?;
    project_storage::atomic_write(&project_content_path(project), &serialized)?;
    let value: serde_json::Value =
        serde_json::from_slice(&serialized).map_err(|error| error.to_string())?;
    if let Err(error) = project_text_mirror::sync_to_texts(
        Path::new(&project.path),
        &value,
        &serialized,
    ) {
        eprintln!("同步剧本文本镜像失败：{error}");
    }
    if let Err(error) = asset_library::sync_sidecars(Path::new(&project.path), &value) {
        eprintln!("同步资产说明文件失败：{error}");
    }
    Ok(())
}

#[tauri::command]
async fn load_project_content(
    app: AppHandle,
    project_id: String,
) -> Result<ProjectContent, String> {
    tauri::async_runtime::spawn_blocking(move || load_project_content_blocking(app, project_id))
        .await
        .map_err(|e| e.to_string())?
}

fn load_project_content_blocking(
    app: AppHandle,
    project_id: String,
) -> Result<ProjectContent, String> {
    let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
    let projects = read_project_index(&app)?;
    let project = projects
        .iter()
        .find(|item| item.id == project_id)
        .ok_or("未找到该项目。")?;
    if !Path::new(&project.path).is_dir() {
        return Err("项目文件夹不存在。".to_owned());
    }
    let content_path = project_content_path(project);
    if !content_path.exists() {
        let mut starter = starter_project_content();
        starter.creation_category = Some(if project.creation_category.is_empty() {
            default_creation_category()
        } else {
            project.creation_category.clone()
        });
        starter.work_name = Some(project.name.clone());
        starter.outline.clear();
        write_project_content(project, &starter)?;
        return Ok(starter);
    }
    let (mut raw_value, _) = project_storage::migrate_file(&content_path)?;
    if let Err(error) = project_text_mirror::overlay_from_texts(Path::new(&project.path), &mut raw_value) {
        eprintln!("读取剧本文本镜像失败，改用 project-content.json：{error}");
    }
    asset_library::init_baseline(Path::new(&project.path));
    if let Err(error) = asset_library::overlay_from_folder(Path::new(&project.path), &mut raw_value) {
        eprintln!("读取资产目录失败，改用 project-content.json：{error}");
    }
    dialogue_library::init_baseline(Path::new(&project.path));
    if let Err(error) = dialogue_library::overlay_from_folder(Path::new(&project.path), &mut raw_value) {
        eprintln!("读取段落台词目录失败，改用 project-content.json：{error}");
    }
    let videos_migrated = video_archive::migrate(
        &mut raw_value,
        &app_data_directory(&app)?.join("video-previews"),
        Path::new(&project.path),
    )?;
    let assets_directory = Path::new(&project.path).join("assets");
    if assets_directory.is_dir() {
        let assets_directory = fs::canonicalize(assets_directory)
            .map_err(|error| format!("无法读取项目素材目录：{error}"))?;
        app.asset_protocol_scope()
            .allow_directory(assets_directory, true)
            .map_err(|error| format!("无法开放项目素材读取权限：{error}"))?;
    }
    let generated_assets_directory = Path::new(&project.path).join("AI生成/资产");
    if generated_assets_directory.is_dir() {
        let generated_assets_directory = fs::canonicalize(generated_assets_directory)
            .map_err(|error| format!("无法读取项目资产目录：{error}"))?;
        app.asset_protocol_scope()
            .allow_directory(generated_assets_directory, true)
            .map_err(|error| format!("无法开放项目资产读取权限：{error}"))?;
    }
    let legacy_script_present = raw_value.get("script").is_some();
    let legacy_word_count_present = raw_value
        .get("storyTheme")
        .and_then(|theme| theme.as_object())
        .is_some_and(|theme| {
            theme.contains_key("chapterContentWordCount") || theme.contains_key("wordsPerChapter")
        });
    let retired_scenes_present = raw_value
        .get("outline")
        .and_then(|outline| outline.as_array())
        .is_some_and(|outline| outline.iter().any(|node| node.get("scenes").is_some()));
    let project_content: ProjectContent =
        serde_json::from_value(raw_value).map_err(|error| format!("项目内容格式无效：{error}"))?;
    if videos_migrated
        || legacy_script_present
        || legacy_word_count_present
        || retired_scenes_present
    {
        write_project_content(project, &project_content)?;
    }
    Ok(project_content)
}

#[tauri::command]
async fn save_project_content(
    app: AppHandle,
    project_id: String,
    content: ProjectContent,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_project_content_blocking(app, project_id, content)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn save_project_content_blocking(
    app: AppHandle,
    project_id: String,
    mut content: ProjectContent,
) -> Result<(), String> {
    let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
    if content.outline.len() > 500
        || content.outline.iter().any(|node| {
            node.id.trim().is_empty()
                || node.title.trim().is_empty()
                || node.title.len() > 200
                || node.description.len() > 10_000
                || node.chapter_function.len() > 1_000
                || node.plot_progress.len() > 1_000
                || node.keywords.len() > 2_000
                || node.content.len() > 2_000_000
                || node.script.len() > 2_000_000
                || node.detail_outline.len() > 200_000
                || node.detail_outline_source.len() > 20_000
        })
    {
        return Err("创作大纲内容无效。".to_owned());
    }
    let mut projects = read_project_index(&app)?;
    let project = projects
        .iter_mut()
        .find(|item| item.id == project_id)
        .ok_or("未找到该项目。")?;
    if !Path::new(&project.path).is_dir() {
        return Err("项目文件夹不存在。".to_owned());
    }
    if !project.creation_category.is_empty() {
        content.creation_category = Some(project.creation_category.clone());
    }
    write_project_content(project, &content)?;
    project.cover_path = content.media_library.as_ref()
        .and_then(|library| library.get("projectCover"))
        .and_then(|cover| cover.get("thumbnailPath").or_else(|| cover.get("originalPath")))
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    project.updated_at = Utc::now().to_rfc3339();
    let updated = project.clone();
    write_project_file(&updated)?;
    write_project_index(&app, &projects)?;
    Ok(())
}

#[tauri::command]
async fn check_text_mirror_changes(
    app: AppHandle,
    project_id: String,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
        let projects = read_project_index(&app)?;
        let project = projects
            .iter()
            .find(|item| item.id == project_id)
            .ok_or("未找到该项目。")?;
        project_text_mirror::changed_paths(Path::new(&project.path))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn reload_project_texts(
    app: AppHandle,
    project_id: String,
) -> Result<ProjectContent, String> {
    tauri::async_runtime::spawn_blocking(move || reload_project_texts_blocking(app, project_id))
        .await
        .map_err(|e| e.to_string())?
}

fn reload_project_texts_blocking(
    app: AppHandle,
    project_id: String,
) -> Result<ProjectContent, String> {
    let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
    let projects = read_project_index(&app)?;
    let project = projects
        .iter()
        .find(|item| item.id == project_id)
        .ok_or("未找到该项目。")?;
    let content_path = project_content_path(project);
    if !content_path.exists() {
        return Err("项目内容文件不存在。".to_owned());
    }
    let (mut raw_value, _) = project_storage::migrate_file(&content_path)?;
    project_text_mirror::overlay_from_texts(Path::new(&project.path), &mut raw_value)?;
    project_text_mirror::refresh_index_hashes(Path::new(&project.path))?;
    serde_json::from_value(raw_value).map_err(|error| format!("项目内容格式无效：{error}"))
}

#[tauri::command]
async fn check_asset_library_changes(
    app: AppHandle,
    project_id: String,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
        let projects = read_project_index(&app)?;
        let project = projects
            .iter()
            .find(|item| item.id == project_id)
            .ok_or("未找到该项目。")?;
        Ok(asset_library::changed(Path::new(&project.path)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn check_dialogue_library_changes(
    app: AppHandle,
    project_id: String,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
        let projects = read_project_index(&app)?;
        let project = projects
            .iter()
            .find(|item| item.id == project_id)
            .ok_or("未找到该项目。")?;
        Ok(dialogue_library::changed(Path::new(&project.path)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn reload_dialogue_library(
    app: AppHandle,
    project_id: String,
) -> Result<ProjectContent, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
        let projects = read_project_index(&app)?;
        let project = projects
            .iter()
            .find(|item| item.id == project_id)
            .ok_or("未找到该项目。")?;
        let content_path = project_content_path(project);
        if !content_path.exists() {
            return Err("项目内容文件不存在。".to_owned());
        }
        let (mut raw_value, _) = project_storage::migrate_file(&content_path)?;
        if let Err(error) =
            project_text_mirror::overlay_from_texts(Path::new(&project.path), &mut raw_value)
        {
            eprintln!("读取剧本文本镜像失败，改用 project-content.json：{error}");
        }
        asset_library::overlay_from_folder(Path::new(&project.path), &mut raw_value)
            .map_err(|error| format!("读取资产目录失败：{error}"))?;
        dialogue_library::overlay_from_folder(Path::new(&project.path), &mut raw_value)
            .map_err(|error| format!("读取段落台词目录失败：{error}"))?;
        project_text_mirror::refresh_index_hashes(Path::new(&project.path))?;
        serde_json::from_value(raw_value).map_err(|error| format!("项目内容格式无效：{error}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn reload_asset_library(
    app: AppHandle,
    project_id: String,
) -> Result<ProjectContent, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
        let projects = read_project_index(&app)?;
        let project = projects
            .iter()
            .find(|item| item.id == project_id)
            .ok_or("未找到该项目。")?;
        let content_path = project_content_path(project);
        if !content_path.exists() {
            return Err("项目内容文件不存在。".to_owned());
        }
        let (mut raw_value, _) = project_storage::migrate_file(&content_path)?;
        if let Err(error) =
            project_text_mirror::overlay_from_texts(Path::new(&project.path), &mut raw_value)
        {
            eprintln!("读取剧本文本镜像失败，改用 project-content.json：{error}");
        }
        asset_library::overlay_from_folder(Path::new(&project.path), &mut raw_value)
            .map_err(|error| format!("读取资产目录失败：{error}"))?;
        project_text_mirror::refresh_index_hashes(Path::new(&project.path))?;
        serde_json::from_value(raw_value).map_err(|error| format!("项目内容格式无效：{error}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn load_projects(app: AppHandle) -> Result<Vec<Project>, String> {
    let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
    let mut projects = read_project_index(&app)?;
    projects.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    for project in &projects {
        if let Some(cover) = &project.cover_path {
            let path = PathBuf::from(cover);
            if path.is_file() {
                app.asset_protocol_scope().allow_file(path)
                    .map_err(|error| format!("无法读取项目封面：{error}"))?;
            }
        }
    }
    Ok(projects)
}

#[tauri::command]
fn create_project(app: AppHandle, input: NewProjectInput) -> Result<Project, String> {
    let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
    let name = input.name.trim();
    if name.is_empty() {
        return Err("项目名称不能为空。".to_owned());
    }
    if !project_categories::CATEGORIES.contains(&input.creation_category.as_str()) {
        return Err("请选择有效的项目创作类型。".to_owned());
    }
    let base_directory = input
        .save_folder
        .filter(|folder| !folder.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or(default_projects_directory(&app)?);
    fs::create_dir_all(&base_directory).map_err(|error| error.to_string())?;
    let project_directory = unique_project_directory(&base_directory, name);
    fs::create_dir_all(&project_directory).map_err(|error| error.to_string())?;

    let now = Utc::now().to_rfc3339();
    let project = Project {
        creation_category: input.creation_category,
        id: format!("project-{}", Utc::now().timestamp_millis()),
        name: name.to_owned(),
        ratio: input.ratio.clone(),
        resolution: input.resolution.clone(),
        created_at: now.clone(),
        updated_at: now,
        path: project_directory.to_string_lossy().into_owned(),
        state: "草稿".to_owned(),
        format: format!("{} · {}", input.ratio, input.resolution),
        duration: "00:00".to_owned(),
        color: "cosmos".to_owned(),
        cover_path: None,
    };
    write_project_file(&project)?;

    let mut content = starter_project_content();
    content.creation_category = Some(project.creation_category.clone());
    content.work_name = Some(project.name.clone());
    content.outline.clear();
    write_project_content(&project, &content)?;

    let mut projects = read_project_index(&app)?;
    projects.retain(|item| item.path != project.path);
    projects.insert(0, project.clone());
    write_project_index(&app, &projects)?;
    Ok(project)
}

#[tauri::command]
async fn import_project(
    app: AppHandle,
    project_file_path: String,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || import_project_blocking(app, project_file_path))
        .await
        .map_err(|e| e.to_string())?
}

fn import_project_blocking(
    app: AppHandle,
    project_file_path: String,
) -> Result<serde_json::Value, String> {
    let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
    let project_file = PathBuf::from(project_file_path);
    let extension = project_file
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let mut project: Project;
    let mut missing_files = Vec::new();
    if extension == "aidy" {
        let file = fs::File::open(&project_file).map_err(|error| error.to_string())?;
        let mut archive =
            zip::ZipArchive::new(file).map_err(|error| format!("项目包格式无效：{error}"))?;
        let content = {
            let mut metadata = archive
                .by_name("project.json")
                .map_err(|_| "项目包中缺少 project.json。".to_owned())?;
            let mut content = String::new();
            metadata
                .read_to_string(&mut content)
                .map_err(|error| error.to_string())?;
            content
        };
        project =
            serde_json::from_str(&content).map_err(|error| format!("项目配置格式无效：{error}"))?;

        let destination =
            unique_project_directory(&default_projects_directory(&app)?, &project.name);
        drop(archive);
        missing_files = portable_project::extract_package(&project_file, &destination)?;
        let imported_content: serde_json::Value = serde_json::from_slice(
            &fs::read(destination.join("project-content.json")).map_err(|error| error.to_string())?,
        )
        .map_err(|error| format!("导入项目内容格式无效：{error}"))?;
        // Imported copies receive a new identity, keeping the original project available.
        project.id = format!(
            "project-import-{}-{}",
            Utc::now().timestamp_millis(),
            NEXT_GENERATED_IMAGE_ID.fetch_add(1, Ordering::Relaxed)
        );
        project.path = destination.to_string_lossy().into_owned();
        project.cover_path = portable_project::project_cover_path(&imported_content)
            .map(|relative| destination.join(relative).to_string_lossy().into_owned());
        write_project_file(&project)?;
    } else if project_file.file_name().and_then(|name| name.to_str()) == Some("project.json") {
        let content = fs::read_to_string(&project_file).map_err(|error| error.to_string())?;
        project =
            serde_json::from_str(&content).map_err(|error| format!("项目文件格式无效：{error}"))?;
        project.path = project_file
            .parent()
            .ok_or("无法读取项目所在文件夹。")?
            .to_string_lossy()
            .into_owned();
    } else {
        return Err("请选择 project.json 或 .aidy 项目包。".to_owned());
    }
    let mut projects = read_project_index(&app)?;
    projects.retain(|item| item.id != project.id && item.path != project.path);
    projects.insert(0, project.clone());
    write_project_index(&app, &projects)?;
    Ok(serde_json::json!({ "project": project, "missingFiles": missing_files }))
}

#[tauri::command]
fn rename_project(app: AppHandle, project_id: String, name: String) -> Result<Project, String> {
    let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
    let new_name = name.trim();
    if new_name.is_empty() {
        return Err("项目名称不能为空。".to_owned());
    }
    let mut projects = read_project_index(&app)?;
    let project = projects
        .iter_mut()
        .find(|item| item.id == project_id)
        .ok_or("未找到该项目。")?;
    let old_path = PathBuf::from(&project.path);
    if !old_path.is_dir() {
        return Err("项目文件夹不存在，无法重命名。".to_owned());
    }
    let parent = old_path.parent().ok_or("无法读取项目父文件夹。")?;
    let requested_path = parent.join(safe_folder_name(new_name));
    let next_path = if requested_path == old_path {
        old_path.clone()
    } else {
        unique_project_directory(parent, new_name)
    };
    let old_root = old_path.to_string_lossy().into_owned();
    let new_root = next_path.to_string_lossy().into_owned();
    let content_path = old_path.join("project-content.json");
    let original_content = if content_path.exists() {
        Some(fs::read(&content_path).map_err(|e| e.to_string())?)
    } else { None };
    let original_metadata = fs::read(old_path.join("project.json")).map_err(|e| e.to_string())?;
    let relocated_content = if next_path != old_path {
        original_content.as_ref().map(|bytes| -> Result<Vec<u8>, String> {
            let mut content: serde_json::Value = serde_json::from_slice(bytes)
                .map_err(|e| format!("项目内容格式无效：{e}"))?;
            portable_project::relocate_project_paths(&mut content, &old_root, &new_root)?;
            serde_json::to_vec_pretty(&content).map_err(|e| e.to_string())
        }).transpose()?
    } else { None };
    if next_path != old_path {
        fs::rename(&old_path, &next_path).map_err(|error| error.to_string())?;
    }
    project.name = new_name.to_owned();
    project.path = new_root.clone();
    project.cover_path = project.cover_path.as_ref().map(|path|
        portable_project::relocate_path(path, &old_root, &new_root).unwrap_or_else(|| path.clone()));
    project.updated_at = Utc::now().to_rfc3339();
    let updated_project = project.clone();
    let result = (|| -> Result<(), String> {
        if let Some(content) = relocated_content {
            project_storage::atomic_write(&next_path.join("project-content.json"), &content)?;
        }
        write_project_file(&updated_project)?;
        write_project_index(&app, &projects)?;
        Ok(())
    })();
    if let Err(error) = result {
        let rollback = (|| -> Result<(), String> {
            if let Some(content) = original_content {
                project_storage::atomic_write(&next_path.join("project-content.json"), &content)?;
            }
            project_storage::atomic_write(&next_path.join("project.json"), &original_metadata)?;
            if next_path != old_path {
                fs::rename(&next_path, &old_path).map_err(|e| e.to_string())?;
            }
            Ok(())
        })();
        return Err(match rollback {
            Ok(()) => format!("重命名失败，已恢复原项目：{error}"),
            Err(rollback_error) => format!("重命名失败：{error}；恢复项目失败：{rollback_error}，请检查 {}", next_path.display()),
        });
    }
    Ok(updated_project)
}

#[tauri::command]
fn reveal_project(project_path: String) -> Result<(), String> {
    let project_directory = PathBuf::from(project_path);
    if !project_directory.is_dir() {
        return Err("项目文件夹不存在。".to_owned());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(format!(
                "/select,{}",
                project_directory.join("project.json").display()
            ))
            .spawn()
            .map_err(|error| error.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        return Err("当前平台暂不支持在文件夹中显示。".to_owned());
    }
    Ok(())
}

#[tauri::command]
async fn export_project(
    app: AppHandle,
    project_id: String,
    output_path: String,
) -> Result<portable_project::ExportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
        let projects = read_project_index(&app)?;
        let project = projects
            .iter()
            .find(|item| item.id == project_id)
            .ok_or("未找到该项目。")?;
        let root = PathBuf::from(&project.path);
        if !root.is_dir() {
            return Err("项目文件夹不存在，无法导出。".into());
        }
        let output = PathBuf::from(output_path);
        if !output
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("aidy"))
        {
            return Err("导出文件必须使用 .aidy 扩展名。".into());
        }
        if let Some(parent) = output.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let content: serde_json::Value = serde_json::from_slice(
            &fs::read(project_content_path(project)).map_err(|e| e.to_string())?,
        )
        .map_err(|e| format!("项目内容格式无效：{e}"))?;
        let _: ProjectContent = serde_json::from_value(content.clone())
            .map_err(|e| format!("项目内容格式无效：{e}"))?;
        portable_project::write_package(
            &root,
            &serde_json::to_value(project).map_err(|e| e.to_string())?,
            &content,
            &output,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn open_default_projects_directory(app: AppHandle) -> Result<(), String> {
    let directory = default_projects_directory(&app)?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(directory)
            .spawn()
            .map_err(|error| error.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        return Err("当前平台暂不支持打开默认项目目录。".to_owned());
    }
    Ok(())
}

#[tauri::command]
fn get_default_projects_directory(app: AppHandle) -> Result<String, String> {
    Ok(default_projects_directory(&app)?
        .to_string_lossy()
        .into_owned())
}

#[tauri::command]
fn rescan_projects(app: AppHandle) -> Result<Vec<Project>, String> {
    let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
    let default_directory = default_projects_directory(&app)?;
    let mut projects = read_project_index(&app)?;
    for entry in fs::read_dir(default_directory).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let project_file = entry.path().join("project.json");
        if !project_file.is_file() {
            continue;
        }
        let content = fs::read_to_string(&project_file).map_err(|error| error.to_string())?;
        let mut discovered: Project = match serde_json::from_str(&content) {
            Ok(project) => project,
            Err(_) => continue,
        };
        discovered.path = entry.path().to_string_lossy().into_owned();
        projects.retain(|item| item.id != discovered.id && item.path != discovered.path);
        projects.push(discovered);
    }
    projects.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    write_project_index(&app, &projects)?;
    Ok(projects)
}

#[tauri::command]
fn remove_project(app: AppHandle, project_id: String, delete_files: bool) -> Result<(), String> {
    let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
    let mut projects = read_project_index(&app)?;
    let position = projects
        .iter()
        .position(|item| item.id == project_id)
        .ok_or("未找到该项目。")?;
    let project = projects[position].clone();
    if delete_files {
        let project_directory = PathBuf::from(&project.path);
        let project_file = project_directory.join("project.json");
        if !project_file.is_file() {
            return Err("项目文件夹不完整，为保护数据，未执行删除。".to_owned());
        }
        fs::remove_dir_all(&project_directory).map_err(|error| error.to_string())?;
    }
    projects.remove(position);
    write_project_index(&app, &projects)
}

#[tauri::command]
fn remove_projects_from_list(app: AppHandle, project_ids: Vec<String>) -> Result<(), String> {
    let _guard = PROJECT_STORAGE_LOCK.lock().map_err(|e| e.to_string())?;
    let mut projects = read_project_index(&app)?;
    projects.retain(|item| !project_ids.contains(&item.id));
    write_project_index(&app, &projects)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HotTopic {
    title: String,
    url: String,
    rank: usize,
    source: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HotTopicSource {
    name: String,
    url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HotTopicFeed {
    sources: Vec<HotTopicSource>,
    fetched_at: String,
    topics: Vec<HotTopic>,
}

fn push_hot_topic(title: &str, url: &str, source: &str, topics: &mut Vec<HotTopic>) {
    let title = title.trim();
    if title.is_empty()
        || title.len() > 240
        || !url.starts_with("https://")
        || topics.iter().any(|topic| topic.title.eq_ignore_ascii_case(title))
        || topics.iter().filter(|topic| topic.source == source).count() >= 20
        || topics.len() >= 60
    {
        return;
    }
    topics.push(HotTopic {
        title: title.to_owned(),
        url: url.to_owned(),
        rank: topics.len() + 1,
        source: source.to_owned(),
    });
}

fn collect_baidu_hot_topics(value: &serde_json::Value, topics: &mut Vec<HotTopic>) {
    match value {
        serde_json::Value::Array(items) => {
            for item in items {
                collect_baidu_hot_topics(item, topics);
            }
        }
        serde_json::Value::Object(object) => {
            if let (Some(title), Some(url)) = (
                object.get("word").and_then(serde_json::Value::as_str),
                object.get("url").and_then(serde_json::Value::as_str),
            ) {
                push_hot_topic(title, url, "百度实时热搜", topics);
            }
            for child in object.values() {
                collect_baidu_hot_topics(child, topics);
            }
        }
        _ => {}
    }
}

fn collect_toutiao_hot_topics(value: &serde_json::Value, topics: &mut Vec<HotTopic>) {
    if let Some(items) = value.get("data").and_then(serde_json::Value::as_array) {
        for item in items {
            let title = item.get("Title").and_then(serde_json::Value::as_str);
            let url = item.get("Url").and_then(serde_json::Value::as_str);
            if let (Some(title), Some(url)) = (title, url) {
                push_hot_topic(title, url, "今日头条热榜", topics);
            }
        }
    }
}

fn collect_bilibili_hot_topics(value: &serde_json::Value, topics: &mut Vec<HotTopic>) {
    if let Some(items) = value
        .get("data")
        .and_then(|data| data.get("list"))
        .and_then(serde_json::Value::as_array)
    {
        for item in items {
            let title = item.get("title").and_then(serde_json::Value::as_str);
            let bvid = item.get("bvid").and_then(serde_json::Value::as_str);
            if let (Some(title), Some(bvid)) = (title, bvid) {
                push_hot_topic(
                    title,
                    &format!("https://www.bilibili.com/video/{bvid}/"),
                    "哔哩哔哩热门",
                    topics,
                );
            }
        }
    }
}

async fn fetch_hot_json(
    client: &reqwest::Client,
    url: &str,
    source: &str,
) -> Result<serde_json::Value, String> {
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|error| format!("获取{source}失败：{error}"))?
        .error_for_status()
        .map_err(|error| format!("{source}返回错误：{error}"))?;
    response
        .json()
        .await
        .map_err(|error| format!("解析{source}失败：{error}"))
}

#[tauri::command]
async fn fetch_hot_topics() -> Result<HotTopicFeed, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36")
        .build()
        .map_err(|error| format!("创建热点请求失败：{error}"))?;
    let (baidu, toutiao, bilibili) = tokio::join!(
        fetch_hot_json(
            &client,
            "https://top.baidu.com/api/board?platform=wise&tab=realtime",
            "百度实时热搜"
        ),
        fetch_hot_json(
            &client,
            "https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc",
            "今日头条热榜"
        ),
        fetch_hot_json(
            &client,
            "https://api.bilibili.com/x/web-interface/popular?ps=50&pn=1",
            "哔哩哔哩热门"
        )
    );
    let mut topics = Vec::new();
    let mut sources = Vec::new();
    if let Ok(payload) = baidu {
        let before = topics.len();
        collect_baidu_hot_topics(&payload, &mut topics);
        if topics.len() > before {
            sources.push(HotTopicSource {
                name: "百度实时热搜".to_owned(),
                url: "https://top.baidu.com/board?tab=realtime".to_owned(),
            });
        }
    }
    if let Ok(payload) = toutiao {
        let before = topics.len();
        collect_toutiao_hot_topics(&payload, &mut topics);
        if topics.len() > before {
            sources.push(HotTopicSource {
                name: "今日头条热榜".to_owned(),
                url: "https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc".to_owned(),
            });
        }
    }
    if let Ok(payload) = bilibili {
        let before = topics.len();
        collect_bilibili_hot_topics(&payload, &mut topics);
        if topics.len() > before {
            sources.push(HotTopicSource {
                name: "哔哩哔哩热门".to_owned(),
                url: "https://www.bilibili.com/v/popular/all/".to_owned(),
            });
        }
    }
    if topics.is_empty() {
        return Err("暂时无法从百度、今日头条或哔哩哔哩获取可用热点，请稍后重试。".to_owned());
    }
    Ok(HotTopicFeed {
        sources,
        fetched_at: Utc::now().to_rfc3339(),
        topics,
    })
}

/// 基础 HTML 清洗：移除资源引用标签，反转义内联脚本里的 JSON 数据，剥离标签并压缩空白。
/// 目的是把 Next.js 之类站点内嵌的 API 文档数据转成对话模型可读的纯文本。
fn clean_api_docs_html(input: &str) -> String {
    let mut text = input.to_owned();

    loop {
        let Some(start) = text.find("<link") else { break };
        let Some(rel_end) = text[start..].find('>') else { break };
        text.replace_range(start..start + rel_end + 1, " ");
    }

    loop {
        let Some(start) = text.find("<style") else { break };
        let Some(rel_gt) = text[start..].find('>') else { break };
        let content_start = start + rel_gt + 1;
        let Some(rel_close) = text[content_start..].find("</style>") else { break };
        text.replace_range(start..content_start + rel_close + 8, " ");
    }

    let mut cursor = 0usize;
    loop {
        let Some(rel_start) = text[cursor..].find("<script") else { break };
        let start = cursor + rel_start;
        let Some(rel_gt) = text[start..].find('>') else { break };
        let gt = start + rel_gt;
        let is_external = text[start..=gt].contains("src=");
        if is_external {
            let content_start = gt + 1;
            let Some(rel_close) = text[content_start..].find("</script>") else { break };
            text.replace_range(start..content_start + rel_close + 9, " ");
            cursor = start;
        } else {
            cursor = gt + 1;
        }
    }

    text = text
        .replace("\\\"", "\"")
        .replace("\\n", "\n")
        .replace("\\t", "\t")
        .replace("\\r", "")
        .replace("\\/", "/");

    let mut stripped = String::with_capacity(text.len());
    let mut in_tag = false;
    for ch in text.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => { if in_tag { in_tag = false; stripped.push(' '); } }
            _ if !in_tag => stripped.push(ch),
            _ => {}
        }
    }

    stripped = stripped
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&amp;", "&");
    stripped
}

/// 从清洗后的文档里抽取与接入相关的片段，避免把整页长文塞给对话模型。
fn extract_api_docs_highlights(input: &str) -> String {
    const MAX_LEN: usize = 30_000;
    let lowered = input.to_lowercase();
    let keywords = [
        "base_url", "baseurl", "call_modes", "endpoint", "authorization",
        "鉴权", "密钥", "端点", "协议", "chat/completions", "audio/speech",
        "images/generations", "videos/generations", "api key", "bearer",
    ];
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for keyword in keywords {
        let mut offset = 0usize;
        while let Some(relative) = lowered[offset..].find(keyword) {
            let pos = offset + relative;
            let before = 240usize.min(pos);
            let after = 1_400usize.min(input.len() - pos);
            ranges.push((pos - before, pos + after));
            offset = pos + keyword.len();
            if ranges.len() >= 220 { break; }
        }
    }
    if ranges.is_empty() {
        return input.chars().take(MAX_LEN).collect();
    }
    ranges.sort_by_key(|range| range.0);
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (start, end) in ranges {
        if let Some(last) = merged.last_mut() {
            if start <= last.1 + 160 {
                last.1 = last.1.max(end);
                continue;
            }
        }
        merged.push((start, end));
    }
    let mut output = String::new();
    for (start, end) in merged {
        let Some(slice) = input.get(start..end) else { continue };
        if output.len() + slice.len() > MAX_LEN { break; }
        output.push_str(slice);
        output.push_str("\n---\n");
    }
    if output.is_empty() {
        return input.chars().take(MAX_LEN).collect();
    }
    output
}

#[tauri::command]
async fn fetch_api_docs_text(url: String) -> Result<String, String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("文档地址必须以 http:// 或 https:// 开头".to_owned());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36")
        .build()
        .map_err(|error| format!("创建文档请求失败：{error}"))?;
    let response = client
        .get(trimmed)
        .header(reqwest::header::ACCEPT, "text/html,application/xhtml+xml,text/plain")
        .send()
        .await
        .map_err(|error| format!("获取文档失败：{error}"))?
        .error_for_status()
        .map_err(|error| format!("文档站点返回错误：{error}"))?;
    let html = response
        .text()
        .await
        .map_err(|error| format!("读取文档内容失败：{error}"))?;
    let cleaned = clean_api_docs_html(&html);
    let highlights = extract_api_docs_highlights(&cleaned);
    if highlights.trim().is_empty() {
        return Err("文档内容为空，请确认链接是否正确".to_owned());
    }
    Ok(highlights)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProviderModelCandidate {
    id: String,
    name: String,
    description: String,
    suggested_category: String,
}

fn push_model_candidate(
    value: &serde_json::Value,
    out: &mut Vec<ProviderModelCandidate>,
    seen: &mut std::collections::HashSet<String>,
) {
    let id = value
        .get("id")
        .or_else(|| value.get("model_id"))
        .or_else(|| value.get("model"))
        .or_else(|| value.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_owned();
    if id.is_empty() || id.len() > 128 || !seen.insert(id.clone()) {
        return;
    }
    let name = value
        .get("display_name")
        .or_else(|| value.get("label"))
        .or_else(|| value.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or(&id)
        .trim()
        .to_owned();
    let description = value
        .get("description")
        .or_else(|| value.get("desc"))
        .or_else(|| value.get("summary"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .chars()
        .take(180)
        .collect();
    let hint = format!("{} {}", id, description).to_lowercase();
    let suggested_category = if ["image", "图片", "生图", "seedream", "flux", "gpt-image", "dall", "图片生成"].iter().any(|k| hint.contains(k)) {
        "image"
    } else if ["video", "视频", "seedance", "kling", "sora", "veo", "grok-imagine", "视频生成"].iter().any(|k| hint.contains(k)) {
        "video"
    } else if ["audio", "tts", "speech", "voice", "whisper", "音频", "语音", "音乐", "asr"].iter().any(|k| hint.contains(k)) {
        "audio"
    } else if ["chat", "对话", "responses", "gpt-", "claude", "deepseek", "qwen", "reasoning"].iter().any(|k| hint.contains(k)) {
        "agent"
    } else {
        ""
    };
    out.push(ProviderModelCandidate { id, name, description, suggested_category: suggested_category.to_owned() });
}

fn collect_model_candidates(value: &serde_json::Value) -> Vec<ProviderModelCandidate> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let items: Vec<&serde_json::Value> = match value {
        serde_json::Value::Array(list) => list.iter().collect(),
        serde_json::Value::Object(map) => {
            let candidates = ["data", "models", "items", "list", "results"]
                .iter()
                .filter_map(|key| map.get(*key))
                .find(|v| matches!(v, serde_json::Value::Array(_) | serde_json::Value::Object(_)));
            match candidates {
                Some(serde_json::Value::Array(list)) => list.iter().collect(),
                Some(serde_json::Value::Object(obj)) => obj.values().collect(),
                Some(other) => vec![other],
                None => vec![value],
            }
        }
        _ => Vec::new(),
    };
    for item in items {
        if item.is_object() {
            push_model_candidate(item, &mut out, &mut seen);
        }
    }
    out.truncate(300);
    out
}

#[tauri::command]
async fn fetch_provider_models(base_url: String, api_key: String, category: String) -> Result<Vec<ProviderModelCandidate>, String> {
    let base = base_url.trim().trim_end_matches('/');
    let key = api_key.trim();
    if key.is_empty() {
        return Err("请先在右侧“服务商连接配置”里填写 API Key，再获取模型列表。".to_owned());
    }
    if base.is_empty() {
        return Err("请先在右侧“服务商连接配置”里填写 API 地址，再获取模型列表。".to_owned());
    }
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return Err("API 地址必须以 http:// 或 https:// 开头。".to_owned());
    }
    let mut endpoints = Vec::new();
    if category == "agent" {
        endpoints.push(format!("{base}/models"));
        endpoints.push(format!("{base}/logical-models"));
    } else {
        endpoints.push(format!("{base}/logical-models"));
        endpoints.push(format!("{base}/models"));
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|error| format!("创建模型列表请求失败：{error}"))?;
    let mut last_error = String::new();
    for endpoint in endpoints {
        let response = client
            .get(&endpoint)
            .bearer_auth(key)
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await;
        let response = match response {
            Ok(response) => response,
            Err(error) => { last_error = format!("请求 {endpoint} 失败：{error}"); continue; }
        };
        if !response.status().is_success() {
            last_error = format!("{} 返回 {}", endpoint, response.status());
            continue;
        }
        let value: serde_json::Value = match response.json().await {
            Ok(value) => value,
            Err(error) => { last_error = format!("解析 {endpoint} 的响应失败：{error}"); continue; }
        };
        let candidates = collect_model_candidates(&value);
        if !candidates.is_empty() {
            return Ok(candidates);
        }
        last_error = format!("{endpoint} 未返回可识别的模型列表");
    }
    Err(format!("获取模型列表失败：{last_error}。可尝试手动填写模型 ID。"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            std::thread::spawn(move || { let _ = doubao_browser::attach_running_browsers(&handle); });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            fetch_hot_topics,
            fetch_api_docs_text,
            fetch_provider_models,
            manju::manju_catalog,
            manju::manju_model_detail,
            local_unified::test_local_service,
            volc_audio::generate_volc_audio,
            volc_audio::stop_volc_audio,
            local_unified::submit_local_music,
            local_unified::prepare_music_source,
            local_unified::get_local_task,
            local_unified::cancel_local_task,
            local_unified::download_local_music,
            local_unified::chat_local_language,
            local_unified::chat_music_assistant,
            local_unified::stop_local_chat,
            project_images::read_reference_image,
            project_images::plan_project_images,
            project_images::optimize_project_image,
            prompt_template_files::read_prompt_template_file,
            prompt_template_files::write_prompt_template_file,
            prompt_template_files::write_custom_prompt_text,
            prompt_template_files::export_custom_prompt_package,
            prompt_template_files::read_custom_prompt_package,
            built_in_prompt_defaults::can_save_built_in_prompt_defaults,
            built_in_prompt_defaults::save_built_in_prompt_default,
            workflow_prompt_files::workflow_prompt_root,
            workflow_prompt_files::scan_workflow_prompts,
            workflow_prompt_files::write_workflow_prompt_template,
            workflow_prompt_files::seed_workflow_prompt_files,
            workflow_prompt_files::delete_workflow_prompt_template,
            workflow_prompt_files::open_workflow_prompt_folder,
            custom_prompt_files::custom_prompt_root,
            custom_prompt_files::scan_custom_prompt_files,
            custom_prompt_files::write_custom_prompt_file,
            custom_prompt_files::delete_custom_prompt_file,
            custom_prompt_files::seed_custom_prompt_files,
            custom_prompt_files::remove_custom_prompt_category_folder,
            custom_prompt_files::create_custom_prompt_category_folder,
            custom_prompt_files::open_custom_prompt_folder,
            request_logs::load_ai_request_logs,
            request_logs::save_ai_request_log,
            request_logs::delete_ai_request_logs,
            request_logs::stop_ai_request_log,
            ai_request_cancel::run_logged_ai_generation,
            load_projects,
            load_project_content,
            save_project_content,
            check_text_mirror_changes,
            reload_project_texts,
            check_asset_library_changes,
            reload_asset_library,
            check_dialogue_library_changes,
            reload_dialogue_library,
            create_project,
            import_project,
            rename_project,
            reveal_project,
            open_default_projects_directory,
            get_default_projects_directory,
            rescan_projects,
            remove_project,
            remove_projects_from_list,
            export_project,
            comfyui::test_comfyui_connection,
            gradio::test_gradio_connection,
            gradio::test_qwen_image_connection,
            test_ai_connection,
            chat_with_model,
            // DeepSeek 网页聊天复用独立的浏览器运行时（账号、CDP、窗口、停止检查）。
            doubao_browser::deepseek::get_deepseek_accounts,
            doubao_browser::deepseek::save_deepseek_accounts,
            doubao_browser::deepseek::open_deepseek_web,
            doubao_browser::deepseek::check_deepseek_account,
            doubao_browser::deepseek::chat_deepseek_web,
            doubao_browser::deepseek::stop_deepseek_chat,
            doubao_browser::deepseek::get_deepseek_request_conversation,
            upload_ai_file,
            web_generation::prepare_web_generation,
            web_generation::parse_web_generation,
            generate_framework,
            generate_outline,
            generate_outline_summary,
            regenerate_outline_chapter,
            generate_chapter_content,
            generate_chapter_script,
            generate_test_image,
            cache_generated_images,
            save_edit_screenshot,
            capture_canvas_video_frame,
            media_editing::save_media_edit,
            media_editing::extract_edit_clip_audio,
            media_editing::read_audio_waveform,
            generate_test_video,
            recover_generated_video,
            read_image_attachment,
            read_chat_image_attachment,
            read_chat_media_attachment,
            read_document_attachment,
            read_video_attachment_metadata,
            read_media_file_metadata,
            learning_document::create_learning_shots_document,
            chapter_document::export_chapter_document,
            learning_document::open_learning_shots_document,
            read_video_frame_metadata,
            generate_video_thumbnail,
            learning_video::extract_learning_video_shots,
            learning_clips::detect_learning_video_clips,
            learning_clips::detect_learning_video_speech,
            learning_clips::render_learning_video_clips,
            learning_clips::cancel_learning_video_clips,
            learning_video::capture_learning_video_frame,
            learning_video::reveal_learning_video,
            learning_video::capture_learning_storyboard_frames,
            import_local_media,
            ensure_compatible_edit_video,
            prepare_reverse_edit_preview,
            export_edit_timeline,
            prepare_edit_timeline_preview,
            get_default_edit_preview_cache_directory,
            validate_edit_preview_cache_directory,
            open_edit_preview_cache_directory,
            open_export_directory,
            clear_edit_preview_cache_directory,
            speech_to_text::transcribe_edit_preview,
            speech_to_text::cancel_edit_subtitles,
            export_reference_images,
            export_library_images,
            export_library_assets,
            delete_cached_media,
            copy_media_file,
            delete_project_media_files,
            load_api_keys,
            remove_api_keys,
            save_api_keys
        ])
        .build(tauri::generate_context!())
        .expect("error while building AI Director")
        .run(|_, event| {
            if matches!(event, tauri::RunEvent::Exit) { doubao_browser::windows::shutdown(); speech_to_text::shutdown(); }
        });
}

