use super::*;
use serde::de::DeserializeOwned;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    chapters: Vec<Chapter>,
}

#[derive(Deserialize)]
struct Chapter {
    title: String,
    outline: String,
    #[serde(flatten, deserialize_with = "unique_extra_fields")]
    extra: HashMap<String, Value>,
}

fn unique_extra_fields<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<HashMap<String, Value>, D::Error> {
    struct Fields;
    impl<'de> serde::de::Visitor<'de> for Fields {
        type Value = HashMap<String, Value>;
        fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
            formatter.write_str("不重复的大纲字段")
        }
        fn visit_map<M: serde::de::MapAccess<'de>>(
            self,
            mut map: M,
        ) -> Result<Self::Value, M::Error> {
            let mut result = HashMap::new();
            while let Some((key, value)) = map.next_entry::<String, Value>()? {
                if result.insert(key.clone(), value).is_some() {
                    return Err(serde::de::Error::custom(format!("大纲字段 {key} 重复")));
                }
            }
            Ok(result)
        }
    }
    deserializer.deserialize_map(Fields)
}

fn error_context(text: &str, error: &serde_json::Error) -> String {
    let line_start: usize = text
        .split_inclusive('\n')
        .take(error.line().saturating_sub(1))
        .map(str::len)
        .sum();
    let mut end = (line_start + error.column()).min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let prefix = &text[..end];
    let title = prefix.rfind("\"title\"").and_then(|start| {
        let value = prefix[start + 7..]
            .trim_start()
            .strip_prefix(':')?
            .trim_start();
        serde_json::Deserializer::from_str(value)
            .into_iter::<String>()
            .next()?
            .ok()
    });
    match title {
        Some(title) => format!("AI 返回的大纲格式无效（{title}）：{error}"),
        None => format!("AI 返回的大纲格式无效：{error}"),
    }
}

fn repair_label_separators(text: &str) -> String {
    let mut repaired = text.to_owned();
    for label in EMPTY_LABELS {
        let needle = format!("{label}\":\"");
        let positions: Vec<_> = repaired
            .match_indices(&needle)
            .filter_map(|(index, _)| {
                let prefix = &repaired[..index];
                let line = prefix
                    .rsplit_once("\\n")
                    .map(|(_, tail)| tail)
                    .unwrap_or(prefix)
                    .rsplit('\n')
                    .next()
                    .unwrap_or(prefix);
                line.trim().is_empty().then_some(index)
            })
            .collect();
        for index in positions.into_iter().rev() {
            repaired.replace_range(index..index + needle.len(), &format!("{label}："));
        }
    }
    repaired
}

fn decode<T: DeserializeOwned>(text: &str) -> Result<T, String> {
    match serde_json::from_str(text) {
        Ok(value) => Ok(value),
        Err(error) if error.is_syntax() => {
            // Only unescaped malformed separators are normalized. Already
            // escaped examples in other chapters remain byte-for-byte intact.
            let normalized = repair_label_separators(text);
            let repaired = repair_text_fields_json(&normalized, &["title", "outline"])
                .map_err(|_| error_context(text, &error))?;
            serde_json::from_str(&repaired).map_err(|error| error_context(&repaired, &error))
        }
        Err(error) => Err(error_context(text, &error)),
    }
}

const EMPTY_LABELS: [&str; 5] = ["核心作用", "情感强度", "伏笔操作", "情节张力", "本章简述"];

fn duplicate_placeholder(chapter: &Chapter) -> bool {
    // This exact malformed draft leaves its marker inside outline after quote
    // repair. No narrative or nonempty extra field may be discarded.
    let Some(prefix) = chapter
        .outline
        .trim_end()
        .strip_suffix("title_placeholder\":\"")
    else {
        return false;
    };
    let Some(position) = prefix.trim().strip_prefix("本章定位：") else {
        return false;
    };
    !position.trim().is_empty()
        && position.chars().count() <= 40
        && !position.contains(['\n', '\r', '"'])
        && chapter.extra.len() == EMPTY_LABELS.len()
        && EMPTY_LABELS.iter().all(|label| {
            chapter
                .extra
                .iter()
                .filter(|(key, _)| key.trim() == *label)
                .count()
                == 1
                && chapter
                    .extra
                    .iter()
                    .any(|(key, value)| key.trim() == *label && value == "")
        })
}

fn validate_chapter(chapter: Chapter, position: usize) -> Result<OutlineChapterResult, String> {
    let location = format!("第 {position} 项《{}》", chapter.title.trim());
    if chapter.title.trim().is_empty() || chapter.outline.trim().is_empty() {
        return Err(format!(
            "章节大纲{location}存在空标题或空内容，未应用回复。"
        ));
    }
    if !chapter.extra.is_empty() {
        return Err(format!(
            "章节大纲{location}含额外字段或占位记录，无法可靠修复，未应用回复。"
        ));
    }
    Ok(OutlineChapterResult {
        title: if !chapter.title.trim().starts_with('第')
            && chapter_number(&chapter.title).is_some()
        {
            format!("第{}", chapter.title.trim())
        } else {
            chapter.title
        },
        outline: chapter.outline,
    })
}

