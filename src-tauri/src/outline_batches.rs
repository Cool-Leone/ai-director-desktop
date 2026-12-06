use super::*;
use serde_json::json;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct OutlineSummaryContext {
    start_chapter: u32,
    end_chapter: u32,
    summary: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct OutlineSummaryInput {
    config: AiConfig,
    start_chapter: u32,
    end_chapter: u32,
    chapters: Vec<OutlineChapterResult>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct OutlineSummaryResult {
    summary: String,
}

pub(super) fn outline_batch_range(input: &OutlineGenerationInput) -> Result<(u32, u32), String> {
    match (input.batch_start_chapter, input.batch_chapter_count) {
        (None, None) => Ok((1, input.chapter_count)), // Saved replies from the former whole-book workflow.
        (Some(start), Some(count)) if start > 0 && (start - 1) % 50 == 0 && start <= input.chapter_count
            && count == 50.min(input.chapter_count - start + 1) => Ok((start, count)),
        _ => Err("大纲批次范围无效，每批最多 50 章且必须按顺序生成。".into()),
    }
}

fn summary_length(text: &str) -> usize {
    text.chars().filter(|c| !c.is_whitespace()).count()
}

pub(super) fn outline_batch_context(input: &OutlineGenerationInput) -> Result<String, String> {
    let (start, count) = outline_batch_range(input)?;
    if count > 50 { return Err("大纲每批最多生成 50 章，请使用分批生成。".into()); }
    let recent_count = if start == 1 { 0 } else { 50 };
    let summary_count = ((start - 1) / 50).saturating_sub(1) as usize;
    if input.previous_chapter_outlines.len() != recent_count || input.previous_outline_summaries.len() != summary_count {
        return Err("大纲衔接内容不完整：需要更早各批独立摘要和最近 50 章完整大纲。".into());
    }
    let mut historical = Vec::new();
    for (index, summary) in input.previous_outline_summaries.iter().enumerate() {
        let expected_start = index as u32 * 50 + 1;
        if summary.start_chapter != expected_start || summary.end_chapter != expected_start + 49
            || !(800..=1000).contains(&summary_length(&summary.summary)) {
            return Err("历史大纲摘要的章节范围或字数无效，每 50 章需独立的 800—1000 字摘要。".into());
        }
        historical.push(format!("第 {}—{} 章独立摘要：\n{}", summary.start_chapter, summary.end_chapter, summary.summary));
    }
    if input.previous_chapter_outlines.iter().any(|chapter| chapter.title.trim().is_empty() || chapter.outline.trim().is_empty()) {
        return Err("最近 50 章完整大纲存在空内容。".into());
    }
    let recent = input.previous_chapter_outlines.iter().map(|chapter| format!("{}\n{}", chapter.title, chapter.outline)).collect::<Vec<_>>().join("\n\n");
    Ok(format!("【本批生成范围】第 {start}—{} 章，本次只生成 {count} 章，全书共 {} 章。标题必须使用对应的全书章号，不能从第1章重新编号。遵循整体框架中本批所处阶段和节点，不重复已发生情节，不提前结束全书；仅当本批到达全书最后一章时完成收束。\n\n【更早章节的独立大纲摘要】\n{}\n\n【最近 50 章完整大纲】\n{}",
        start + count - 1, input.chapter_count, if historical.is_empty() { "无".into() } else { historical.join("\n\n") }, if recent.is_empty() { "无" } else { &recent }))
}

pub(super) fn outline_summary_messages(input: &OutlineSummaryInput) -> Result<Vec<AiMessage>, String> {
    if input.start_chapter == 0 || (input.start_chapter - 1) % 50 != 0 || input.end_chapter != input.start_chapter.saturating_add(49)
        || input.chapters.len() != 50 || input.chapters.iter().any(|chapter| chapter.title.trim().is_empty() || chapter.outline.trim().is_empty()) {
        return Err("独立大纲摘要必须来自连续 50 章的完整原始大纲。".into());
    }
    let system = Contract::OutlineSummary.system("你是长篇故事的大纲整理助手。仅根据输入的这 50 章原始大纲生成一份独立摘要，不引用或合并其他批次摘要。摘要为 800—1000 字（不计空白），记录主要事件及结果、主线推进、人物状态与关系变化、关键设定及时间地点、重要道具、已回收伏笔、未回收伏笔与待兑现承诺，以及本批结束时的局面。保留准确名称和事件顺序，不新增情节，不把未来计划写成已经发生的事实。优先保留关键人物状态与未回收伏笔；已结束支线可精简。使用简体中文。");
    Ok(vec![AiMessage { role: "system".into(), content: json!(system) }, AiMessage { role: "user".into(), content: json!(format!("本份摘要仅覆盖第 {}—{} 章。\n原始大纲：\n{}", input.start_chapter, input.end_chapter, serde_json::to_string(&input.chapters).map_err(|e| e.to_string())?)) }])
}

pub(super) fn parse_outline_summary(text: &str) -> Result<OutlineSummaryResult, String> {
    let text = text.trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```").trim();
    let result: OutlineSummaryResult = serde_json::from_str(text).or_else(|error| {
        if !error.is_syntax() { return Err(error.to_string()); }
        let repaired = repair_text_fields_json(text, &["summary"])?;
        serde_json::from_str(&repaired).map_err(|e| e.to_string())
    }).map_err(|e| format!("独立大纲摘要格式无效：{e}"))?;
    let length = summary_length(&result.summary);
    if !(800..=1000).contains(&length) { return Err(format!("独立大纲摘要需要 800—1000 字，实际 {length} 字，未保存。")); }
    Ok(OutlineSummaryResult { summary: result.summary.trim().to_owned() })
}

#[tauri::command]
pub(super) async fn generate_outline_summary(input: OutlineSummaryInput) -> Result<OutlineSummaryResult, String> {
    let messages = outline_summary_messages(&input)?;
    let config = Contract::OutlineSummary.config(&input.config);
    let text = request_ai_completion_streaming(&config, &messages).await?;
    parse_outline_summary(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn batch_input(start: u32, total: u32) -> serde_json::Value {
        json!({"config":{"baseUrl":"web","apiKey":"","model":"web"},"systemPrompt":"保留创作风格", "projectName":"作品", "coreIdea":"主题", "genre":"悬疑", "chapterCount":total,"minChapterContentWordCount":500,"maxChapterContentWordCount":1000,"guide":"阶段目标", "frameworkSections":{"coreSeed":"完整框架"}, "batchStartChapter":start,"batchChapterCount":50.min(total-start+1), "previousChapterOutlines":if start==1 { vec![] } else { (start-50..start).map(|n| json!({"title":format!("第{n}章"),"outline":format!("最近原始大纲{n}")})).collect::<Vec<_>>() },"previousOutlineSummaries":(0..((start-1)/50).saturating_sub(1)).map(|i| json!({"startChapter":i*50+1,"endChapter":i*50+50,"summary":format!("独立摘要{i}{}", "字".repeat(850))})).collect::<Vec<_>>()})
    }

    #[test]
    fn batch_prompts_keep_independent_summaries_and_last_fifty_with_global_numbers() {
        for (start, total) in [(1, 50), (51, 100), (101, 101), (151, 200), (201, 221)] {
            let input = batch_input(start, total);
            let prompt = web_generation::prepare_web_generation("generate_outline".into(), input.clone()).unwrap()["prompt"].as_str().unwrap().to_owned();
            assert!(prompt.contains("保留创作风格"));
            assert!(prompt.contains("完整框架"));
            assert!(prompt.contains(&format!("第 {start}—{} 章", total.min(start+49))));
            if start > 1 { assert!(prompt.contains(&format!("最近原始大纲{}", start-50))); }
            for i in 0..((start-1)/50).saturating_sub(1) { assert!(prompt.contains(&format!("独立摘要{i}"))); }
            let reply = json!({"chapters":(start..=total.min(start+49)).map(|n| json!({"title":format!("第{n}章"),"outline":"连续情节"})).collect::<Vec<_>>()});
            let result = web_generation::parse_web_generation("generate_outline".into(), input.clone(), reply.to_string()).unwrap();
            assert_eq!(result["chapters"][0]["title"], format!("第{start}章"));
            if start > 1 {
                let mut wrong = reply.clone();
                wrong["chapters"][0]["title"] = json!("第1章");
                assert!(web_generation::parse_web_generation("generate_outline".into(), input.clone(), wrong.to_string()).is_err());
            }
        }
        let mut input = batch_input(151, 200);
        input["previousOutlineSummaries"][1]["startChapter"] = json!(1);
        assert!(web_generation::prepare_web_generation("generate_outline".into(), input).is_err());
        let mut input = batch_input(101, 101);
        input["previousChapterOutlines"] = json!([]);
        assert!(web_generation::prepare_web_generation("generate_outline".into(), input).is_err());
    }

    #[test]
    fn outline_summary_contract_validates_length_and_exact_source_block() {
        let chapters: Vec<_> = (1..=50).map(|n| json!({"title":format!("第{n}章"),"outline":"原始大纲"})).collect();
        let input = json!({"config":{"baseUrl":"web","apiKey":"","model":"web"},"startChapter":1,"endChapter":50,"chapters":chapters});
        let prompt = web_generation::prepare_web_generation("generate_outline_summary".into(), input.clone()).unwrap();
        assert!(prompt["prompt"].as_str().unwrap().contains("未回收伏笔"));
        assert!(prompt["prompt"].as_str().unwrap().contains("原始大纲"));
        for length in [800, 900, 1000] {
            let raw = json!({"summary":format!("\n {} \n", "字".repeat(length))}).to_string();
            assert!(web_generation::parse_web_generation("generate_outline_summary".into(), input.clone(), raw).is_ok());
        }
        for length in [0, 799, 1001] { assert!(parse_outline_summary(&json!({"summary":"字".repeat(length)}).to_string()).is_err()); }
        assert!(parse_outline_summary(&json!({"summary":"字".repeat(900),"other":"extra"}).to_string()).is_err());
        let mut invalid = input.clone();
        invalid["chapters"].as_array_mut().unwrap().pop();
        assert!(web_generation::prepare_web_generation("generate_outline_summary".into(), invalid).is_err());
        let mut invalid = input;
        invalid["endChapter"] = json!(100);
        assert!(web_generation::prepare_web_generation("generate_outline_summary".into(), invalid).is_err());
    }

    #[test]
    fn saved_whole_book_replies_remain_readable_but_new_requests_are_limited() {
        let mut input = batch_input(1, 101);
        input.as_object_mut().unwrap().remove("batchStartChapter");
        input.as_object_mut().unwrap().remove("batchChapterCount");
        assert!(web_generation::prepare_web_generation("generate_outline".into(), input.clone()).is_err());
        let reply = json!({"chapters":(1..=101).map(|n| json!({"title":format!("第{n}章"),"outline":"历史大纲"})).collect::<Vec<_>>()});
        assert!(web_generation::parse_web_generation("generate_outline".into(), input, reply.to_string()).is_ok());
    }
}
