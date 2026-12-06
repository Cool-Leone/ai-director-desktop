// Read keys and IDs strictly. Repair only the caller's explicitly allowed text fields.
fn strict_string_end(text: &str, start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut index = start + 1;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' => index += 2,
            b'"' => return Some(index + 1),
            _ => index += 1,
        }
    }
    None
}

fn skip_space(bytes: &[u8], mut index: usize) -> usize {
    while bytes.get(index).is_some_and(u8::is_ascii_whitespace) {
        index += 1;
    }
    index
}

fn text_value_boundary(text: &str, after_quote: usize) -> bool {
    let bytes = text.as_bytes();
    let next = skip_space(bytes, after_quote);
    match bytes.get(next) {
        Some(b',') => {
            let key_start = skip_space(bytes, next + 1);
            if bytes.get(key_start) != Some(&b'"') {
                return false;
            }
            let Some(key_end) = strict_string_end(text, key_start) else {
                return false;
            };
            serde_json::from_str::<String>(&text[key_start..key_end]).is_ok()
                && bytes.get(skip_space(bytes, key_end)) == Some(&b':')
        }
        Some(b'}') => {
            let following = skip_space(bytes, next + 1);
            following == bytes.len() || matches!(bytes.get(following), Some(b',' | b']' | b'}'))
        }
        _ => false,
    }
}

fn repair_text_value(text: &str, start: usize) -> Result<(String, usize), String> {
    let mut repaired = String::from("\"");
    let mut chars = text[start + 1..].char_indices();
    while let Some((offset, character)) = chars.next() {
        let after = start + 1 + offset + character.len_utf8();
        match character {
            '\\' => {
                repaired.push('\\');
                let (_, escaped) = chars.next().ok_or("字符串不完整，无法可靠修复。")?;
                repaired.push(escaped);
            }
            '"' if text_value_boundary(text, after) => {
                repaired.push('"');
                return Ok((repaired, after));
            }
            '"' => repaired.push_str("\\\""),
            '\n' => repaired.push_str("\\n"),
            '\r' => repaired.push_str("\\r"),
            '\t' => repaired.push_str("\\t"),
            character if character <= '\u{001f}' => {
                repaired.push_str(&format!("\\u{:04x}", character as u32))
            }
            character => repaired.push(character),
        }
    }
    Err("字符串不完整，无法可靠修复。".into())
}

pub(super) fn repair_text_fields_json(text: &str, fields: &[&str]) -> Result<String, String> {
    let bytes = text.as_bytes();
    let mut repaired = String::new();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'"' {
            let character = text[index..].chars().next().unwrap();
            repaired.push(character);
            index += character.len_utf8();
            continue;
        }
        let end = strict_string_end(text, index).ok_or("字符串不完整，无法可靠修复。")?;
        let value: String = serde_json::from_str(&text[index..end]).map_err(|e| e.to_string())?;
        repaired.push_str(&text[index..end]);
        index = end;
        let colon = skip_space(bytes, end);
        if fields.contains(&value.as_str()) && bytes.get(colon) == Some(&b':') {
            let start = skip_space(bytes, colon + 1);
            if bytes.get(start) == Some(&b'"') {
                repaired.push_str(&text[end..start]);
                let (content, after) = repair_text_value(text, start)?;
                repaired.push_str(&content);
                index = after;
            }
        }
    }
    Ok(repaired)
}

// Only strips explicit structural elements; never rewrites prose.
fn chapter_text_heading(line: &str) -> &str {
    let mut text = line.trim();
    let hashes = text.bytes().take_while(|byte| *byte == b'#').count();
    if (1..=6).contains(&hashes) && text[hashes..].starts_with(char::is_whitespace) {
        text = text[hashes..].trim_start();
    }
    if let Some(bold) = text.strip_prefix("**").and_then(|value| value.strip_suffix("**")) {
        text = bold.trim();
    }
    text.strip_suffix(['：', ':']).unwrap_or(text).trim()
}

fn is_chapter_text_title(line: &str) -> bool {
    let heading = chapter_text_heading(line);
    if heading.chars().count() > 120 { return false; }
    let Some(rest) = heading.strip_prefix('第') else { return false; };
    let rest = rest.trim_start();
    let number_end = rest.char_indices()
        .take_while(|(_, character)| character.is_ascii_digit() || "零〇一二三四五六七八九十百千万两".contains(*character))
        .map(|(index, character)| index + character.len_utf8()).last().unwrap_or(0);
    if number_end == 0 { return false; }
    let rest = rest[number_end..].trim_start();
    let Some(suffix) = rest.strip_prefix(['章', '节', '回']) else { return false; };
    suffix.is_empty() || suffix.starts_with(char::is_whitespace) || suffix.starts_with(['《', ':', '：', '—', '-'])
}

