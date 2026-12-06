use serde::{Deserialize, Serialize};
use std::{fs, io::{Cursor, Write}, path::Path};
use tauri::AppHandle;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input { project_id: String, video_name: String, frames: Vec<Frame> }
#[derive(Deserialize)]
pub struct Frame { shot: u32, time: f64, path: String }
#[derive(Serialize)]
pub struct Document { path: String, name: String }

fn entry(zip: &mut zip::ZipWriter<Cursor<Vec<u8>>>, name: &str, bytes: &[u8]) -> Result<(), String> {
    zip.start_file(name, zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated)).map_err(|e| e.to_string())?;
    zip.write_all(bytes).map_err(|e| e.to_string())
}

fn build_document(frames: &[Frame], root: &Path) -> Result<Vec<u8>, String> {
    if frames.is_empty() || frames.len() > 240 { return Err("请保留 1–240 张分镜截图后再分析。".into()); }
    let mut ordered: Vec<_> = frames.iter().collect();
    if ordered.iter().any(|frame| frame.shot == 0 || !frame.time.is_finite() || frame.time < 0.0) { return Err("分镜镜号或截图时间无效。".into()); }
    ordered.sort_by(|a, b| a.shot.cmp(&b.shot).then(a.time.total_cmp(&b.time)));
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let mut body = String::new();
    let mut rels = String::from(r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#);
    let mut total_bytes = 0u64;
    for (index, frame) in ordered.iter().enumerate() {
        let path = fs::canonicalize(&frame.path).map_err(|e| format!("无法读取分镜截图：{e}"))?;
        if !path.starts_with(root) || !path.is_file() { return Err("分镜截图不在当前项目中。".into()); }
        let size = fs::metadata(&path).map_err(|e| e.to_string())?.len();
        total_bytes += size;
        if size > 20 * 1024 * 1024 || total_bytes > 90 * 1024 * 1024 { return Err("分镜文档图片过大，请减少截图或压缩图片后重试，未分批发送。".into()); }
        let bytes = fs::read(&path).map_err(|e| e.to_string())?;
        let format = image::guess_format(&bytes).map_err(|e| format!("分镜图片格式无效：{e}"))?;
        let ext = match format { image::ImageFormat::Jpeg => "jpg", image::ImageFormat::Png => "png", _ => return Err("分镜文档仅支持 JPEG 或 PNG 截图。".into()) };
        let (width, height) = image::ImageReader::with_format(Cursor::new(&bytes), format).into_dimensions().map_err(|e| e.to_string())?;
        if width == 0 || height == 0 { return Err("分镜截图尺寸无效。".into()); }
        // Match the reference A4 document: full-width images flow naturally across pages.
        let scale = (5_273_040.0 / width as f64).min(8_600_000.0 / height as f64);
        let cx = (width as f64 * scale).round() as u64;
        let cy = (height as f64 * scale).round() as u64;
        let id = index + 1;
        entry(&mut zip, &format!("word/media/frame{id}.{ext}"), &bytes)?;
        rels.push_str(&format!(r#"<Relationship Id="rId{id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/frame{id}.{ext}"/>"#));
        body.push_str(&format!(r#"<w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:contextualSpacing/><w:snapToGrid w:val="0"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{cx}" cy="{cy}"/><wp:docPr id="{id}" name="分镜{id}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="{id}" name="frame{id}.{ext}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId{id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"#));
    }
    rels.push_str("</Relationships>");
    let document = format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>{body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>"#);
    entry(&mut zip, "word/document.xml", document.as_bytes())?;
    entry(&mut zip, "word/_rels/document.xml.rels", rels.as_bytes())?;
    entry(&mut zip, "_rels/.rels", br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#)?;
    entry(&mut zip, "[Content_Types].xml", br#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#)?;
    Ok(zip.finish().map_err(|e| e.to_string())?.into_inner())
}

#[tauri::command]
pub async fn create_learning_shots_document(app: AppHandle, input: Input) -> Result<Document, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let projects = super::read_project_index(&app)?;
        let project = projects.iter().find(|p| p.id == input.project_id).ok_or("未找到当前项目。")?;
        let root = fs::canonicalize(&project.path).map_err(|e| e.to_string())?;
        let title = Path::new(&input.video_name).file_stem().and_then(|name| name.to_str()).unwrap_or("参考视频");
        let safe: String = title.chars().map(|c| if c < ' ' || "<>:\"/\\|?*".contains(c) { '_' } else { c }).take(80).collect();
        let name = format!("{}-分镜.docx", if safe.trim().is_empty() { "参考视频" } else { safe.trim() });
        let directory = root.join("assets").join("learning-documents").join(format!("{}-{}", chrono::Utc::now().timestamp_millis(), super::NEXT_GENERATED_IMAGE_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        let directory = fs::canonicalize(directory).map_err(|e| e.to_string())?;
        if !directory.starts_with(&root) { return Err("分镜文档目录不在当前项目中。".into()); }
        let bytes = build_document(&input.frames, &root)?;
        let path = directory.join(&name);
        super::project_storage::atomic_write(&path, &bytes)?;
        Ok(Document { path: path.to_string_lossy().into_owned(), name })
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn open_learning_shots_document(app: AppHandle, project_id: String, path: String, reveal: bool) -> Result<(), String> {
    let projects = super::read_project_index(&app)?;
    let project = projects.iter().find(|p| p.id == project_id).ok_or("未找到当前项目。")?;
    let root = fs::canonicalize(&project.path).map_err(|e| e.to_string())?;
    let file = fs::canonicalize(&path).map_err(|e| format!("文档不存在或无法读取：{e}"))?;
    if !file.starts_with(&root) || !file.is_file() || !file.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("docx")) {
        return Err("请选择当前项目中的分镜 DOCX 文档。".into());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use std::os::windows::process::CommandExt;
        if reveal {
            super::hidden_media_command(Path::new("explorer.exe")).raw_arg(format!("/select,\"{}\"", file.display())).spawn().map_err(|e| e.to_string())?;
        } else {
            #[link(name = "shell32")]
            extern "system" { fn ShellExecuteW(window: *mut std::ffi::c_void, operation: *const u16, file: *const u16, parameters: *const u16, directory: *const u16, show: i32) -> isize; }
            let file: Vec<u16> = file.as_os_str().encode_wide().chain(Some(0)).collect();
            let operation: Vec<u16> = "open\0".encode_utf16().collect();
            let result = unsafe { ShellExecuteW(std::ptr::null_mut(), operation.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), 1) };
            if result <= 32 { return Err(format!("无法打开文档，请检查是否安装 Word 或 WPS（错误 {result}）。")); }
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    { Err("当前平台暂不支持打开本地文档。".into()) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    #[test]
    fn docx_embeds_all_frames_in_order_and_rejects_missing_images() {
        let root = std::env::temp_dir().join(format!("learning-docx-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let root = fs::canonicalize(root).unwrap();
        let path = root.join("sample.png");
        image::RgbImage::new(320, 180).save(&path).unwrap();
        let first = root.join("first.png");
        image::RgbImage::from_pixel(320, 180, image::Rgb([255, 0, 0])).save(&first).unwrap();
        let frames: Vec<_> = (1..=12).rev().map(|shot| Frame { shot, time: shot as f64 + 0.5, path: if shot == 1 { &first } else { &path }.to_string_lossy().into_owned() }).collect();
        let bytes = build_document(&frames, &root).unwrap();
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut document = String::new();
        zip.by_name("word/document.xml").unwrap().read_to_string(&mut document).unwrap();
        assert_eq!(document.matches("<wp:inline ").count(), 12);
        assert!(!document.contains("<w:t>"));
        assert!(!document.contains("pageBreakBefore"));
        assert!(!document.contains("keepNext"));
        assert!(document.contains("w:w=\"11906\""));
        assert!(document.contains("cx=\"5273040\""));
        let mut first_bytes = Vec::new();
        zip.by_name("word/media/frame1.png").unwrap().read_to_end(&mut first_bytes).unwrap();
        assert_eq!(first_bytes, fs::read(&first).unwrap());
        assert!(zip.by_name("word/media/frame12.png").is_ok());
        assert!(build_document(&[Frame { shot: 1, time: 0.0, path: root.join("missing.png").to_string_lossy().into_owned() }], &root).is_err());
        fs::remove_file(first).unwrap(); fs::remove_file(path).unwrap(); fs::remove_dir(root).unwrap();
    }
}