fn chapter_number(title: &str) -> Option<u32> {
    let title = title.trim();
    let rest = title.strip_prefix('第').unwrap_or(title).trim_start();
    let end = rest.find(|c: char| !c.is_ascii_digit())?;
    rest[end..]
        .trim_start()
        .starts_with('章')
        .then(|| rest[..end].parse().ok())
        .flatten()
}

pub(super) fn decode_outline_range(text: &str, expected_count: u32, start_chapter: u32) -> Result<OutlineGenerationResult, String> {
    let reply: Reply = decode(text)?;
    let candidates: Vec<_> = reply
        .chapters
        .iter()
        .enumerate()
        .filter_map(|(index, chapter)| duplicate_placeholder(chapter).then_some(index))
        .collect();
    for &index in &candidates {
        let chapter = &reply.chapters[index];
        let complete = reply.chapters.get(index + 1).is_some_and(|next| {
            next.title.trim() == chapter.title.trim()
                && !next.outline.trim().is_empty()
                && next.extra.is_empty()
                && !duplicate_placeholder(next)
        });
        if !complete || reply.chapters.len() != expected_count as usize + candidates.len() {
            return Err(format!(
                "章节《{}》含占位记录，未找到可安全保留的相邻完整版本或章数不符，未应用回复。",
                chapter.title
            ));
        }
    }
    let chapters = reply
        .chapters
        .into_iter()
        .enumerate()
        .filter(|(index, _)| !candidates.contains(index))
        .enumerate()
        .map(|(index, (_, chapter))| validate_chapter(chapter, index + 1))
        .collect::<Result<Vec<_>, _>>()?;
    let numbered = start_chapter > 1 || chapters
        .iter()
        .any(|chapter| chapter_number(&chapter.title).is_some());
    let mut titles = std::collections::HashSet::new();
    for (index, chapter) in chapters.iter().enumerate() {
        if !titles.insert(chapter.title.trim()) {
            return Err(format!(
                "章节标题《{}》重复，未自动删除正常章节，未应用回复。",
                chapter.title
            ));
        }
        if numbered && chapter_number(&chapter.title) != Some(index as u32 + start_chapter) {
            return Err(format!(
                "第 {} 项《{}》的章节编号缺失、重复或不连续，未应用回复。",
                index + 1,
                chapter.title
            ));
        }
    }
    Ok(OutlineGenerationResult { chapters })
}

