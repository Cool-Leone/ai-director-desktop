// DeepSeek DOM adapter. No private service endpoints or authentication tokens.
(function (action, payload) {
  if (location.protocol !== 'https:' || location.hostname !== 'chat.deepseek.com') throw Error('DeepSeek 标签页地址不符。');
  if (payload.conversationUrl && location.href !== payload.conversationUrl) throw Error('DeepSeek 已进入其他对话，未操作。');
  const visible = el => {
    if (!el?.getClientRects().length) return false;
    for (let p = el; p; p = p.parentElement) { const s = getComputedStyle(p); if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') return false; }
    return true;
  };
  const all = (selector, scope = document) => [...scope.querySelectorAll(selector)].filter(visible);
  const text = el => (el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const disabled = el => !el || el.disabled || el.readOnly || el.getAttribute('aria-disabled') === 'true' || el.classList.contains('ds-button--disabled') || el.classList.contains('ds-toggle-button--disabled');
  const editor = all('textarea').find(el => el.name === 'search' || /DeepSeek|发送消息|Message/i.test(el.placeholder ?? ''));
  // This profile metadata contains the public account ID only. Never access
  // the token storage or export browser credentials to task/log files.
  let identity;
  try { const info = JSON.parse(localStorage.getItem('__appKit_userInfo') ?? 'null'); const id = info?.value?.id; if (typeof id === 'string' && id) identity = `DeepSeek 账号 ${id}`; } catch {}
  if (payload.identity && payload.identity !== identity) throw Error('DeepSeek 当前账号与原任务绑定账号不一致，未发送或读取其他账号消息。');
  const login = /\/sign_in(?:\/|$)/.test(location.pathname) || Boolean(all('input[type="tel"],input[type="password"]').length && !editor);
  let composer = editor?.parentElement;
  for (let i = 0; i < 6 && composer && !composer.querySelector('.ds-toggle-button'); i++) composer = composer.parentElement;
  // File cards are siblings of the textarea/control container.
  if (composer?.parentElement?.querySelector('.ds-animated-size-item')) composer = composer.parentElement;
  const controls = composer ? all('button,[role="button"]', composer) : [];
  // The webpage's composer has one primary circle for send/stop, distinct
  // from upload and voice controls. It is never looked up across messages.
  const submit = controls.find(el => el.matches('.ds-button--primary.ds-button--circle'));
  const stop = submit && (/停止|Stop/i.test(submit.getAttribute('aria-label') ?? '') || [...submit.querySelectorAll('svg path')].some(p => /^M2 4\.88C2 3\.68009/.test(p.getAttribute('d') ?? ''))) ? submit : undefined;
  const busy = Boolean(stop || submit?.querySelector('.ds-loading,[data-icon="spin"]') || editor?.readOnly || all('[aria-busy="true"],[data-status="generating"]').some(el => el.closest('.ds-message')));
  const toggle = pattern => composer && all('.ds-toggle-button,[aria-pressed]', composer).find(el => pattern.test(text(el)));
  const thinking = toggle(/深度思考|DeepThink/i), search = toggle(/智能搜索|联网搜索|^搜索$|^Search$/i);
  const selected = el => el?.getAttribute('aria-pressed') === 'true' || el?.classList.contains('ds-toggle-button--selected');
  const modesReady = () => Boolean(thinking && search && selected(thinking) === Boolean(payload.thinking) && selected(search) === Boolean(payload.search));
  const messageRows = all('.ds-message');
  const isAssistant = el => Boolean(el.querySelector('.ds-assistant-message-main-content,.ds-think-content'));
  const users = messageRows.filter(el => !isAssistant(el) && el.querySelector('.ds-collapsible-text'));
  const canonical = value => String(value ?? '').normalize('NFKC').replace(/\r\n/g, '\n').trim();
  const userText = el => {
    const clone = el.querySelector('.ds-collapsible-text')?.cloneNode(true);
    if (!clone) return '';
    clone.querySelectorAll('button,[role="button"],svg').forEach(node => node.remove());
    return canonical(clone.textContent);
  };
  const base = { url: location.href, login, editor: Boolean(editor), identity, busy, userCount: users.length, thinking: selected(thinking), search: selected(search) };
  if (action === 'inspect') return base;
  if (login || !editor || !identity) throw Error('DeepSeek 登录或输入框尚未就绪。');
  if (action === 'modes') {
    for (const [control, wanted, label] of [[thinking, payload.thinking, '深度思考'], [search, payload.search, '智能搜索']]) {
      if (!control) throw Error(`未找到 DeepSeek ${label}开关，未发送。`);
      if (selected(control) !== Boolean(wanted)) { if (disabled(control)) throw Error(`DeepSeek ${label}开关不可用，未发送。`); control.click(); }
    }
    return true;
  }
  if (action === 'modesReady') return modesReady();
  const fileNames = scope => all('.e70accd6,img[alt]', scope).map(el => canonical(el.tagName === 'IMG' ? el.alt : text(el)));
  const sameFiles = names => { const expected = (payload.attachments ?? []).map(f => canonical(f.name)).sort(); return JSON.stringify([...names].sort()) === JSON.stringify(expected); };
  const fileState = () => {
    const names = fileNames(composer), cards = all('.ds-animated-size-item', composer);
    const statusText = cards.map(card => { const clone = card.cloneNode(true); clone.querySelectorAll('.e70accd6,img[alt]').forEach(el => el.remove()); return text(clone); });
    const error = statusText.find(t => /失败|未提取|不支持|超过|过长|繁忙|违反|failed|no text|too (?:large|long)|unsupported|busy|violate/i.test(t)) || '';
    const pending = cards.some(el => all('.ds-loading,[role="progressbar"],svg[aria-label$="%"]', el).length || /上传中|解析中|等待中|Uploading|Parsing|Queuing/i.test(text(el)));
    return { names, error, pending, ready: sameFiles(names) && !error && !pending && !disabled(submit) };
  };
  if (action === 'uploadPrepare') {
    if (busy || disabled(editor) || !modesReady() || fileNames(composer).length) throw Error('DeepSeek 网页已有附件或仍在回复，未覆盖或上传。');
    if (editor.value && canonical(editor.value) !== canonical(payload.prompt)) throw Error('DeepSeek 输入框已有其他草稿，未覆盖。');
    const inputs = [...composer.querySelectorAll('input[type="file"]')];
    if (inputs.length !== 1 || inputs[0].disabled) throw Error('DeepSeek 文件上传控件不可用，未上传。');
    const accepted = inputs[0].accept.toLowerCase().split(',').map(s => s.trim());
    for (const file of payload.attachments ?? []) if (!accepted.includes('.' + file.name.split('.').at(-1).toLowerCase())) throw Error(`DeepSeek 网页暂不支持附件：${file.name}`);
    inputs[0].setAttribute('data-aidy-deepseek-upload', 'true'); return true;
  }
  if (action === 'attachments') return fileState();
  if (action === 'discardAttachments') {
    const names = fileNames(composer);
    const remaining = (payload.attachments ?? []).map(f => canonical(f.name));
    const owned = names.every(name => { const index = remaining.indexOf(name); if (index < 0) return false; remaining.splice(index, 1); return true; });
    if (!owned || busy || (editor.value && canonical(editor.value) !== canonical(payload.prompt))) throw Error('网页草稿已变化，未移除其他附件。');
    for (const card of all('.ds-animated-size-item', composer)) { const remove = card.querySelector('._8402d8c,.c8b3f8a6'); if (!remove) throw Error('未找到附件取消控件。'); remove.click(); }
    return true;
  }
  const ready = () => !busy && !disabled(editor) && !disabled(submit) && canonical(editor.value) === canonical(payload.prompt) && modesReady() && fileState().ready;
  if (action === 'fill') {
    if (busy || disabled(editor) || !modesReady()) throw Error('DeepSeek 仍在回复或对话设置不符，未填写。');
    if (editor.value && canonical(editor.value) !== canonical(payload.prompt)) throw Error('DeepSeek 输入框已有其他草稿，未覆盖。');
    editor.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, payload.prompt);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  if (action === 'ready') return ready();
  if (action === 'send') {
    if (!ready()) throw Error('DeepSeek 提示词、发送按钮或思考搜索状态不符，未发送。');
    submit.click(); return { clicked: true };
  }
  if (action === 'verify' || action === 'stop') {
    // Match both ordinal and immutable virtual-list key once a receipt exists.
    const key = el => el?.closest('[data-virtual-list-item-key]')?.getAttribute('data-virtual-list-item-key') ?? el?.id;
    // Optimistic keys are negative and change after a page reload. Fall back
    // only to the recorded ordinal and exact prompt, never arbitrary text.
    const byId = payload.messageId && users.find(el => key(el) === payload.messageId);
    const anchor = byId || users[Number(payload.userIndex ?? 0)];
    const received = Boolean(anchor && userText(anchor) === canonical(payload.prompt) && sameFiles(fileNames(anchor)));
    const next = received && users.find(el => anchor.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    const replies = received ? messageRows.filter(el => isAssistant(el) && anchor.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && (!next || el.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING)) : [];
    const replyRow = replies.at(-1), body = replyRow?.querySelector('.ds-assistant-message-main-content');
    if (action === 'stop') {
      if (!received || next) throw Error('无法核验 DeepSeek 原消息，未停止其他回复。');
      if (stop && !disabled(stop)) { stop.click(); return { stopClicked: true }; }
      return { stopClicked: false };
    }
    const markdown = node => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent;
      if (node.nodeType !== Node.ELEMENT_NODE || node.matches('button,[role="button"],svg,script,style,.ds-think-content,[aria-hidden="true"],.ds-markdown-code-toolbar')) return '';
      if (node.tagName === 'PRE') return `\n\n\`\`\`\n${node.querySelector('code')?.textContent ?? node.textContent}\n\`\`\`\n\n`;
      const value = [...node.childNodes].map(markdown).join('');
      if (node.tagName === 'BR') return '\n';
      if (/^H[1-6]$/.test(node.tagName)) return `\n\n${'#'.repeat(Number(node.tagName[1]))} ${value}\n\n`;
      if (node.tagName === 'LI') return `\n- ${value}`;
      if (node.tagName === 'STRONG') return `**${value}**`;
      if (node.tagName === 'CODE') return `\`${value}\``;
      if (node.tagName === 'TR') return `\n| ${[...node.children].map(markdown).join(' | ')} |`;
      if (['P', 'DIV', 'UL', 'OL', 'BLOCKQUOTE', 'TABLE'].includes(node.tagName)) return `\n${value}\n`;
      return value;
    };
    const reply = body ? markdown(body).replace(/\n{3,}/g, '\n\n').trim() : '';
    const replyItem = replyRow?.closest('[data-virtual-list-item-key]') ?? replyRow?.parentElement;
    const toolbar = replyItem && all('button,[role="button"]', replyItem).some(el => !el.closest('.ds-message'));
    const messageId = key(anchor);
    return { ...base, received, messageId: /^\d+$/.test(messageId ?? '') && Number(messageId) > 0 ? messageId : null, hasNext: Boolean(next), reply, complete: Boolean(received && !next && body && reply && !busy && toolbar) };
  }
  throw Error(`不支持的 DeepSeek 网页操作：${action}`);
})
