use image::ImageFormat;
use std::io::Cursor;

pub const MAX_REFERENCE_BYTES: usize = 3_000_000;
pub const MAX_IMAGE_PIXELS: u64 = 8_294_400;

// Returns a request copy; never changes the original file.
pub fn reference_copy(bytes: &[u8]) -> Result<Option<(Vec<u8>, &'static str)>, String> {
    let dimensions = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| e.to_string())?
        .into_dimensions()
        .map_err(|e| format!("无法识别图片尺寸：{e}"))?;
    if bytes.len() <= MAX_REFERENCE_BYTES
        && u64::from(dimensions.0) * u64::from(dimensions.1) <= MAX_IMAGE_PIXELS
    {
        return Ok(None);
    }
    let original = image::load_from_memory(bytes).map_err(|e| format!("无法解码超大图片：{e}"))?;
    if bytes.len() <= MAX_REFERENCE_BYTES
        && u64::from(original.width()) * u64::from(original.height()) <= MAX_IMAGE_PIXELS
    {
        return Ok(None);
    }
    let transparent =
        original.color().has_alpha() && original.to_rgba8().pixels().any(|p| p[3] < 255);
    let pixels = u64::from(original.width()) * u64::from(original.height());
    let scale = (MAX_IMAGE_PIXELS as f64 / pixels as f64).sqrt().min(1.0);
    let mut current = if scale < 1.0 {
        original.resize(
            (original.width() as f64 * scale).floor().max(1.0) as u32,
            (original.height() as f64 * scale).floor().max(1.0) as u32,
            image::imageops::FilterType::Lanczos3,
        )
    } else {
        original.clone()
    };
    loop {
        if transparent {
            let mut buffer = Cursor::new(Vec::new());
            current
                .write_to(&mut buffer, ImageFormat::Png)
                .map_err(|e| e.to_string())?;
            let output = buffer.into_inner();
            if output.len() <= MAX_REFERENCE_BYTES {
                return Ok(Some((output, "png")));
            }
        } else {
            let rgb = current.to_rgb8();
            for quality in [95, 90, 85, 80, 75, 70, 60, 50] {
                let mut output = Vec::new();
                image::codecs::jpeg::JpegEncoder::new_with_quality(&mut output, quality)
                    .encode_image(&rgb)
                    .map_err(|e| e.to_string())?;
                if output.len() <= MAX_REFERENCE_BYTES {
                    return Ok(Some((output, "jpg")));
                }
            }
        }
        if current.width() == 1 && current.height() == 1 {
            return Err("图片压缩后仍超过3MB。".into());
        }
        // Resize from the original to avoid repeatedly resampling the pixels.
        current = original.resize(
            (current.width() as f64 * 0.85).floor().max(1.0) as u32,
            (current.height() as f64 * 0.85).floor().max(1.0) as u32,
            image::imageops::FilterType::Lanczos3,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn leaves_small_images_unchanged() {
        let mut bytes = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(16, 16)
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();
        assert!(reference_copy(bytes.get_ref()).unwrap().is_none());
    }
    #[test]
    fn caps_pixels_even_when_file_is_small() {
        let mut bytes = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(4200, 2100)
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();
        assert!(bytes.get_ref().len() < MAX_REFERENCE_BYTES);
        let (result, _) = reference_copy(bytes.get_ref()).unwrap().unwrap();
        let image = image::load_from_memory(&result).unwrap();
        assert!(u64::from(image.width()) * u64::from(image.height()) <= MAX_IMAGE_PIXELS);
        assert!((image.width() as f64 / image.height() as f64 - 2.0).abs() < 0.005);
        assert!(result.len() <= MAX_REFERENCE_BYTES);
    }
    #[test]
    fn caps_bytes_preserves_dimensions_and_transparency() {
        for alpha in [false, true] {
            let mut seed = 37u32;
            let pixels = image::RgbaImage::from_fn(1600, 900, |_, _| {
                let mut next = || {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    (seed >> 24) as u8
                };
                image::Rgba([next(), next(), next(), if alpha { 128 } else { 255 }])
            });
            let mut source = Cursor::new(Vec::new());
            image::DynamicImage::ImageRgba8(pixels)
                .write_to(&mut source, ImageFormat::Png)
                .unwrap();
            assert!(source.get_ref().len() > MAX_REFERENCE_BYTES);
            let (bytes, extension) = reference_copy(source.get_ref()).unwrap().unwrap();
            assert!(bytes.len() <= MAX_REFERENCE_BYTES);
            let decoded = image::load_from_memory(&bytes).unwrap();
            assert!((decoded.width() as f64 / decoded.height() as f64 - 16.0 / 9.0).abs() < 0.005);
            if alpha {
                assert_eq!(extension, "png");
                assert!(decoded.to_rgba8().pixels().any(|p| p[3] < 255));
            } else {
                assert_eq!((decoded.width(), decoded.height()), (1600, 900));
            }
        }
    }
}
