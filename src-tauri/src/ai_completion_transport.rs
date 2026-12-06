use super::{
    ai_completion_body, ai_completion_url, describe_ai_transport_error, local_unified,
    validate_ai_config, AiConfig, AiMessage,
};
use std::time::Duration;

pub(super) const COMPLETION_WAIT: Duration = Duration::from_secs(20 * 60);
const RETRY_DELAY: Duration = Duration::from_secs(2);
const MAX_ATTEMPTS: usize = 2;

pub(super) async fn send(
    config: &AiConfig,
    messages: &[AiMessage],
    stream: bool,
) -> Result<reqwest::Response, String> {
    send_with_policy(config, messages, stream, COMPLETION_WAIT, RETRY_DELAY).await
}

async fn send_with_policy(
    config: &AiConfig,
    messages: &[AiMessage],
    stream: bool,
    wait: Duration,
    retry_delay: Duration,
) -> Result<reqwest::Response, String> {
    validate_ai_config(config)?;
    if messages.is_empty() {
        return Err("对话内容不能为空。".to_owned());
    }
    if messages.len() > 40 {
        return Err("对话历史过长，请先清空对话后重试。".to_owned());
    }
    let builder = reqwest::Client::builder()
        .http1_only()
        // Paid POSTs must only be resubmitted by the explicit policy below.
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(20));
    let builder = if config.local_unified {
        builder.no_proxy()
    } else {
        builder
    };
    // Non-stream requests include body reading in the deadline; streams use an idle deadline.
    let builder = if stream {
        builder
    } else {
        builder.timeout(wait)
    };
    let client = builder
        .build()
        .map_err(|error| format!("无法创建 AI 网络客户端：{error}"))?;
    let endpoint = if config.local_unified {
        format!(
            "{}/v1/chat/completions",
            local_unified::root_url(&config.base_url)?
        )
    } else {
        ai_completion_url(&config.base_url)
    };
    let mut body = ai_completion_body(config, messages, stream);
    let mut attempt = 0;
    let mut format_fallback = false;
    loop {
        let retry_history = if attempt == 0 {
            "未自动补发"
        } else {
            "此前已补发 1 次，未再次补发"
        };
        let history = if format_fallback {
            format!("已因接口明确拒绝严格格式降级 1 次；{retry_history}")
        } else { retry_history.to_owned() };
        let request = client.post(&endpoint);
        let request = if config.local_unified {
            request
        } else {
            request.bearer_auth(config.api_key.trim())
        };
        let response = tokio::time::timeout(
            wait,
            request
                .header(reqwest::header::ACCEPT_ENCODING, "identity")
                .json(&body)
                .send(),
        )
        .await
        .map_err(|_| {
            format!("等待 AI 服务响应超时；任务可能仍在生成，{history}。请先核对服务商后台。")
        })?
        .map_err(|error| {
            format!(
                "{}；任务可能仍在生成，{history}。请先核对服务商后台。",
                describe_ai_transport_error(&error)
            )
        })?;
        let status = response.status();
        if status.is_success() {
            // Once accepted, body/stream/parse failures must never cause another POST.
            return Ok(response);
        }
        let detail = tokio::time::timeout(wait, response.text())
            .await
            .map_err(|_| {
                format!(
                    "AI 服务返回 HTTP {}，读取错误详情超时；{history}，请先核对服务商后台。",
                    status.as_u16()
                )
            })?
            .map_err(|error| {
                format!(
                    "AI 服务返回 HTTP {}，读取错误详情失败：{}；{history}，请先核对服务商后台。",
                    status.as_u16(),
                    describe_ai_transport_error(&error)
                )
            })?;
        if matches!(config.structured_output, super::generation_output::StructuredOutput::Auto)
            && !format_fallback && body["response_format"]["type"] == "json_schema"
            && super::generation_output::schema_unsupported(status.as_u16(), &detail) {
            body.as_object_mut().unwrap().remove("response_format");
            format_fallback = true;
            continue;
        }
        // Gateway timeouts/errors (408/502/504) do not prove the upstream job stopped.
        let retryable = matches!(status.as_u16(), 429 | 500 | 503);
        if retryable && attempt + 1 < MAX_ATTEMPTS {
            attempt += 1;
            tokio::time::sleep(retry_delay).await;
            continue;
        }
        let detail = detail.chars().take(500).collect::<String>();
        return Err(format!(
            "AI 服务返回 HTTP {}：{}；{history}。请先核对服务商后台。",
            status.as_u16(),
            detail
        ));
    }
}

#[cfg(test)]
mod tests;
