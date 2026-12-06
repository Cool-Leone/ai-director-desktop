// Runs only inside the dedicated Doubao tab. No credentials or cookies are read.
(function (action, payload) {
  // Guard every action, including model controls and upload preparation.
  if (payload.expectedConversationUrl && location.href !== payload.expectedConversationUrl) {
    throw new Error('标签页已切换到其他对话，已停止操作本任务。');
  }
  const visible = (element) => Boolean(element && element.getClientRects().length && getComputedStyle(element).visibility !== "hidden");
  const one = (selector) => [...document.querySelectorAll(selector)].find(visible);
  const editor = () => one('[data-testid="chat_input_input"] [contenteditable="true"], [contenteditable="true"].ProseMirror, textarea[data-testid="chat_input_input"], textarea[placeholder*="消息"]');
  const composer = () => editor()?.closest('[data-testid="chat_input"]') ?? editor()?.parentElement?.parentElement;
  const send = () => one('[data-testid="chat_input_send_button"], button[aria-label="发送"], button[aria-label="发送消息"]');
  const text = (element) => ((element?.matches('textarea, input') ? element.value : element?.innerText) ?? "").replace(/\r\n/g, "\n").trim();
  const accountIdentity = () => {
    // Use the account avatar itself. Skill cards and composer modes also have
    // images and can be lower on screen than the real sidebar account.
    const avatar = one('[data-testid="chat_header_avatar_button"]');
    const accountButton = avatar?.closest('button, [role="button"]') ?? one('[data-testid="user-menu-button"]');
    const nicknameFrom = element => {
      const value = text(element);
      const match = value.match(/^(.{1,64}?)\s*(?:标准套餐|免费套餐|专业套餐|会员套餐|基础套餐|体验套餐)$/);
      if (match) return match[1].trim();
      return value.split(/\r?\n/).map(item => item.trim()).find(item => item && !/^(?:标准套餐|免费套餐|专业套餐|会员套餐|基础套餐|体验套餐)$/.test(item)) || null;
    };
    if (accountButton && nicknameFrom(accountButton)) return nicknameFrom(accountButton);
    const explicit = text(one('[data-testid="sidebar_user_name"], [data-testid="user_name"], [data-testid="user-name"], [data-testid="profile-name"], [class*="user-nickname"], [class*="userNickname"]'));
    if (explicit) return explicit;
    // The sidebar account button contains the nickname followed by the plan.
    // Scope to the bottom avatar control, excluding account choices in a menu.
    const controls = [...document.querySelectorAll('button, [role="button"], [data-testid="user-menu-button"]')].filter(element => visible(element)
      && !element.closest('[role="menu"], [data-skill-panel-action], [data-testid="chat_input"]')
      && !element.matches('[data-testid^="chat_input_"], [data-testid^="skill_bar_"]')
      && element.querySelector('img') && element.getBoundingClientRect().top > innerHeight * .7
      && element.getBoundingClientRect().left < innerWidth * .25 && text(element).length < 100
      && /(?:标准套餐|免费套餐|专业套餐|会员套餐|基础套餐|体验套餐)$/.test(text(element)))
      .sort((a,b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
    for (const element of controls) {
      const value = text(element);
      const match = value.match(/^(.{1,64}?)\s*(?:标准套餐|免费套餐|专业套餐|会员套餐|基础套餐|体验套餐)$/);
      if (match) return match[1].trim();
    }
    const currentRows = [...document.querySelectorAll('[role="menu"] [data-testid="avatar_menu_account_row"]')]
      .filter(element => visible(element) && (element.getAttribute('aria-current') === 'true' || element.getAttribute('aria-current') === 'page' || element.getAttribute('aria-selected') === 'true' || element.getAttribute('aria-checked') === 'true'));
    if (currentRows.length === 1) return text(currentRows[0].querySelector('span')) || null;
    return null;
  };
  const currentAccountIdentity = accountIdentity();
  if (payload.expectedAccountIdentity && !currentAccountIdentity) throw new Error('无法核验当前豆包账号，已停止操作本任务。请等待账号页面加载完成后重试。');
  if (payload.expectedAccountIdentity && currentAccountIdentity && currentAccountIdentity !== payload.expectedAccountIdentity) throw new Error(`豆包当前账号与任务绑定账号不同，已停止操作。任务绑定“${payload.expectedAccountIdentity}”，当前检测到“${currentAccountIdentity}”。请在共用豆包浏览器的账号菜单切换回绑定账号后继续。`);
  const quotaFromText = (value) => {
    const exhausted = /免费(?:额度|次数).{0,12}(?:已?用完|用尽|耗尽|不足|剩余\s*0\s*次)|剩余(?:视频生成)?免费(?:额度|次数)\s*[：:]?\s*0\s*次/.test(value)
      || (/(?:视频|创作)/.test(value) && /(?:近\s*\d+\s*天|本周|今日|今天|本日)?(?:的)?\s*(?:创作|视频生成)?额度\s*(?:已经|已)?(?:用完(?:了)?|用尽|耗尽|不足)/.test(value));
    const paid = value.split(/[。；;\n]/).some(part => /(?:本次|继续生成|生成视频).{0,12}(?:将消耗|将使用|会消耗|需要消耗|需消耗|将扣除|需要支付).{0,6}(?:付费额度|付费次数|积分|金币|费用)/.test(part)
      && !/(?:不会|无需|不需要|不必|不)(?:再)?(?:消耗|使用|扣除|支付)/.test(part));
    const remaining = value.match(/(?:视频生成|生成视频).{0,12}(?:免费额度|免费次数).{0,8}(?:剩余|还剩|可用)\s*[：:]?\s*(\d+)\s*次|剩余(?:视频生成)?免费(?:额度|次数)\s*[：:]?\s*(\d+)\s*次/);
    const count = remaining ? Number(remaining[1] ?? remaining[2]) : null;
    return { status: exhausted || paid || count === 0 ? 'exhausted' : count > 0 ? 'available' : 'unknown', remaining: count, paidConfirmation: paid };
  };
  const quota = () => {
    // Read explicit video quota controls only; ordinary time-window percentages,
    // user prompts and unrelated old replies are not video quota evidence.
    const roots = [...document.querySelectorAll('[data-testid*="video-quota"], [data-testid*="video_quota"], [data-testid*="quota"], [data-input-engine-actionbar-control-key], [role="dialog"], [role="menu"]')].filter(visible);
    const content = roots.map(text).filter(value => /视频|生成视频/.test(value) && /免费(?:额度|次数)|付费额度/.test(value)).join('\n');
    return quotaFromText(content);
  };
  const assertFreeQuota = () => { if (quota().status === 'exhausted') throw new Error('免费额度不足或需要付费确认，已停止发送。'); };
  const disabled = (element) => !element || element.disabled || element.getAttribute("aria-disabled") === "true" || element.getAttribute("data-disabled") === "true";
  const login = () => Boolean(one('[data-testid="to_login_button"], [data-testid="login-modal"], [data-testid="login_dialog"]'));
  const messageText = (element) => text(element).replace(/\s+/g, " ");
  const matchesPrompt = () => messageText(editor()) === (payload.prompt ?? "").trim().replace(/\s+/g, " ");
  // Doubao renders Markdown and may collapse long user messages. Read only user
  // message content (including the collapsed part), excluding replies and sidebar titles.
  const canonical = (value) => (value ?? "").normalize("NFKC").replace(/[·・]/g, "・").replace(/[\s#*`~]/g, "");
  const userMessages = () => [...document.querySelectorAll('[data-testid="send_message"]')].filter(visible);
  const matchesMessage = (element, expected) => {
    const content = element.querySelector('[data-testid="message_text_content"]') ?? element;
    const clone = content.cloneNode(true);
    // Collapsed prompts include an expand control in their textContent. It is
    // UI text, not part of the submitted prompt; never accept partial prompts.
    clone.querySelectorAll('button, [role="button"]').forEach(control => {
      if (/^(?:展开全部|展开|收起|复制)$/.test((control.textContent ?? '').trim())) control.remove();
    });
    const target = canonical(expected);
    const renderedMatches = (value) => {
      const actual = canonical(value);
      if (actual === target) return true;
      // In video mode Doubao adds a skill prefix and the selected duration to
      // the posted message. Accept only these known decorations, not partial prompts.
      if (!actual.startsWith('生成视频:')) return false;
      const body = actual.slice('生成视频:'.length);
      return body === target || (body.startsWith(target) && /^,\d+(?:\.\d+)?(?:s|秒)$/.test(body.slice(target.length)));
    };
    return renderedMatches(clone.textContent) || renderedMatches(text(content));
  };
  const matchingMessages = () => userMessages().filter((element) =>
    [payload.prompt, ...(payload.alternatePrompts ?? [])].filter(Boolean).some((expected) => matchesMessage(element, expected)));
  const posted = () => matchingMessages().length;
  const videoModel = () => one('[data-input-engine-actionbar-control-key="video-model"]')?.innerText?.replace(/\s+/g, " ").trim() ?? "";
  const durationTrigger = () => one('[data-input-engine-actionbar-render-entry-key="video-generation-params-panel"]');
  const videoDuration = () => {
    const match = text(durationTrigger()).match(/(?:^|[·・\s])(\d+(?:\.\d+)?)\s*(?:s|秒)(?:$|\s)/i);
    return match ? Number(match[1]) : null;
  };
  const durationSection = () => {
    const trigger = durationTrigger();
    const id = trigger?.getAttribute('data-creation-params-panel-id');
    const panel = [...document.querySelectorAll('[role="menu"], [role="dialog"]')].find(element => visible(element) && id && element.getAttribute('data-creation-params-panel-id') === id);
    return [...(panel?.querySelectorAll('section') ?? [])].find(element => /^时长(?:\s|$)/.test(text(element)));
  };
  const durationControls = () => {
    const root = durationSection();
    if (!root) return { ready: false };
    const slider = [...root.querySelectorAll('[role="slider"]')].find(visible);
    if (slider) {
      const labels = [...text(root).matchAll(/(\d+(?:\.\d+)?)\s*(?:s|秒)/gi)].map(match => Number(match[1]));
      const min = Number(slider.getAttribute('aria-valuemin')), max = Number(slider.getAttribute('aria-valuemax')), now = Number(slider.getAttribute('aria-valuenow'));
      const secondsMin = labels.at(-2), secondsMax = labels.at(-1);
      if (disabled(slider) || slider.closest('[aria-disabled="true"], [data-disabled]')) throw new Error('网页时长控件当前不可用，未发送。');
      if (labels.length < 3 || !Number.isInteger(max - min) || max <= min || max - min > 120 || secondsMax <= secondsMin) throw new Error('无法读取网页时长范围，未发送。');
      const step = (secondsMax - secondsMin) / (max - min);
      return { ready: true, slider: true, now, min, max, durations: Array.from({length:max-min+1},(_,index)=>Number((secondsMin+index*step).toFixed(6))) };
    }
    const options = [...root.querySelectorAll('button, [role="option"], [role="menuitemradio"]')].filter(element => visible(element) && !disabled(element) && !element.hasAttribute('data-disabled') && /^\d+(?:\.\d+)?\s*(s|秒)$/i.test(text(element)));
    return { ready: true, slider: false, durations: options.map(element => Number(text(element).match(/[\d.]+/)[0])) };
  };
  const conversationState = () => {
    if (payload.expectedConversationUrl && location.href !== payload.expectedConversationUrl) {
      throw new Error('标签页已切换到其他对话，已停止读取本任务的视频。');
    }
    const users = userMessages();
    const original = matchingMessages().at(-1);
    const latestUser = users.at(-1);
    const followup = latestUser && [payload.confirmation, payload.resendPrompt, ...(payload.priorResendPrompts ?? [])].filter(Boolean).some((expected) => matchesMessage(latestUser, expected));
    const anchor = followup ? latestUser : original;
    const nextUser = users.find(element => anchor && Boolean(anchor.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING));
    const relatedReply = element => visible(element) && anchor && Boolean(anchor.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)
      && (!nextUser || Boolean(element.compareDocumentPosition(nextUser) & Node.DOCUMENT_POSITION_FOLLOWING));
    const latest = [...document.querySelectorAll('[data-testid="receive_message"]')].filter((element) =>
      relatedReply(element)).at(-1);
    // A reply may have several text blocks; the quota warning can follow the
    // first block containing only a promise to generate.
    const replyClone = latest?.cloneNode(true);
    replyClone?.querySelectorAll('[data-testid="ref-content"], blockquote, button, [role="button"]').forEach(element => element.remove());
    const reply = replyClone ? (replyClone.textContent ?? '').replace(/\s+/g, ' ').trim() : "";
    const assistantBusy = Boolean(one('[data-testid="stop_generate_button"], [data-testid="message_stop_button"], [data-testid="chat_input_stop_button"], button[aria-label*="停止生成"]'));
    const restrictionNotice = /版权限制|更换输入(?:内容)?后重试/.test(reply);
    const failureNotice = /(?:^|[。！!?，,]\s*)(?:(?:本次|此次|这次)(?:视频)?|视频)?生成失败(?:了)?(?:[，,。.!！：:]|$)/.test(reply);
    const replyQuota = quotaFromText(reply);
    const retryNotice = (restrictionNotice || failureNotice) && replyQuota.status !== 'exhausted'
      && !/额度不足|次数不足|积分不足|无法生成|不支持.{0,12}(视频|时长|比例)/.test(reply);
    const replyActions = latest && [...latest.querySelectorAll('button, [role="button"]')].some(control => visible(control)
      && /^(复制|复制全文|复制回答|重新生成)$/.test(control.getAttribute('aria-label') || control.getAttribute('title') || text(control)));
    const replyComplete = Boolean(latest && (latest.querySelector('[data-testid="message_action_copy"], [data-testid="message_action_regenerate"]') || replyActions || restrictionNotice || failureNotice || replyQuota.status === 'exhausted')
      && !latest.querySelector('[data-show-indicator="true"]') && !assistantBusy);
    const generationFailed = /额度不足|次数不足|积分不足|无法生成|不支持.{0,12}(视频|时长|比例)/.test(reply) || restrictionNotice || failureNotice;
    const currentReply = Boolean(anchor && latestUser === anchor && replyComplete);
    // A plain promise to generate is not evidence of a video task. Require a
    // video element or an explicit generation card/status inside the assistant reply.
    const relatedReplies = [...document.querySelectorAll('[data-testid="receive_message"]')].filter(relatedReply);
    // Doubao mounts the video player only after clicking its cover. A completed
    // reply with a cover and a play marker is already a usable video result.
    const completedReply = element => /(?:^|[。！？.!?]\s*)(?:(?:你的|您的)?视频(?:已经|已)?(?:生成好了|生成完成)|生成成功)(?=$|[。！.!]|\s)/.test(messageText(element.querySelector('[data-testid="message_text_content"]')));
    const completedPreviews = relatedReplies.filter(completedReply)
      .flatMap(element => [...element.querySelectorAll('[class*="block-video-"]')])
      .filter(element => visible(element) && !element.closest('[data-testid="ref-content"]')
        && [...element.querySelectorAll('img')].some(img => visible(img) && img.complete && img.naturalWidth > 0)
        && (element.querySelector('[data-video-conner-tag="true"], [class*="play-icon-wrapper-"]')
          || (action === 'prepareVideoDownload' && element.dataset.aidyDownloadOpened)));
    // A mounted player can be a loading placeholder. Text and generic success
    // attributes can also describe a future result or a successful upload.
    const completeCard = element => completedPreviews.includes(element) || (element.tagName === "VIDEO"
      && Boolean(element.currentSrc) && element.readyState >= 2 && Number.isFinite(element.duration) && element.duration > 0);
    const cards = [...completedPreviews, ...relatedReplies.flatMap((reply) => [...reply.querySelectorAll('[data-testid*="video"], [data-testid*="generation"], [data-status], video')])].filter((element) =>
      visible(element) && !element.closest('[data-testid="ref-content"]') && !/^(failed|error|cancelled|canceled)$/.test(element.getAttribute('data-status') ?? "")
      && (completeCard(element) || /生成中|正在生成|排队中|等待生成/.test(text(element)) || /^(generating|queued)$/.test(element.getAttribute('data-status') ?? ""))
      // A later explicit failure ends an earlier queue card. A new card appearing
      // after that notice still cancels retry, including during reference upload.
      && (!(currentReply && generationFailed) || completeCard(element) || Boolean(latest.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)));
    const card = cards.find(completeCard) ?? cards[0];
    const result = card && completeCard(card) ? (card.closest('[class*="block-video-"]') ?? card) : null;
    // The cover has no download URL until Doubao mounts its player. Only open
    // the verified result for this task; this never submits a chat message.
    const canvasVideos = () => [...document.querySelectorAll('[data-testid="canvas_panel_container"] video')];
    const downloadOpenings = window[Symbol.for('aidy.doubao.downloadOpenings')] ??= new WeakMap();
    if (action === 'prepareVideoDownload' && result && !result.querySelector('video') && result.tagName !== 'VIDEO'
      && !result.dataset.aidyDownloadOpened) {
      const play = result.querySelector('[data-video-conner-tag="true"], [class*="play-icon-wrapper-"]');
      if (play) {
        if (canvasVideos().some(visible)) throw new Error('请先关闭豆包网页中已打开的视频画布，再重试自动导入。');
        downloadOpenings.set(result, { url: location.href, priorVideos: new Set(canvasVideos()), openedAt: Date.now() });
        result.dataset.aidyDownloadOpened = 'true'; play.click();
      }
    }
    const videos = result ? (result.tagName === 'VIDEO' ? [result] : [...result.querySelectorAll('video')]) : [];
    // Some Doubao results mount in the side canvas. Accept only a newly mounted
    // player following our own click on this result, within the download wait.
    const opening = result && downloadOpenings.get(result);
    if (action === 'prepareVideoDownload' && !videos.length && opening?.url === location.href
      && Date.now() - opening.openedAt <= 15_000) {
      const mounted = canvasVideos().filter(video => visible(video) && !opening.priorVideos.has(video));
      if (mounted.length === 1) videos.push(mounted[0]);
    }
    const resultVideoUrls = videos.flatMap(video => [video.currentSrc, video.getAttribute('src'), ...[...video.querySelectorAll('source')].map(source => source.getAttribute('src'))])
      .filter(url => url && /^https:\/\//i.test(url));
    if (action === 'prepareVideoDownload' && result?.dataset.aidyDownloadOpened && resultVideoUrls.length) {
      videos.forEach(video => { video.muted = true; video.pause(); });
      delete result.dataset.aidyDownloadOpened;
      downloadOpenings.delete(result);
    }
    // This is Doubao's submitted video-job acknowledgement, not a generic
    // assistant promise. It has no generation card while the job is queued.
    const generationAcknowledged = Boolean(currentReply && !generationFailed
      && /^本次使用\s*Seedance\s*[\d.]+\s*(?:Fast|Mini|Pro)?\s*生成[，,]\s*预计等待\s*\d+(?:\.\d+)?\s*(?:秒|分钟)/i.test(reply));
    const needsConfirmation = /确认后.{0,20}(开始|启动).{0,8}生成|请.{0,12}确认.{0,12}(开始|生成)|是否.{0,8}(确认|(?:继续|开始)?生成)/s.test(reply);
    const confirmationRequested = Boolean(currentReply && needsConfirmation && !card && !generationFailed);
    const retryRequested = Boolean(currentReply && retryNotice && !card);
    const quotaExhausted = Boolean(currentReply && !card && replyQuota.status === 'exhausted');
    const resendRequested = !quotaExhausted && (confirmationRequested || retryRequested);
    if (action === 'stop') {
      if(!original||nextUser)throw Error('无法核验原视频任务，未停止其他消息；记录已保留。');
      const scoped=relatedReplies.flatMap(el=>[...el.querySelectorAll('[data-testid="video_cancel_button"], [data-testid="generation_cancel_button"], button, [role="button"]')]).find(el=>visible(el)&&!disabled(el)&&(/^(取消生成|停止生成|取消任务|停止任务)$/.test(text(el))||el.matches('[data-testid="video_cancel_button"], [data-testid="generation_cancel_button"]')));
      const button=scoped??one('[data-testid="stop_generate_button"], [data-testid="message_stop_button"], [data-testid="chat_input_stop_button"], button[aria-label*="停止生成"]');
      if(button&&!disabled(button)){button.click();return {stopClicked:true};}
      return {stopClicked:false};
    }
    return {
      hasNext: Boolean(nextUser), cancelled: Boolean(original && !nextUser && !card && !generationAcknowledged && !assistantBusy && relatedReplies.some(el => el.querySelector('[data-status="cancelled"],[data-status="canceled"]'))),
      taskMatched: Boolean(original), accepted: posted() > (payload.previousPosted ?? 0) && text(editor()) === "",
      matchedReferenceCount: original ? [...original.querySelectorAll('img')].filter(img => visible(img) && img.complete && img.naturalWidth > 0).length : 0,
      login: login(), url: location.href, reply, replyComplete, assistantBusy,
      quotaExhausted, paidConfirmation: Boolean(quotaExhausted && replyQuota.paidConfirmation),
      needsConfirmation, generationStarted: Boolean(card || generationAcknowledged),
      generationComplete: Boolean(card && completeCard(card)),
      resultVideoUrls: [...new Set(resultVideoUrls)],
      generationFailed: Boolean(currentReply && generationFailed), confirmationRequested, retryRequested, resendRequested,
      canConfirm: Boolean(!quotaExhausted && confirmationRequested && !text(editor()) && !uploadState().count && !uploadState().busy),
      canResend: Boolean(resendRequested && !text(editor()) && !uploadState().count && !uploadState().busy),
      resendAccepted: Boolean(payload.resendPrompt && latestUser && matchesMessage(latestUser, payload.resendPrompt) && !text(editor())
        && users.filter(element => matchesMessage(element, payload.resendPrompt)).length > (payload.resendPreviousPosted ?? 0)),
      model: videoModel(),
    };
  };
  const accountRows = () => [...document.querySelectorAll('[role="menu"] [data-testid="avatar_menu_account_row"]')].filter(visible);
  const accountRowName = element => text(element.querySelector('span'));
  if (action === 'openAccountMenu') {
    if (accountRows().length) return true;
    const avatar = one('[data-testid="chat_header_avatar_button"]');
    const button = avatar?.closest('button, [role="button"]');
    if (!button) throw new Error('未找到豆包已登录账号菜单。');
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    button.click(); return true;
  }
  if (action === 'accountMenu') return accountRows().filter(element => !disabled(element)).map(element => ({ identity: accountRowName(element) })).filter(item => item.identity);
  if (action === 'selectAccount') {
    const rows = accountRows().filter(element => !disabled(element) && accountRowName(element) === payload.identity);
    if (rows.length !== 1) throw new Error('未找到唯一的已登录备用账号，未切换。');
    rows[0].click(); return true;
  }
  if (action === 'closeAccountMenu') {
    if (accountRows().length) {
      const avatar = one('[data-testid="chat_header_avatar_button"]');
      const button = avatar?.closest('button, [role="button"]');
      button?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
      button?.click();
    }
    return true;
  }
  const uploadState = () => {
    const root = composer();
    if (!root) return { count: 0, busy: true, failed: false };
    const excluded = '[contenteditable], textarea, input, button, [role="menu"], [aria-hidden="true"], [data-testid="chat_input_action_mode"], [data-testid="chat_input_action_model"], [data-testid^="skill_bar_button"], [data-testid="guidance-skill-bar"], [data-input-engine-action-source="actionbar"]';
    const eligible = el => visible(el) && !el.closest(excluded);
    // Count actual image previews, not selected file input values or upload icons.
    const images = [...root.querySelectorAll('img')].filter((img) =>
      visible(img) && !img.closest('[contenteditable], textarea') && img.complete && img.naturalWidth > 0
      && img.getAttribute("aria-hidden") !== "true"
      && !img.hasAttribute("data-remote-icon")
      && !img.closest('[data-testid="chat_input_action_mode"], [data-testid="chat_input_action_model"], [data-testid^="skill_bar_button"], [data-testid="guidance-skill-bar"], [data-input-engine-action-source="actionbar"]')
      && !/avatar|icon|logo/i.test(img.className + " " + img.alt));
    const documentNames = payload.documentNames ?? [];
    // Match visible file cards by their exact filename, never by file-input values.
    // Keep the smallest matching element to avoid counting nested labels twice.
    const filename = el => (el.getAttribute('title') || text(el)).trim();
    const isDocumentName = value => documentNames.length ? documentNames.includes(value) : /^[^\n]+\.(?:pdf|docx?|pptx?|xlsx?|txt|md|markdown|csv|tsv|json|log|xml|html?)$/i.test(value);
    const labels = [...root.querySelectorAll('span,div,p,a,strong,[title]')].filter(el => eligible(el)
      && !el.closest('[contenteditable="true"],[role="menu"],button') && !el.querySelector('[contenteditable="true"]')
      && isDocumentName(filename(el)));
    const cards = labels.filter(el => !labels.some(other => other !== el && el.contains(other)));
    const documentCount = documentNames.length ? [...new Set(documentNames)].reduce((count, name) => count + Math.min(
      documentNames.filter(value => value === name).length, cards.filter(el => filename(el) === name).length
    ), 0) : cards.length;
    const count = images.filter(img => !cards.some(card => card.contains(img)
      || card.parentElement !== root && !card.parentElement?.querySelector('[contenteditable="true"]') && card.parentElement?.contains(img))).length + documentCount;
    const expected = payload.referenceCount ?? (payload.imageCount == null ? null : payload.imageCount + documentNames.length);
    // A text-only task still checks for unexpected attachments through count,
    // but stale upload notices must not be treated as this task's failures.
    if (expected === 0) return { count, busy: false, failed: false };
    const regions = [...root.querySelectorAll('[data-testid*="file-card"], [data-testid*="file_card"], [data-testid*="attachment"], [data-testid*="upload-item"], [data-testid*="upload_item"], [data-testid*="upload-list"], [data-testid*="upload_list"]'),
      ...cards.map(card => card.parentElement), ...images.map(img => img.parentElement)]
      .filter(el => el && el !== root && eligible(el) && !el.querySelector('[contenteditable], textarea'));
    const notices = [...root.querySelectorAll('[role="alert"], [role="status"], [role="progressbar"], [data-testid*="upload_status"], [data-testid*="upload_error"], [data-testid*="upload-status"], [data-testid*="upload-error"]')].filter(eligible);
    const scopes = [...new Set([...regions, ...notices])];
    // Read visible status text only. Filenames (including "上传失败.docx"),
    // prompts, controls and hidden historical errors are never status evidence.
    const statusText = node => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent;
      if (node.nodeType !== Node.ELEMENT_NODE || !eligible(node) || cards.includes(node)) return '';
      if (!node.children.length && /^[^\r\n]+\.(?:png|jpe?g|webp|gif|bmp|avif|svg|heic)$/i.test(text(node))) return '';
      return [...node.childNodes].map(statusText).join(' ').replace(/\s+/g, ' ').trim();
    };
    const failure = /^(?:(?:上传|解析)(?:失败|出错)|文件过大|(?:文件|附件|图片)(?:大小|数量|个数|尺寸)?(?:超过|超出)(?:上传)?(?:\d+(?:\.\d+)?\s*(?:[KMGT]?B|张|个))?(?:限制|上限)|(?:暂不支持|不支持)(?:该|此|当前)?(?:文件|附件|图片)(?:的)?格式|(?:文件|附件|图片)格式(?:不支持|不受支持))(?:$|[\s，。！!：:；;])/i;
    const processing = /^(?:上传中|正在上传|处理中|解析中|正在解析)(?:$|[\s…。，,：:.])/;
    const statuses = [...new Set(scopes.flatMap(scope => [scope, ...scope.querySelectorAll('*')]))].filter(el => eligible(el) && !cards.some(card => card === el || card.contains(el)));
    const failed = statuses.some(el => /^(?:failed|error|upload-failed|parse-failed)$/.test(el.getAttribute('data-status') ?? '') || failure.test(statusText(el)));
    const busy = statuses.some(el => el.matches('[role="progressbar"], [aria-busy="true"], [data-status="uploading"], [data-status="parsing"], [class*="loading"], [class*="spinner"]') || processing.test(statusText(el)));
    return { count, busy, failed };
  };
  if (action === "quota") return { ...quota(), identity: accountIdentity(), login: login(), editor: Boolean(editor()) };
  if (action === "inspect") return { login: login(), editor: Boolean(editor()), accountIdentity: accountIdentity(), quota: quota(), text: text(editor()), userMessageCount: userMessages().length, ...uploadState(), sendReady: !disabled(send()), videoModel: videoModel(), videoDuration: videoDuration(), url: location.href };
  if (action === "openDuration") {
    const trigger = durationTrigger();
    if (!trigger) throw new Error('未找到网页视频时长控件，未发送。');
    if (trigger.getAttribute('aria-expanded') !== 'true') trigger.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'}));
    return true;
  }
  if (action === "durationControls") return durationControls();
  if (action === "promptDuration") {
    const lines = (payload.prompt ?? '').normalize('NFKC').split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
    const heading = lines.find(line=>/^#{0,6}\s*[【\[]?(?:段落|镜号|分镜)\s*\d/.test(line)) ?? lines[0] ?? '';
    const totalPattern = /总时长\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:s|秒)/i;
    const headingTotal = heading.match(totalPattern);
    if (/总时长/.test(heading) && !headingTotal) throw new Error('无法识别本镜总时长，请填写“总时长13s”或“总时长13秒”。');
    if (!headingTotal && lines.some(line => /总时长\s*[:：]?\s*(?:几|多少|未知)/.test(line))) throw new Error('无法识别本镜总时长，请填写“总时长13s”或“总时长13秒”。');
    const total = headingTotal ?? lines.join('\n').match(totalPattern);
    const range = heading.match(/(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*[-–—~～至]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)/i);
    const expected = lines.join(' ').match(/期望时长\s*[:：]\s*(\d+(?:\.\d+)?)\s*秒/i);
    const seconds = total ? Number(total[1]) : range ? Number(range[2])-Number(range[1]) : expected ? Number(expected[1]) : payload.fallback ?? null;
    if (seconds != null && (!Number.isFinite(seconds) || seconds <= 0)) throw new Error('本镜时长无效，请检查总时长和首尾时间。');
    return seconds;
  }
  if (action === "focusDuration") {
    const slider = [...(durationSection()?.querySelectorAll('[role="slider"]') ?? [])].find(visible);
    if (!slider || disabled(slider)) throw new Error('未找到可用的网页时长滑块，未发送。');
    slider.focus(); return true;
  }
  if (action === "chooseDuration") {
    const option = [...(durationSection()?.querySelectorAll('button, [role="option"], [role="menuitemradio"]') ?? [])].find(element => visible(element) && !disabled(element) && !element.hasAttribute('data-disabled') && text(element).match(/^\d+(?:\.\d+)?\s*(s|秒)$/i) && Number(text(element).match(/[\d.]+/)[0]) === payload.seconds);
    if (!option) throw new Error('未找到目标视频时长档位，未发送。');
    option.click(); return true;
  }
  if (action === "closeDuration") {
    const trigger = durationTrigger();
    if (trigger?.getAttribute('aria-expanded') === 'true') trigger.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'}));
    return true;
  }
  if (action === "selectVideoMode") {
    const existing = one('[data-input-engine-actionbar-control-key="video-model"]');
    if (existing) return { selected: true };
    const button = [...document.querySelectorAll('[data-skill-panel-action="item"], [data-testid^="skill_bar_button"], button')].find((element) => visible(element) && /^视频生成$/.test(messageText(element)));
    if (!button) {
      // Some logged-in accounts move creation modes into the Skills panel.
      const more = one('[data-testid="skill_bar_button_more"]');
      if (more && !one('[data-skill-panel-action="item"]') && Date.now() - Number(more.getAttribute('data-aidy-skills-opened') || 0) > 2000) {
        more.setAttribute('data-aidy-skills-opened', String(Date.now()));
        more.click();
      }
      return { selected: false };
    }
    button.click(); return { selected: true };
  }
  if (action === "openModel") {
    const target = "Seedance 2.0 Fast";
    const trigger = one('[data-input-engine-actionbar-control-key="video-model"]');
    if (!trigger) throw new Error("未找到豆包视频模型选项，未发送。请检查网页是否仍支持 Seedance 2.0 Fast。");
    if (videoModel().includes(target)) return { selected: true, model: videoModel() };
    if (trigger.getAttribute('aria-expanded') !== 'true') {
      if (trigger.getAttribute('aria-haspopup') === 'menu') trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse', ctrlKey: false }));
      else trigger.click();
    }
    return { selected: false };
  }
  if (action === "chooseModel") {
    const target = "Seedance 2.0 Fast";
    if (videoModel().includes(target)) return { selected: true, model: videoModel() };
    const option = [...document.querySelectorAll('[role="menuitem"], [role="option"], [role="menuitemradio"], button, [data-value]')].find((element) => visible(element) && /^Seedance 2\.0 Fast(?:\s|$)/.test(messageText(element)));
    if (!option) return { selected: false };
    if (disabled(option) || option.hasAttribute('data-disabled')) throw new Error("Seedance 2.0 Fast 当前不可用，未发送。");
    option.click();
    return { selected: videoModel().includes(target), model: videoModel() };
  }
  if (action === "newConversation") {
    const button = one('[data-testid="create_conversation_button"]');
    if (!button) throw new Error("未找到新对话入口，未发送。请在浏览器检查页面。");
    button.click(); return true;
  }
  if (action === "refocus") { editor()?.focus(); return true; }
  if (action === "focus" || action === "focusWhenReady") {
    if (login()) throw new Error("请先在专用浏览器窗口登录豆包，再点击发送。");
    const element = editor();
    // Image mode/model/ratio controls can mount before the editor finishes
    // being replaced. Let the caller poll without weakening draft checks.
    if (action === "focusWhenReady" && (!element || disabled(element) || element.readOnly || element.getAttribute('aria-readonly') === 'true')) return false;
    if (!element) throw new Error("未找到豆包输入框，页面可能已更新。");
    if (text(element) || uploadState().count) throw new Error("当前网页有未发送的内容，请先处理该草稿。");
    element.focus();
    if (action === "focusWhenReady") return element.isConnected && visible(element) && document.activeElement === element;
    return true;
  }
  if (action === "uploadMenus") return { open: [...document.querySelectorAll('[role="menu"]')].some(visible) };
  const uploadInput = () => [...(composer()?.querySelectorAll('input[type="file"]') ?? []), ...document.querySelectorAll('input[type="file"]')].find(element => {
    if (!payload.documentNames?.length) return /image|png|jpg|jpeg|webp|\*/i.test(element.accept || '*');
    const accept = element.accept.toLowerCase().split(',').map(value => value.trim());
    if (!element.accept || accept.some(value => ['*', '*/*'].includes(value))) return true;
    const mime = { mp4: 'video/mp4', pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', txt: 'text/plain', md: 'text/markdown', markdown: 'text/markdown', csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json', log: 'text/plain', xml: 'application/xml', html: 'text/html', htm: 'text/html' };
    return payload.documentNames.every(name => { const ext = name.split('.').pop().toLowerCase(); const type = mime[ext]; return accept.includes('.' + ext) || type && (accept.includes(type) || accept.includes(type.split('/')[0] + '/*')); })
      && (!payload.imageCount || accept.some(type => /image\/|\.(?:png|jpe?g|webp)$/.test(type)));
  });
  if (action === "upload") {
    document.querySelectorAll('[data-aidy-file-input]').forEach((element) => element.removeAttribute('data-aidy-file-input'));
    const input = uploadInput();
    if (input) { input.value = ''; input.setAttribute("data-aidy-file-input", "true"); return { input: true }; }
    const button = one('[data-testid="upload_file_button"], button[aria-label*="上传"], button[aria-label*="附件"]');
    if (!button) throw new Error("未找到豆包参考图上传入口，页面可能已更新。");
    if (disabled(button)) throw new Error("豆包参考图上传入口当前不可用，未发送。");
    const existing = [...document.querySelectorAll('[role="menuitem"], [role="option"]')].find((element) => visible(element) && /^(上传素材|上传图片|上传文件(?:或图片)?|本地上传|从本地上传|从电脑上传|图片|本地文件)$/.test(text(element)));
    if (existing) return { input: false, menu: true };
    // Return a hit-tested viewport position for trusted CDP mouse input.
    // Synthetic pointer events can be ignored by the real upload control.
    button.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const rect = button.getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (!rect.width || !rect.height || !hit || !button.contains(hit)) throw new Error("豆包上传入口被遮挡或不在可点击区域，未发送。请关闭遮挡页面的弹窗后重试。");
    return { input: false, click: { x, y } };
  }
  if (action === "uploadMenu") {
    const input = uploadInput();
    if (input) { input.setAttribute("data-aidy-file-input", "true"); return { input: true }; }
    const option = [...document.querySelectorAll('[role="menuitem"], [role="option"], button')].find((element) => visible(element) && !disabled(element) && (payload.documentNames?.length ? /^(上传文件(?:或图片)?|上传素材|本地上传|从本地上传|从电脑上传|本地文件)$/ : /^(上传素材|上传图片|上传文件(?:或图片)?|本地上传|从本地上传|从电脑上传|图片|本地文件)$/).test(text(element)));
    if (option && !option.hasAttribute('data-aidy-upload-clicked')) {
      option.setAttribute('data-aidy-upload-clicked', 'true');
      option.click();
    }
    return { input: false, menu: Boolean(option), selected: Boolean(option?.hasAttribute('data-aidy-upload-clicked')) };
  }
  if (action === "beforeSend") {
    assertFreeQuota();
    if (login()) throw new Error("豆包登录已失效，请在浏览器重新登录。");
    if (!matchesPrompt()) throw new Error("网页提示词与任务不一致，未发送。");
    if (payload.requireFastModel && !videoModel().includes("Seedance 2.0 Fast")) throw new Error("网页模型不是 Seedance 2.0 Fast，未发送。");
    if (payload.selectedDuration != null && videoDuration() !== payload.selectedDuration) throw new Error('网页视频时长与任务不一致，未发送。');
    const state = uploadState();
    if (state.failed || state.busy || state.count !== payload.referenceCount || disabled(send())) throw new Error("参考图尚未全部上传完成或发送按钮不可用，未发送。");
    return { posted: posted() };
  }
  if (action === "send") {
    assertFreeQuota();
    if (login()) throw new Error("请先登录豆包。");
    if (payload.requireFastModel && !videoModel().includes("Seedance 2.0 Fast")) throw new Error("网页模型不是 Seedance 2.0 Fast，未发送。");
    if (payload.selectedDuration != null && videoDuration() !== payload.selectedDuration) throw new Error('网页视频时长与任务不一致，未发送。');
    const state = uploadState();
    if (!matchesPrompt() || state.failed || state.busy || state.count !== payload.referenceCount || disabled(send())) throw new Error("网页内容或上传状态已变化，停止发送。");
    send().click(); return true;
  }
  if (action === "beforeResend" || action === "sendResend") {
    assertFreeQuota();
    if (login()) throw new Error("豆包登录已失效，未补发素材。");
    if (payload.expectedUrl !== location.href) throw new Error("豆包对话地址已变化，未补发素材。");
    if (payload.selectedDuration != null && videoDuration() !== payload.selectedDuration) throw new Error('网页视频时长与任务不一致，未补发素材。');
    if (!conversationState().resendRequested) throw new Error("豆包已开始生成或未明确要求确认或重试，未补发素材。");
    // Confirmation is internal state, never extra text sent to the provider.
    if (!payload.prompt || payload.resendPrompt !== payload.prompt) throw new Error('补发内容必须为原提示词，不能附加确认说明。');
    const state = uploadState();
    if (!payload.resendPrompt || text(editor()).replace(/\s+/g, ' ') !== payload.resendPrompt.trim().replace(/\s+/g, ' ')
      || state.failed || state.busy || state.count !== payload.referenceCount || disabled(send())
      || !videoModel().includes("Seedance 2.0 Fast")) throw new Error("补发提示词、参考图或 Fast 模型尚未就绪，未补发素材。");
    if (action === "sendResend") send().click();
    return { resendPosted: userMessages().filter(element => matchesMessage(element, payload.resendPrompt)).length };
  }
  if (['manualResendState', 'beforeManualResend', 'sendManualResend'].includes(action)) {
    assertFreeQuota();
    if (login()) throw new Error('豆包登录已失效，请在原账号登录后重发。');
    if (payload.expectedUrl !== location.href) throw new Error('原任务页面已切换，未重新发送。');
    const state = conversationState();
    if (state.generationStarted || state.generationComplete || state.assistantBusy) throw new Error('原对话仍在生成或已生成视频，未重复发送。');
    if (state.hasNext || !state.taskMatched && userMessages().length) throw new Error('原页面包含其他任务，无法核验本任务，未重新发送。');
    if (action === 'manualResendState') {
      const upload = uploadState();
      if (text(editor()) || upload.count || upload.busy) throw new Error('原对话有未发送的文字或附件，请先处理草稿后重发。');
    } else {
      if (payload.resendPrompt !== payload.prompt) throw new Error('重发内容必须与原提示词一致。');
      if (!videoModel().includes('Seedance 2.0 Fast')) throw new Error('网页模型不是 Seedance 2.0 Fast，未重新发送。');
      if (payload.selectedDuration != null && videoDuration() !== payload.selectedDuration) throw new Error('网页视频时长与任务不一致，未重新发送。');
      const upload = uploadState();
      if (!matchesPrompt() || upload.failed || upload.busy || upload.count !== payload.referenceCount || disabled(send())) throw new Error('提示词或参考图尚未就绪，未重新发送。');
      if (action === 'sendManualResend') send().click();
    }
    return { resendPosted: userMessages().filter(element => matchesMessage(element, payload.prompt)).length };
  }
  if (action === "stop") return conversationState();
  if (action === "verify" || action === "prepareVideoDownload") return conversationState();
  if (action === "confirmGeneration") {
    if (login()) throw new Error("豆包登录已失效，未发送确认。");
    if (text(editor())) throw new Error("豆包输入框中已有内容，未发送确认以避免覆盖。");
    if (!conversationState().canResend || !videoModel().includes("Seedance 2.0 Fast")) throw new Error("豆包尚未明确要求确认或重试，或模型不符，未补发素材。");
    const element = editor();
    if (!element) throw new Error("未找到豆包输入框，未发送确认。");
    element.focus();
    return { ready: true };
  }
  throw new Error("未知的豆包网页操作。");
})
