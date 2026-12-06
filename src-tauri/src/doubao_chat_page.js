// Runs in the app-owned conversation tab; common() supplies login/account guards.
(async function (action, payload, common) {
  common('inspect', payload);
  // Doubao unmounts offscreen messages, including the original question once
  // a long answer scrolls to its end. Read a fully laid-out conversation for
  // both the send baseline and receipt/reply checks; DOM counts from a partial
  // viewport cannot identify a turn. No message data is taken from app state.
  const restore = await (async () => {
    if (!['inspect', 'beforeSend', 'send', 'verify', 'stop'].includes(action)) return () => {};
    const scroller = document.querySelector('[data-testid="message-list"] .scroller');
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 1) return () => {};
    const properties = ['height', 'min-height', 'max-height'];
    const saved = properties.map(name => [name, scroller.style.getPropertyValue(name), scroller.style.getPropertyPriority(name)]);
    const top = scroller.scrollTop;
    const atBottom = top + scroller.clientHeight >= scroller.scrollHeight - 2;
    const settle = () => new Promise(resolve => setTimeout(resolve, 60));
    const restore = async () => {
      for (const [name, value, priority] of saved) {
        if (value) scroller.style.setProperty(name, value, priority);
        else scroller.style.removeProperty(name);
      }
      if (scroller.isConnected) {
        scroller.scrollTop = atBottom ? scroller.scrollHeight : top;
        await settle();
      }
    };
    try {
      let previousHeight = -1;
      for (let attempt = 0; attempt < 8; attempt++) {
        const height = Math.max(scroller.scrollHeight, scroller.clientHeight);
        if (height > 200000) throw Error('网页对话过长，无法完整核验原消息和回复；未重新发送。');
        for (const name of properties) scroller.style.setProperty(name, `${height}px`, 'important');
        scroller.scrollTop = 0;
        await settle();
        if (!scroller.isConnected) throw Error('网页对话在读取期间发生变化，请继续读取原回复。');
        if (height === previousHeight && scroller.scrollHeight <= scroller.clientHeight + 1) return restore;
        previousHeight = height;
      }
      throw Error('网页完整消息区域尚未稳定，请继续读取原回复；未重新发送。');
    } catch (error) {
      await restore();
      throw error;
    }
  })();
  try {
  const base = common('inspect', payload);
  const visible = el => Boolean(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  const all = selector => [...document.querySelectorAll(selector)].filter(visible);
  const one = selector => all(selector)[0];
  const text = el => (el?.innerText ?? '').trim();
  const disabled = el => !el || el.disabled || el.getAttribute('aria-disabled') === 'true' || el.getAttribute('data-disabled') === 'true';
  const mode = () => text(one('[data-testid="chat_input_action_mode"]'));
  const model = () => text(one('[data-testid="chat_input_action_model"]'));
  const normal = () => mode() === '对话';
  // The current webpage labels this control “快速”; older pages included “豆包”.
  const fast = () => /^(?:豆包\s*[·・]?\s*)?快速$/.test(model());
  const toggle = el => { if (el?.getAttribute('aria-haspopup') === 'menu') el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); else el?.click(); };
  const stop = () => one('[data-testid="stop_generate_button"], [data-testid="message_stop_button"], [data-testid="chat_input_stop_button"], button[aria-label*="停止生成"], button[aria-label="停止回答"]');
  const quotaFrom = value => ({ status: value.length < 240 && !/意思|表示|解释|例如|示例|提示语|这句话|[“”「」]/.test(value) && /(?:对话|聊天|消息|提问|快速模式).{0,20}(?:次数|额度|上限).{0,12}(?:用完|不足|达到|耗尽)|(?:今日|今天|本日).{0,8}(?:提问|对话|消息).{0,8}(?:已达上限|次数已用完)|请求过于频繁|操作过于频繁/.test(value) ? 'exhausted' : 'unknown' });
  const quota = () => quotaFrom(all('[data-testid*="quota"], [role="dialog"], [role="alert"]').map(text).filter(value => !/视频|图像|图片|生图/.test(value)).join('\n'));
  const messageText = el => {
    const body = el.querySelector('[data-testid="message_text_content"]');
    if (!body && el.querySelector('img,[data-testid="mdbox_image"]')) return '';
    const content = (body ?? el).cloneNode(true);
    content.querySelectorAll('button,[role="button"]').forEach(button => { if (/^(展开全部|展开|收起|复制)$/.test(button.textContent.trim())) button.remove(); });
    return content.textContent.replace(/\r\n/g, '\n').trim();
  };
  // The webpage inserts typography spaces around Chinese quotes and punctuation.
  const canonical = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, '');
  const textBodies = el => [...el.querySelectorAll('[data-testid="message_text_content"]')]
    .filter(body => !body.parentElement?.closest('[data-testid="message_text_content"]'));
  const fileOnly = value => {
    let remaining = canonical(value);
    let found = false;
    for (const name of payload.documentNames ?? []) {
      const filename = canonical(name);
      if (remaining.includes(filename)) { remaining = remaining.replace(filename, ''); found = true; }
    }
    // File cards also render format, size and parsing status. Never skip an
    // unrelated user message just because it mentions the same filename.
    return found && /^(?:(?:PDF|DOCX?|PPTX?|XLSX?|TXT|MD|CSV|Word|Excel|PowerPoint)|\d+(?:\.\d+)?(?:KB|MB|GB|B)|[·・|，,]|解析完成|已上传|上传成功)*$/i.test(remaining);
  };
  const promptMatches = el => {
    const target = canonical(payload.prompt);
    const bodies = textBodies(el);
    const original = bodies.length ? bodies : [el];
    const content = original.filter(body => !fileOnly(body.textContent)).map(body => {
      const clone = body.cloneNode(true);
      // A file card may share the same text container as the actual prompt.
      // Remove only a complete known filename/metadata subtree, never text
      // surrounding the prompt or arbitrary filename substrings.
      clone.querySelectorAll('*').forEach(node => { if (fileOnly(node.textContent)) node.remove(); });
      return clone;
    });
    const values = [original.map(body => messageText(body)).join('\n\n'), original.map(body => markdown(body)).join('\n\n'),
      content.map(body => messageText(body)).join('\n\n'), content.map(body => markdown(body)).join('\n\n')];
    if (values.some(value => canonical(value) === target)) return true;
    // Markdown renderers discard the written numbers after the first item:
    // "1., 2., 2." is displayed as "1., 2., 3.". Only those generated
    // markers may differ; list starts, explicit values and all body text stay exact.
    const ordinalToken = '\u0000ordered-item\u0000';
    const escapeToken = '\u0000markdown-escape\u0000';
    const ruleToken = '\u0000markdown-rule\u0000';
    if ([ordinalToken, escapeToken, ruleToken].some(token => target.includes(token))) return false;
    return [original, content].some(bodies => {
      const value = canonical(bodies.map(body => markdown(body, ordinalToken, escapeToken, ruleToken)).join('\n\n'));
      if (![ordinalToken, escapeToken, ruleToken].some(token => value.includes(token))) return false;
      // Outside code, Markdown consumes a backslash before ASCII punctuation
      // (e.g. the JSON escape example \" displays as "). Only DOM text nodes
      // permit that source escape; reconstructed formatting and code stay exact.
      // A thematic break loses its source marker and length in the DOM.
      // Permit equivalent Markdown only at an actual <hr>, keeping literal
      // punctuation in prose and code exact.
      const pattern = value.split(ruleToken).map(section => section.split(escapeToken).map(part => part.split(ordinalToken)
        .map(literal => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[0-9]+\\.')).join('\\\\?')).join('(?:-{3,}|\\*{3,}|_{3,})');
      return new RegExp(`^${pattern}$`).test(target);
    });
  };
  const messageId = el => el?.getAttribute('data-message-id') || el?.querySelector('[data-testid="message_content"][data-message-id]')?.getAttribute('data-message-id') || el?.id || null;
  // Preserve formatting from the answer only; thinking text and toolbar controls stay out.
  const markdown = (root, ordinalToken = null, escapeToken = null, ruleToken = null) => {
    const walk = node => {
      if (node.nodeType === Node.TEXT_NODE) {
        const value = node.textContent;
        return escapeToken && !node.parentElement?.closest('code,pre')
          ? value.replace(/[!-/:-@\[-`{-~]/g, character => escapeToken + character)
          : value;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      const tag = node.tagName.toLowerCase();
      if (['button', 'svg', 'script', 'style'].includes(tag) || node.getAttribute('aria-hidden') === 'true' || node.matches('[data-testid*="thinking"],[data-testid*="reasoning"],[data-testid*="message_action"], [data-testid="message_toolbar"]')) return '';
      const body = () => [...node.childNodes].map(walk).join('');
      if (tag === 'pre') { const code = node.querySelector('code') ?? node; const language = code.className.match(/language-([\w+-]+)/)?.[1] ?? ''; return `\n\n\`\`\`${language}\n${code.textContent.trimEnd()}\n\`\`\`\n\n`; }
      if (tag === 'code') return '`' + body() + '`';
      if (tag === 'br') return '\n';
      if (tag === 'hr') return '\n\n' + (ruleToken ?? '---') + '\n\n';
      if (tag === 'strong' || tag === 'b') return '**' + body() + '**';
      if (tag === 'em' || tag === 'i') return '*' + body() + '*';
      if (/^h[1-6]$/.test(tag)) return '\n\n' + '#'.repeat(Number(tag[1])) + ' ' + body() + '\n\n';
      if (tag === 'a') { const href = node.getAttribute('href') ?? ''; return /^https?:\/\//.test(href) ? `[${body()}](${href})` : body(); }
      if (tag === 'li') {
        let marker = '- ';
        const list = node.parentElement;
        if (list?.tagName === 'OL') {
          // Doubao splits lists around intervening paragraphs and resumes with
          // <ol start="2">. Preserve those numbers for exact receipt matching.
          const items = [...list.children].filter(child => child.tagName === 'LI');
          const step = list.reversed ? -1 : 1;
          let ordinal = list.hasAttribute('start') ? list.start : list.reversed ? items.length : 1;
          for (const item of items) {
            if (item.hasAttribute('value')) ordinal = item.value;
            if (item === node) break;
            ordinal += step;
          }
          marker = `${ordinal}. `;
          if (ordinalToken && items.indexOf(node) > 0 && !node.hasAttribute('value')) marker = ordinalToken;
        }
        return '\n' + marker + body().trim();
      }
      if (tag === 'blockquote') return '\n\n' + body().trim().split('\n').map(line => '> ' + line).join('\n') + '\n\n';
      if (tag === 'table') {
        const rows = [...node.querySelectorAll('tr')].map(row => [...row.children].map(cell => walk(cell).trim().replace(/\|/g, '\\|').replace(/\n/g, '<br>')));
        if (!rows.length) return '';
        return '\n\n' + [rows[0], rows[0].map(() => '---'), ...rows.slice(1)].map(row => '| ' + row.join(' | ') + ' |').join('\n') + '\n\n';
      }
      if (['p', 'div', 'ul', 'ol'].includes(tag)) return '\n\n' + body() + '\n\n';
      return body();
    };
    return walk(root).replace(/\n[ \t]+\n/g, '\n\n').replace(/\n{3,}/g, '\n\n').trim();
  };
  const state = () => {
    const users = all('[data-testid="send_message"]');
    let anchor;
    if (payload.messageId) anchor = users.find(el => messageId(el) === payload.messageId);
    else {
      const start = Number(payload.userIndex ?? 0);
      // Uploaded files may appear in separate bubbles before the text bubble.
      for (let index = start; index <= start + Number(payload.referenceCount ?? 0); index++) {
        const candidate = users[index];
        if (!candidate) break;
        const value = canonical(messageText(candidate));
        if (promptMatches(candidate)) { anchor = candidate; break; }
        if (value && !fileOnly(value)) break;
      }
    }
    // Reconstruct Markdown from DOM formatting instead of discarding literal
    // punctuation from prompts. Still require the entire original message at
    // its recorded position/ID, never a substring or an arbitrary duplicate.
    const matched = Boolean(anchor && promptMatches(anchor));
    const next = matched ? users[users.indexOf(anchor) + 1] : undefined;
    const replies = all('[data-testid="receive_message"]').filter(el => matched && Boolean(anchor.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) && (!next || Boolean(el.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING)));
    const busy = (!next && Boolean(stop())) || replies.some(el => [...el.querySelectorAll('[data-show-indicator="true"],[data-status="generating"],[data-status="pending"],[data-streaming="true"],[aria-busy="true"]')].some(visible));
    const reply = replies.flatMap(el => { const bodies = textBodies(el); return (bodies.length ? bodies : [el])
      .filter(body => !body.closest('[data-testid*="thinking"],[data-testid*="reasoning"],.message-node-cot-summary'))
      .map(body => markdown(body)); }).filter(Boolean).join('\n\n');
    const q = quotaFrom(replies.map(text).join('\n'));
    const done = replies.some(el => el.querySelector('[data-testid="message_action_copy"], [data-testid="message_action_regenerate"]'));
    return { received: matched, complete: Boolean(matched && reply && done && !busy), busy, reply, quota: q, url: location.href, hasNext: Boolean(next), messageId: matched ? messageId(anchor) : null };
  };
  if (action === 'inspect') return { ...base, chatMode: mode(), chatModel: model(), chatQuota: quota(), chatBusy: Boolean(stop()) };
  if (action === 'mode') {
    if (normal()) return true;
    const tab = all('[data-testid="conversation-mode-switch"] button').find(el => text(el) === '对话');
    if (tab) tab.click();
    else { const option = all('[role="menuitem"],[role="menuitemradio"],[role="option"]').find(el => text(el) === '对话'); if (option) option.click(); else toggle(one('[data-testid="chat_input_action_mode"]')); }
    return normal();
  }
  if (action === 'model') {
    if (fast()) return true;
    const option = all('[role="menuitem"],[role="menuitemradio"],[role="option"]').find(el => /^(?:豆包\s*)?快速(?:\s|$)/.test(text(el)));
    if (option) { if (disabled(option)) throw Error('豆包快速模式当前不可用，未发送。'); option.click(); }
    else { const trigger = one('[data-testid="chat_input_action_model"]'); if (trigger?.getAttribute('aria-expanded') !== 'true') toggle(trigger); }
    return fast();
  }
  if (action === 'beforeSend' || action === 'send') {
    if (base.login || !normal() || !fast()) throw Error('登录、对话模式或豆包快速模型不符，未发送。');
    if (quota().status === 'exhausted') return { quotaExhausted: true };
    if (canonical(base.text) !== canonical(payload.prompt) || base.count !== payload.referenceCount || base.busy || base.failed || !base.sendReady || stop()) throw Error('文字、附件上传解析或回复状态不符，未发送。');
    if (base.userMessageCount !== payload.userIndex) throw Error('网页对话新增了其他消息，未发送。');
    if (action === 'send') one('[data-testid="chat_input_send_button"],button[aria-label="发送"],button[aria-label="发送消息"]').click();
    return { ready: true };
  }
  if (action === 'verify') return state();
  if (action === 'stop') { const s = state(); if (!s.received || s.hasNext) throw Error('无法核验本条回复，未停止其他消息。'); const button=stop(); if(button&&!disabled(button)){button.click();return {...s,stopClicked:true};} return {...s,stopClicked:false}; }
  throw Error('未知豆包对话操作。');
  } finally {
    await restore();
  }
})