pub(super) fn decode_single_outline(text: &str) -> Result<OutlineChapterResult, String> {
    validate_chapter(decode(text)?, 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repairs_duplicate_empty_draft_and_outline_label_without_losing_chapters() {
        let text = r#"{"chapters":[
{"title":"第 1 章 - 第一车粮","outline":"本章定位：闭环 \ntitle_placeholder":""," 核心作用 ":"","情感强度":""," 伏笔操作 ":"","情节张力":""," 本章简述 ":""},
{"title":"第 1 章 - 第一车粮","outline":"她说"换回粮食"，众人出发。"},
{"title":"第 2 章 - 谈判","outline":"本章定位：智斗 \n 情节张力":"★★★★☆\n 本章简述：她保住田地。"}]}"#;
        let result = parse_outline_result(text, 2).unwrap();
        assert_eq!(result.chapters.len(), 2);
        assert_eq!(result.chapters[0].outline, "她说\"换回粮食\"，众人出发。");
        assert_eq!(
            result.chapters[1].outline,
            "本章定位：智斗 \n 情节张力：★★★★☆\n 本章简述：她保住田地。"
        );
        assert!(parse_outline_result(text, 3).is_err());
        assert!(parse_outline_result(
            &text.replace(
                "第 1 章 - 第一车粮\",\"outline\":\"她说",
                "第 1 章 - 另一件事\",\"outline\":\"她说"
            ),
            2
        )
        .is_err());
        assert!(parse_outline_result(
            &text.replace("\"情感强度\":\"\"", "\"情感强度\":\"不能丢弃的内容\""),
            2
        )
        .is_err());
        assert!(parse_outline_result(
            &text.replace(
                "\"情感强度\":\"\"",
                "\"情感强度\":\"真实内容\",\"情感强度\":\"\""
            ),
            2
        )
        .is_err());
    }

    #[test]
    fn outline_repairs_preserve_escapes_and_valid_outputs() {
        let text =
            "{\"title\":\"他说\"出发\"\",\"outline\":\"第一行\n第二行\\n引用\\\"原话\\\"。\"}";
        let chapter = parse_single_outline_result(text).unwrap();
        assert_eq!(chapter.title, "他说\"出发\"");
        assert_eq!(chapter.outline, "第一行\n第二行\n引用\"原话\"。");
        let valid = r#"{"title":"正常标题","outline":"情节张力\":\"是正文里的原样示例"}"#;
        assert_eq!(
            parse_single_outline_result(valid).unwrap().outline,
            "情节张力\":\"是正文里的原样示例"
        );
        let mixed = r#"{"chapters":[{"title":"第 1 章","outline":"原样示例\n情节张力\":\"保留"},{"title":"第 2 章","outline":"他说"走吧"。"}]}"#;
        let result = parse_outline_result(mixed, 2).unwrap();
        assert_eq!(result.chapters[0].outline, "原样示例\n情节张力\":\"保留");
    }

    #[test]
    fn recovers_221_chapters_without_dropping_or_reordering_complete_entries() {
        let expected: Vec<_> = (1..=221).map(|index| serde_json::json!({
            "title":format!("第 {index} 章 - 标题"), "outline":format!("本章定位：推进\n 情节张力：★★★★☆\n 本章简述：第 {index} 章完整事件。")
        })).collect();
        let mut rows: Vec<_> = expected.iter().map(Value::to_string).collect();
        rows[83] = rows[83].replace("情节张力：", "情节张力\":\"");
        rows.insert(58, r#"{"title":"第 59 章 - 标题","outline":"本章定位：闭环 \ntitle_placeholder":""," 核心作用 ":"","情感强度":""," 伏笔操作 ":"","情节张力":""," 本章简述 ":""}"#.into());
        let text = format!("{{\"chapters\":[\n{}\n]}}", rows.join(",\n"));
        let result = parse_outline_result(&text, 221).unwrap();
        assert_eq!(
            serde_json::to_value(result).unwrap()["chapters"],
            serde_json::json!(expected)
        );
    }

    #[test]
    fn accepts_missing_di_and_spaces_without_hiding_numbering_errors() {
        let mut chapters: Vec<_> = (1..=221)
            .map(|n| {
                serde_json::json!({
                    "title": format!("第{n}章 - 标题"), "outline": format!("第{n}章完整内容")
                })
            })
            .collect();
        chapters[106]["title"] = serde_json::json!("107 章 - 水源上游");
        chapters[154]["title"] = serde_json::json!("155章 - 商九的账");
        let text = serde_json::json!({"chapters":chapters}).to_string();
        let parsed = parse_outline_result(&text, 221).unwrap();
        assert_eq!(parsed.chapters[106].title, "第107 章 - 水源上游");
        assert_eq!(parsed.chapters[154].title, "第155章 - 商九的账");
        for (position, title) in [
            (106, "106 章 - 重复"),
            (154, "156章 - 缺章"),
            (154, "无编号标题"),
        ] {
            let mut invalid = chapters.clone();
            invalid[position]["title"] = serde_json::json!(title);
            let error =
                parse_outline_result(&serde_json::json!({"chapters":invalid}).to_string(), 221)
                    .unwrap_err();
            assert!(error.contains("编号"), "{error}");
        }
    }

    #[test]
    fn outline_rejects_ambiguous_structures_and_reports_the_chapter() {
        for text in [
            r#"{"chapters":[{"title":"第 1 章","outline":"内容","extra":"另有内容"}]}"#,
            r#"{"chapters":[{"title":"第 1 章","outline":"内容"},{"title":"第 1 章","outline":"另一版"}]}"#,
            r#"{"chapters":[{"title":"第 2 章","outline":"内容"}]}"#,
            r#"{"chapters":[{"title":"第 1 章","outline":""}]}"#,
            r#"{"chapters":[{"title":"第 1 章","outline":"内容"}],"extra":"内容"}"#,
            r#"{"chapters":[{"title":"第 1 章","title":"另一章","outline":"内容"}]}"#,
            r#"{"chapters":[{"title":"第 1 章","outline":"内容"},{"title":"第 2 章","outline":"截断"#,
        ] {
            assert!(parse_outline_result(text, 1).is_err(), "{text}");
        }
        let error = parse_outline_result(
            r#"{"chapters":[{"title":"第 84 章 - 谈判","outline":123}]}"#,
            1,
        )
        .unwrap_err();
        assert!(error.contains("第 84 章"), "{error}");
        let error = parse_outline_result(r#"{"chapters":[{"title":"第 1 章","outline":123},{"title":"第 2 章","outline":"内容"}]}"#, 2).unwrap_err();
        assert!(
            error.contains("第 1 章") && !error.contains("第 2 章"),
            "{error}"
        );
    }
}
