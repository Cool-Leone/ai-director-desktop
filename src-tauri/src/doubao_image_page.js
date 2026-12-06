// Page controls for the image workflow; common handles login and upload checks.
(function (action, payload, common) {
  const base = common('inspect', payload);
  const visible = el => Boolean(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  const all = selector => [...document.querySelectorAll(selector)].filter(visible);
  const one = selector => all(selector)[0];
  const text = el => (el?.innerText ?? '').replace(/\s+/g, ' ').trim();
  const disabled = el => !el || el.disabled || el.getAttribute('aria-disabled') === 'true' || el.getAttribute('data-disabled') === 'true' || el.hasAttribute('disabled');
  const modelTrigger = () => one('[data-input-engine-actionbar-control-key="model"], [data-input-engine-actionbar-control-key="image-model"]');
  const model = () => text(modelTrigger());
  const selectedModel = () => /Seedream\s*5\.5(?:\s|$)/i.test(model());
  const ratioTrigger = () => one('[data-input-engine-actionbar-render-entry-key="image-generation-params-panel"]');
  const ratio = () => text(ratioTrigger()).match(/自动|\d+:\d+/)?.[0] ?? '';
  const toggle = el => { if (el?.getAttribute('aria-haspopup') === 'menu') el.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true,button:0,pointerType:'mouse'})); else el?.click(); };
  const quotaFrom = value => {
    const paid = /(?:本次|继续生成|生成图片|图像生成).{0,15}(?:将消耗|将使用|需消耗|需要支付|将扣除).{0,8}(?:付费额度|积分|金币|费用)/.test(value);
    const exhausted = /(?:免费(?:额度|次数)|图片(?:生成)?额度|图像(?:生成)?额度).{0,12}(?:用完|用尽|耗尽|不足|剩余\s*0)|(?:额度不足|次数不足|积分不足)/.test(value);
    const count = value.match(/(?:剩余|还剩|可用)\s*[：:]?\s*(\d+)\s*次/);
    return {status:paid||exhausted||count?.[1]==='0'?'exhausted':count?'available':'unknown',remaining:count?Number(count[1]):null,paid};
  };
  const quota = () => quotaFrom(all('[data-testid*="quota"], [role="dialog"], [role="menu"], [data-input-engine-actionbar-control-key]')
    .map(text).filter(value=>/图像|图片|生图/.test(value)&&!/视频/.test(value)&&/免费|额度|次数/.test(value)).join('\n'));
  // Doubao's rendered message replaces the Chinese name separator U+00B7
  // with U+30FB. Normalize that presentation change, retaining all words,
  // numbers and other punctuation for the full prompt/ratio comparison.
  const canonical = value => String(value??'').normalize('NFKC').replace(/・/g,'·').replace(/\r\n/g,'\n').replace(/[\s#*`~]/g,'');
  const matches = el => {
    const clone=(el.querySelector('[data-testid="message_text_content"]')??el).cloneNode(true);
    clone.querySelectorAll('button,[role="button"]').forEach(control=>{if(/^(展开全部|展开|收起|复制)$/.test(control.textContent.trim()))control.remove();});
    const actual=canonical(clone.textContent),expected=canonical(payload.prompt);
    // Doubao reuses the prompt's trailing comma when appending the selected ratio.
    // Keep the full prompt and exact ratio checks; never match a partial prompt.
    return actual===expected || ['生成图片:','图像生成:'].some(prefix=>actual===prefix+expected || (payload.ratio && payload.ratio!=='自动' && (actual===prefix+expected+','+payload.ratio || (expected.endsWith(',') && actual===prefix+expected+payload.ratio))));
  };
  const state = () => {
    const users=all('[data-testid="send_message"]'),anchor=users.filter(matches).at(-1);
    const next=users.find(el=>anchor&&Boolean(anchor.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING));
    const replies=all('[data-testid="receive_message"]').filter(el=>anchor&&Boolean(anchor.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING)&&(!next||Boolean(el.compareDocumentPosition(next)&Node.DOCUMENT_POSITION_FOLLOWING)));
    const latest=replies.at(-1),reply=text(latest),q=quotaFrom(reply);
    const busy=Boolean(one('[data-testid="stop_generate_button"], [data-testid="message_stop_button"], [data-testid="chat_input_stop_button"],button[aria-label*="停止生成"]'))||replies.some(el=>el.querySelector('[data-show-indicator="true"],[data-status="generating"],[data-status="pending"]'));
    const wrappers=replies.flatMap(el=>[...el.querySelectorAll('[data-testid="mdbox_image"], [data-testid="generated_image"]')]);
    const results=wrappers.map(wrapper=>{
      const img=[...wrapper.querySelectorAll('img')].find(img=>img.getAttribute('aria-hidden')!=='true'&&img.complete&&img.naturalWidth>100&&/^https:\/\//.test(img.currentSrc||img.src));
      if(!img)return null;
      let container=wrapper,download,more;
      for(let i=0;i<8&&container&&container!==wrapper.closest('[data-testid="receive_message"]');i++,container=container.parentElement){
        const items=container.querySelectorAll('[data-testid="mdbox_image"], [data-testid="generated_image"]');
        if(items.length>1)break;
        download=container.querySelector('[data-testid="edit_image_hover_tag_download_btn"], [data-testid="image_download_button"]');
        more=container.querySelector('[data-testid="edit_image_hover_tag_more_btn"]');
        if(download||more)break;
      }
      const address=new URL(img.currentSrc||img.src);
      const rawKey=img.getAttribute('data-track-key')||address.origin+address.pathname;
      // A reopened conversation may omit data-track-key and change CDN hosts
      // or thumbnail transforms. The immutable generated object ID stays equal.
      const key=rawKey.match(/tos-[a-z0-9-]+\/rc_gen_image\/[a-f0-9]{32}\.(?:jpeg|jpg|png|webp)(?=$|[~?#])/i)?.[0]??rawKey;
      return {wrapper,img,download,more,key};
    }).filter(Boolean);
    const complete=Boolean(anchor&&!next&&results.length&&results.length===wrappers.length&&!busy&&latest?.querySelector('[data-testid="message_action_copy"], [data-testid="message_action_regenerate"]'));
    return {anchor,next,replies,wrappers,results,complete,busy,reply,quota:q,received:Boolean(anchor),url:location.href};
  };
  if(action==='inspect')return {...base,imageModel:model(),imageRatio:ratio(),imageQuota:quota()};
  if(action==='mode'){
    const attempt=String(payload.modeAttempt??'default');
    let state=globalThis.__aidyImageMode;
    if(!state||state.attempt!==attempt)state=globalThis.__aidyImageMode={attempt,clicked:false,moreOpened:false,readySince:null};
    const modelControl=modelTrigger(),ratioControl=ratioTrigger();
    const ready=base.editor&&modelControl&&ratioControl&&!disabled(modelControl)&&!disabled(ratioControl)
      && modelControl.getAttribute('data-loading')!=='true'&&ratioControl.getAttribute('data-loading')!=='true'
      && model()&&ratio();
    if(ready){
      const signature=model()+'|'+ratio();
      if(state.modelControl!==modelControl||state.ratioControl!==ratioControl||state.signature!==signature){
        state.modelControl=modelControl;state.ratioControl=ratioControl;state.signature=signature;state.readySince=Date.now();
      }
      return Date.now()-state.readySince>=600;
    }
    state.readySince=null;state.modelControl=null;state.ratioControl=null;
    // Once selected, wait for the asynchronous transition. Repeated clicks can
    // toggle the skill off again before its controls have mounted.
    if(state.clicked||ratioControl)return false;
    const target=all('[data-skill-panel-action="item"],[data-testid^="skill_bar_button"],button,[role="button"]')
      .find(el=>/^图像生成$/.test(text(el))&&!disabled(el));
    if(target){state.clicked=true;target.click();return false;}
    const more=one('[data-testid="skill_bar_button_more"]');
    if(more&&!disabled(more)&&!state.moreOpened&&!one('[data-skill-panel-action="item"]')){state.moreOpened=true;more.click();}
    return false;
  }
  if(action==='modeDiagnostics'){
    const state=globalThis.__aidyImageMode;
    const control=el=>el?{tag:el.tagName,label:text(el).slice(0,160),disabled:disabled(el),loading:el.getAttribute('data-loading')==='true'}:null;
    // Record only readiness and controls, never drafts, prompts or page HTML.
    return {url:location.href,documentReadyState:document.readyState,visibility:document.visibilityState,
      editor:base.editor,login:base.login,userMessageCount:base.userMessageCount,
      model:control(modelTrigger()),ratio:control(ratioTrigger()),
      imageEntrypoints:all('[data-skill-panel-action="item"],[data-testid^="skill_bar_button"],button,[role="button"]')
        .filter(el=>/^(图像生成|更多)$/.test(text(el))).slice(0,12).map(control),
      modeAttempt:state?.attempt,modeClicked:state?.clicked??false,menuOpened:state?.moreOpened??false,
      stableForMs:state?.readySince==null?0:Math.max(0,Date.now()-state.readySince)};
  }
  if(action==='openModel'){if(!modelTrigger())throw Error('未找到豆包图片模型选项，未发送。');if(!selectedModel()&&modelTrigger().getAttribute('aria-expanded')!=='true')toggle(modelTrigger());return selectedModel();}
  if(action==='chooseModel'){
    if(selectedModel())return true;
    const option=all('[role="menuitem"],[role="menuitemradio"],[role="option"]').find(el=>/^Seedream\s*5\.5(?:\s|$)/i.test(text(el)));
    if(option){if(disabled(option)||option.hasAttribute('data-disabled'))throw Error('Seedream 5.5 当前不可用，未发送。');option.click();}return selectedModel();
  }
  if(action==='openRatio'){if(!ratioTrigger())throw Error('未找到图片比例控件，未发送。');if(ratio()!==payload.ratio&&ratioTrigger().getAttribute('aria-expanded')!=='true')toggle(ratioTrigger());return ratio()===payload.ratio;}
  if(action==='chooseRatio'){
    if(ratio()===payload.ratio)return true;
    const option=all('[role="menu"] button,[role="menuitemradio"],[role="menuitem"],[role="option"]').find(el=>text(el)===payload.ratio&&!disabled(el));
    if(option)option.click();return ratio()===payload.ratio;
  }
  if(action==='beforeSend'||action==='send'){
    if(base.login||!selectedModel())throw Error('登录状态或 Seedream 5.5 模型不符，未发送。');
    if(ratio()!==payload.ratio)throw Error('豆包图片比例与任务不一致，未发送。');
    if(quota().status==='exhausted')return {quotaExhausted:true};
    if(canonical(base.text)!==canonical(payload.prompt)||base.count!==payload.referenceCount||base.busy||base.failed||!base.sendReady)throw Error('提示词、参考图或上传状态不符，未发送。');
    if(action==='send')one('[data-testid="chat_input_send_button"],button[aria-label="发送"],button[aria-label="发送消息"]').click();
    return {ready:true};
  }
  if(action==='verify'||action==='stop'||action==='download'||action==='downloadReady'||action==='openDownloadMenu'||action==='prepareDownload'||action==='loadResults'){
    const s=state();
    if(action==='stop'){
      if(!s.received)throw Error('未在原对话找到与提示词匹配的图片任务，未停止其他消息；可在本地执行停止后删除记录。');
      if(s.next)throw Error('原图片任务之后已有新消息，未停止其他消息；可在本地执行停止后删除记录。');
      const scoped=s.replies.flatMap(el=>[...el.querySelectorAll('[data-testid="generation_cancel_button"],button,[role="button"]')]).find(el=>visible(el)&&!disabled(el)&&(/^(取消生成|停止生成|取消任务|停止任务)$/.test(text(el))||el.matches('[data-testid="generation_cancel_button"]')));
      const button=scoped??one('[data-testid="stop_generate_button"], [data-testid="message_stop_button"], [data-testid="chat_input_stop_button"],button[aria-label*="停止生成"]');
      if(button&&!disabled(button)){button.click();return {stopClicked:true};}
      return {stopClicked:false};
    }
    if(action==='loadResults'){
      const pending=s.wrappers.find(wrapper=>!s.results.some(result=>result.wrapper===wrapper));
      if(pending)pending.scrollIntoView({block:'center'});
      return Boolean(pending);
    }
    if(action==='prepareDownload'||action==='downloadReady'||action==='openDownloadMenu'||action==='download'){
      if(!s.complete)throw Error('本任务图片尚未全部生成，未下载。');
      const result=s.results[payload.index];
      if(!result)throw Error('未找到本任务对应的原图。');
      if(payload.expectedKey&&payload.expectedKey!==result.key)throw Error('原图列表发生变化，已停止下载。');
      // Doubao mounts this toolbar only after the exact image is hovered. Keep
      // the lookup scoped to the single-image ancestor so a neighboring image
      // can never satisfy this task's download request.
      if(action==='prepareDownload'){
        result.wrapper.scrollIntoView({block:'center',behavior:'instant'});
        const rect=result.img.getBoundingClientRect();
        return {key:result.key,x:rect.left+rect.width/2,y:rect.top+rect.height/2};
      }
      const trigger=result.more?.closest('[aria-haspopup="menu"]')??result.more;
      const linkedMenus=()=>all('[role="menu"]').filter(menu=>
        trigger&&(trigger.id&&(menu.getAttribute('aria-labelledby')??'').split(/\s+/).includes(trigger.id)
          ||menu.id&&(trigger.getAttribute('aria-controls')??'').split(/\s+/).includes(menu.id)));
      if(action==='openDownloadMenu'){
        if(!trigger||!visible(trigger)||disabled(trigger))return {opened:false,key:result.key};
        if(all('[role="menu"]').some(menu=>!linkedMenus().includes(menu)))throw Error('存在其他打开的菜单，未操作本任务下载入口。');
        const saved=globalThis.__aidyImageDownloadMenu;
        if(!saved||saved.key!==result.key||saved.trigger!==trigger){
          globalThis.__aidyImageDownloadMenu={key:result.key,trigger};
          if(trigger.getAttribute('aria-expanded')!=='true')toggle(trigger);
        }
        return {opened:true,key:result.key};
      }
      const saved=globalThis.__aidyImageDownloadMenu;
      const ownMenu=saved?.key===result.key&&saved.trigger===trigger&&trigger?.getAttribute('aria-expanded')==='true';
      const menus=ownMenu?linkedMenus():[];
      const items=menus.flatMap(menu=>[...menu.querySelectorAll('[role="menuitem"],button,[data-testid="edit_image_hover_tag_download_btn"]')])
        .filter(el=>visible(el)&&!disabled(el)&&text(el)==='下载原图');
      if(items.length>1)throw Error('本图片下载菜单不唯一，已停止下载。');
      const button=result.download&&visible(result.download)&&!disabled(result.download)?result.download:items[0];
      if(!button){
        if(action==='downloadReady')return {ready:false,key:result.key,hasMore:Boolean(trigger&&visible(trigger)&&!disabled(trigger)),menuOpen:Boolean(ownMenu)};
        throw Error('原图下载按钮尚未出现，请继续悬停后重试。');
      }
      if(action==='downloadReady')return {ready:true,key:result.key};
      button.click();globalThis.__aidyImageDownloadMenu=null;return {key:result.key};
    }
    return {received:s.received,hasNext:Boolean(s.next),cancelled:s.received&&!s.next&&s.replies.some(el=>el.querySelector('[data-status="cancelled"],[data-status="canceled"]'))&&!s.busy,complete:s.complete,busy:s.busy,hasResults:s.replies.some(el=>el.querySelector('[data-testid="mdbox_image"], [data-testid="generated_image"]')),quota:s.quota,reply:s.reply,url:s.url,count:s.results.length,keys:s.results.map(x=>x.key),generationFailed:!s.busy&&!s.results.length&&/生成失败|无法生成|不支持.{0,10}(图片|比例)|违反|内容不符合/.test(s.reply)};
  }
  throw Error('未知图片网页操作。');
})