fn is_chapter_text_rule(line: &str) -> bool {
    let text: String = line.chars().filter(|character| !character.is_whitespace()).collect();
    text.len() >= 3 && ['-', '*', '_'].iter().any(|rule| text.chars().all(|character| character == *rule))
}

fn is_continuation_offer(line: &str) -> bool {
    let text = line.trim();
    ["要不要", "需要", "是否需要", "是否"].iter().any(|prefix| {
        text.strip_prefix(prefix).is_some_and(|rest| {
            let rest = rest.strip_prefix('我').unwrap_or(rest);
            rest.starts_with("继续写") || rest.starts_with("继续生成")
                || rest.starts_with("继续接着写") || rest.starts_with("继续接着生成")
        })
    })
        && text.ends_with(['？', '?'])
}

// Clean only the context sent to the model. Saved manuscripts stay intact;
// dialogue and mixed narrative paragraphs are retained.
pub(super) fn clean_chapter_context(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n");
    let lines: Vec<&str> = normalized.lines().collect();
    let mut kept = Vec::new();
    let mut paragraph = Vec::new();
    for line in lines.into_iter().chain(std::iter::once("")) {
        if line.trim().is_empty() {
            if !paragraph.is_empty() {
                let block = paragraph.join("\n");
                let heading = chapter_text_heading(&block);
                let labeled_note = ["写作说明", "创作说明", "作者说明", "章节说明", "本章说明", "剧情说明", "伏笔说明", "续写说明"]
                    .iter().any(|label| heading.strip_prefix(label).is_some_and(|rest|
                        rest.is_empty() || rest.starts_with(['：', ':'])));
                let standalone_note = ["本章完成", "本章作为", "本章定位", "本章旨在", "本章为下一章", "下一章将"]
                    .iter().any(|prefix| heading.starts_with(prefix))
                    && ["伏笔", "人物弧光", "主线", "核心情节", "情节铺垫", "正文", "叙事", "收束", "章节"]
                        .iter().any(|marker| heading.contains(marker));
                if !labeled_note && !standalone_note { kept.push(block); }
                paragraph.clear();
            }
        } else if !is_continuation_offer(line) {
            paragraph.push(line);
        }
    }
    kept.join("\n\n").trim().to_owned()
}

// Chapter generation returns plain prose only. Strip outer fences, leading
// standalone title, trailing separators and assistant continuation offers.
pub(super) fn parse_chapter_content_result(text: &str) -> Result<serde_json::Value, String> {
    let normalized = text.trim().replace("\r\n", "\n");
    let mut lines: Vec<&str> = normalized.split('\n').collect();
    if lines.len() >= 2 && lines.last() == Some(&"```")
        && ["```", "```text", "```markdown", "```md"].contains(&lines[0].trim_end().to_ascii_lowercase().as_str()) {
        lines.remove(0);
        lines.pop();
    }
    while lines.first().is_some_and(|line| line.trim().is_empty()) { lines.remove(0); }
    if lines.first().is_some_and(|line| is_chapter_text_title(line)) { lines.remove(0); }
    while lines.last().is_some_and(|line| line.trim().is_empty() || is_chapter_text_rule(line)) { lines.pop(); }
    if lines.last().is_some_and(|line| is_continuation_offer(line)) {
        lines.pop();
        while lines.last().is_some_and(|line| line.trim().is_empty() || is_chapter_text_rule(line)) { lines.pop(); }
    }
    let content = lines.join("\n").trim().to_owned();
    if content.is_empty() {
        return Err("AI 没有返回有效正文，请重试。".into());
    }
    Ok(serde_json::Value::String(content))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn context_cleanup_preserves_story_and_quoted_instructions() {
        let raw = "第1章《取证》\n\n商九收好账册。\n\n“写作说明：账册不能丢。”\n\n苏青灵知道，这份账册是取证的伏笔。";
        assert_eq!(clean_chapter_context(raw), raw);
        assert_eq!(clean_chapter_context("本章村册由沈砚保管。"), "本章村册由沈砚保管。");
    }

    #[test]
    fn plain_content_strips_fence_title_and_offer() {
        let raw = "```text\n第1章《雨夜》\n\n林舟推开门。\n\n要不要我继续写？\n```";
        assert_eq!(parse_chapter_content_result(raw).unwrap(), serde_json::Value::String("林舟推开门。".into()));
    }

    #[test]
    fn plain_content_keeps_dialogue_and_empty_is_error() {
        let raw = "林舟说：“别去码头。”\n\n雨下大了。";
        assert_eq!(parse_chapter_content_result(raw).unwrap(), serde_json::Value::String(raw.into()));
        assert!(parse_chapter_content_result("").is_err());
        assert!(parse_chapter_content_result("```text\n\n```").is_err());
    }
}
