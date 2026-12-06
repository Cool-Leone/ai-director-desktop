import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('custom library manages cards and categories, persists and fills only the chosen project prefix field', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(async page => page.evaluate(() => {
    fixtureContent.mediaLibrary = { assetImagePrefixPrompt: '原有共用词', assetImageCategoryPrefixPrompts: { scene: '原有场景词' } };
  }));
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/customPromptLibrary.css', 'utf8') });
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const nav = page.getByRole('navigation', { name: '设置分类' });
    const labels = await nav.locator('button').allTextContents();
    assert.equal(labels.indexOf('自定义提示词'), labels.indexOf('工作流提示词') + 1);
    assert.equal(labels.indexOf('AI 服务'), labels.indexOf('自定义提示词') + 1);
    await nav.getByRole('button', { name: '自定义提示词', exact: true }).click();
    await page.getByRole('button', { name: /新建分类/ }).click();
    const newCategory = page.getByRole('dialog', { name: '管理提示词分类', exact: true });
    await newCategory.getByLabel('分类名称').fill('我的画风');
    await newCategory.getByRole('button', { name: '保存分类', exact: true }).click();
    await page.locator('.custom-prompt-toolbar').getByRole('button', { name: '新建提示词' }).click();
    const editor = page.getByRole('dialog', { name: '编辑自定义提示词', exact: true });
    await editor.getByLabel('名称', { exact: true }).fill('国创3D');
    await editor.getByLabel('分类', { exact: true }).selectOption('我的画风');
    await editor.getByLabel('提示词正文').fill('国漫电影3DCG风格。\n正交投影，无人物。');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6Lr0AAAAASUVORK5CYII=', 'base64');
    await editor.locator('input[accept="image/jpeg,image/png,image/webp"]').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: png });
    await editor.getByAltText('封面预览').waitFor();
    await editor.getByRole('button', { name: '保存提示词', exact: true }).click();
    assert.equal(await page.locator('.custom-prompt-card').count(), 1);
    await page.getByRole('button', { name: '查看国创3D', exact: true }).click();
    const preview = page.getByRole('dialog', { name: '国创3D', exact: true });
    assert.match(await preview.locator('pre').textContent(), /正交投影/);
    await page.keyboard.press('Escape');
    await page.getByRole('searchbox', { name: '搜索自定义提示词' }).fill('正交');
    assert.equal(await page.locator('.custom-prompt-card').count(), 1);
    await page.getByRole('searchbox', { name: '搜索自定义提示词' }).fill('不存在');
    assert.equal(await page.locator('.custom-prompt-card').count(), 0);
    await page.getByRole('searchbox', { name: '搜索自定义提示词' }).fill('');
    await page.getByRole('button', { name: '管理分类', exact: true }).click();
    const category = page.getByRole('dialog', { name: '管理提示词分类', exact: true });
    await category.getByLabel('选择分类').selectOption('我的画风');
    await category.getByLabel('分类名称').fill('画风收藏');
    await category.getByRole('button', { name: '保存分类' }).click();
    assert.equal(await page.locator('.custom-prompt-card-caption small').textContent(), '画风收藏');
    await page.getByRole('button', { name: '管理分类', exact: true }).click();
    await category.getByLabel('选择分类').selectOption('画风收藏');
    await category.getByRole('button', { name: '删除分类', exact: true }).click();
    assert.equal(await page.locator('.custom-prompt-card-caption small').textContent(), '未分类');
    await page.getByRole('button', { name: '删除国创3D', exact: true }).click();
    await page.getByRole('dialog', { name: '删除自定义提示词' }).getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.locator('.settings-footer').count(), 0);
    await page.getByRole('button', { name: '关闭设置', exact: true }).click();
    await page.locator('.settings-overlay').waitFor({ state: 'detached' });
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('ai-director-settings')).customPromptLibrary);
    assert.equal(stored.prompts.length, 1);
    assert.match(stored.prompts[0].cover, /^data:image\/jpeg;base64,/);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await nav.getByRole('button', { name: '自定义提示词', exact: true }).click();
    assert.equal(await page.locator('.custom-prompt-card').count(), 1);
    await page.getByRole('button', { name: '关闭设置', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    await page.getByRole('button', { name: '前置词', exact: true }).first().click();
    const prefix = page.getByRole('dialog', { name: '前置提示词', exact: true });
    await prefix.getByRole('tab', { name: '场景', exact: true }).click();
    await prefix.getByRole('button', { name: '场景提示词选择预设', exact: true }).click();
    await page.getByRole('dialog', { name: '选择场景提示词预设', exact: true }).waitFor();
    assert.equal(await page.getByLabel('填入位置', { exact: true }).count(), 0);
    await page.getByRole('button', { name: '查看国创3D', exact: true }).click();
    await page.getByRole('dialog', { name: '国创3D', exact: true }).getByRole('button', { name: '填入前置词', exact: true }).click();
    assert.equal(await page.locator('#asset-prefix-input').inputValue(), '原有共用词');
    assert.equal(await page.locator('#asset-category-prefix-input').inputValue(), stored.prompts[0].content);
    await prefix.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: '前置词', exact: true }).first().click();
    await prefix.getByRole('tab', { name: '场景', exact: true }).click();
    assert.equal(await page.locator('#asset-category-prefix-input').inputValue(), '原有场景词');
    await prefix.getByRole('button', { name: '场景提示词选择预设', exact: true }).click();
    await page.getByRole('button', { name: '查看国创3D', exact: true }).click();
    await page.getByRole('dialog', { name: '国创3D', exact: true }).getByRole('button', { name: '填入前置词', exact: true }).click();
    for (const [label, original] of [['角色', ''], ['道具', '']]) {
      await prefix.getByRole('tab', { name: label, exact: true }).click();
      assert.equal(await page.locator('#asset-category-prefix-input').inputValue(), original);
      await page.locator('#asset-prefix-input').focus();
      await prefix.getByRole('button', { name: `${label}提示词选择预设`, exact: true }).click();
      await page.getByRole('dialog', { name: `选择${label}提示词预设`, exact: true }).waitFor();
      await page.getByRole('button', { name: '查看国创3D', exact: true }).click();
      await page.getByRole('dialog', { name: '国创3D', exact: true }).getByRole('button', { name: '填入前置词', exact: true }).click();
      assert.equal(await page.locator('#asset-category-prefix-input').inputValue(), stored.prompts[0].content);
      assert.equal(await page.locator('#asset-prefix-input').inputValue(), '原有共用词');
    }
    await page.screenshot({ path: 'tmp/asset-prefix-preset-fields.png' });
    await page.locator('#asset-category-prefix-input').focus();
    await prefix.getByRole('button', { name: '共用提示词选择预设', exact: true }).click();
    await page.getByRole('dialog', { name: '选择共用提示词预设', exact: true }).waitFor();
    await page.screenshot({ path: 'tmp/asset-prefix-preset-picker.png' });
    await page.getByRole('button', { name: '查看国创3D', exact: true }).click();
    await page.getByRole('dialog', { name: '国创3D', exact: true }).getByRole('button', { name: '填入前置词', exact: true }).click();
    assert.equal(await page.locator('#asset-prefix-input').inputValue(), stored.prompts[0].content);
    assert.equal(await page.locator('#asset-category-prefix-input').inputValue(), stored.prompts[0].content);
    await page.locator('#asset-prefix-input').fill('原有共用词');
    await prefix.getByRole('button', { name: '保存', exact: true }).click();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.assetImageCategoryPrefixPrompts.scene.includes('3DCG'));
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.assetImagePrefixPrompt), '原有共用词');
    for (const category of ['character', 'scene', 'prop']) assert.equal(await page.evaluate(category => fixtureContent.mediaLibrary.assetImageCategoryPrefixPrompts[category], category), stored.prompts[0].content);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ai-director-settings')).customPromptLibrary.prompts[0].content), stored.prompts[0].content);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('storyboard presets fill shared, image, position and video drafts independently and persist only on save', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(async page => page.evaluate(() => {
    const settings = JSON.parse(localStorage.getItem('ai-director-settings'));
    settings.customPromptLibrary = { categories: ['测试'], prompts: ['共用', '分镜', '站位', '视频'].map((label, index) => ({ id: `preset-${index}`, name: `${label}预设`, category: '测试', content: `${label}预设正文`, cover: '' })) };
    localStorage.setItem('ai-director-settings', JSON.stringify(settings));
    const chapterId = 'learning-video:https://fixture.test/reference.mp4';
    fixtureContent.outline = [{ id: chapterId, title: '测试视频', description: '', visualPrompt: '原分镜' }];
    fixtureContent.mediaLibrary = {
      storyboardSharedPrefixPrompt: '原共用', storyboardImagePrefixPrompt: '原分镜', storyboardPositionPrefixPrompt: '原站位', storyboardVideoPrefixPrompt: '原视频',
      learningReferenceVideo: { name: '测试视频', path: 'https://fixture.test/reference.mp4', duration: 3, shots: [], clips: [] },
      storyboards: { [chapterId]: { sourcePrompt: '原分镜', shots: [{ id: 'shot', prompt: '人物走向门口', referenceAssetIds: [] }] } },
    };
  }));
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/customPromptLibrary.css', 'utf8') });
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    await page.getByRole('navigation', { name: 'AI 生成阶段' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    const open = page.getByRole('button', { name: '编辑全部分镜与站位前置词', exact: true });
    await open.click();
    const prefix = page.getByRole('dialog', { name: '前置提示词', exact: true });
    const shared = page.locator('#storyboard-shared-prefix-input');
    const specific = page.locator('#storyboard-specific-prefix-input');
    const choose = async label => {
      await prefix.getByRole('button', { name: `${label}提示词选择预设`, exact: true }).click();
      const picker = page.getByRole('dialog', { name: `选择${label}提示词预设`, exact: true });
      await picker.waitFor();
      assert.equal(await picker.getByLabel('填入位置', { exact: true }).count(), 0);
      await picker.getByRole('button', { name: `查看${label}预设`, exact: true }).click();
      await page.getByRole('dialog', { name: `${label}预设`, exact: true }).getByRole('button', { name: '填入前置词', exact: true }).click();
    };
    await choose('共用');
    assert.equal(await shared.inputValue(), '共用预设正文');
    assert.equal(await specific.inputValue(), '原分镜');
    await choose('分镜');
    assert.equal(await specific.inputValue(), '分镜预设正文');
    await prefix.getByRole('tab', { name: '站位', exact: true }).click();
    assert.equal(await specific.inputValue(), '原站位');
    await choose('站位');
    assert.equal(await specific.inputValue(), '站位预设正文');
    assert.equal(await shared.inputValue(), '共用预设正文');
    await prefix.getByRole('tab', { name: '分镜', exact: true }).click();
    assert.equal(await specific.inputValue(), '分镜预设正文');
    await prefix.getByRole('button', { name: '分镜提示词选择预设', exact: true }).click();
    await page.keyboard.press('Escape');
    assert.equal(await prefix.isVisible(), true);
    assert.equal(await specific.inputValue(), '分镜预设正文');
    await prefix.getByRole('button', { name: '取消', exact: true }).click();
    await open.click();
    assert.equal(await shared.inputValue(), '原共用');
    assert.equal(await specific.inputValue(), '原分镜');
    await choose('共用');
    await choose('分镜');
    await prefix.getByRole('tab', { name: '站位', exact: true }).click();
    await choose('站位');
    await page.screenshot({ path: 'tmp/storyboard-prefix-preset-fields.png' });
    await prefix.getByRole('button', { name: '保存', exact: true }).click();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.storyboardPositionPrefixPrompt === '站位预设正文');
    assert.deepEqual(await page.evaluate(() => [fixtureContent.mediaLibrary.storyboardSharedPrefixPrompt, fixtureContent.mediaLibrary.storyboardImagePrefixPrompt, fixtureContent.mediaLibrary.storyboardPositionPrefixPrompt, fixtureContent.mediaLibrary.storyboardVideoPrefixPrompt]), ['共用预设正文', '分镜预设正文', '站位预设正文', '原视频']);
    await open.click();
    assert.equal(await shared.inputValue(), '共用预设正文');
    assert.equal(await specific.inputValue(), '分镜预设正文');
    await prefix.getByRole('tab', { name: '站位', exact: true }).click();
    assert.equal(await specific.inputValue(), '站位预设正文');
    await prefix.getByRole('button', { name: '取消', exact: true }).click();
    const videoOpen = page.getByRole('button', { name: '编辑全部视频前置词', exact: true });
    const videoPrefix = page.getByRole('dialog', { name: '视频前置词', exact: true });
    const videoInput = videoPrefix.getByRole('textbox', { name: '视频前置词', exact: true });
    const chooseVideo = async () => {
      await videoPrefix.getByRole('button', { name: '视频前置词选择预设', exact: true }).click();
      await page.getByRole('dialog', { name: '选择视频前置词预设', exact: true }).getByRole('button', { name: '查看视频预设', exact: true }).click();
      await page.getByRole('dialog', { name: '视频预设', exact: true }).getByRole('button', { name: '填入前置词', exact: true }).click();
    };
    await videoOpen.click();
    assert.equal(await videoInput.inputValue(), '原视频');
    const spacing = await videoPrefix.evaluate(dialog => {
      const heading = dialog.querySelector('.storyboard-video-prefix-heading');
      const button = heading.querySelector('button').getBoundingClientRect();
      const help = heading.querySelector('p').getBoundingClientRect();
      return { gap: dialog.querySelector('textarea').getBoundingClientRect().top - button.bottom, separated: help.right <= button.left };
    });
    assert.equal(spacing.gap, 3);
    assert.equal(spacing.separated, true);
    await chooseVideo();
    assert.equal(await videoInput.inputValue(), '视频预设正文');
    await videoPrefix.getByRole('button', { name: '取消', exact: true }).click();
    await videoOpen.click();
    assert.equal(await videoInput.inputValue(), '原视频');
    await videoPrefix.getByRole('button', { name: '视频前置词选择预设', exact: true }).click();
    await page.keyboard.press('Escape');
    assert.equal(await videoInput.inputValue(), '原视频');
    await chooseVideo();
    await videoInput.fill('视频预设正文，补充镜头要求');
    await page.screenshot({ path: 'tmp/video-prefix-preset-fields.png' });
    await videoPrefix.getByRole('button', { name: '保存', exact: true }).click();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.storyboardVideoPrefixPrompt === '视频预设正文，补充镜头要求');
    assert.deepEqual(await page.evaluate(() => [fixtureContent.mediaLibrary.storyboardSharedPrefixPrompt, fixtureContent.mediaLibrary.storyboardImagePrefixPrompt, fixtureContent.mediaLibrary.storyboardPositionPrefixPrompt]), ['共用预设正文', '分镜预设正文', '站位预设正文']);
    await videoOpen.click();
    assert.equal(await videoInput.inputValue(), '视频预设正文，补充镜头要求');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('library saves preserve other settings drafts and storage failures retain edits for retry', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture();
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/customPromptLibrary.css', 'utf8') });
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const nav = page.getByRole('navigation', { name: '设置分类' });
    const storedBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('ai-director-settings')));
    const toggle = page.locator('.settings-content .toggle').first();
    const originalToggle = await toggle.getAttribute('class');
    await toggle.click();
    await nav.getByRole('button', { name: '自定义提示词', exact: true }).click();
    assert.equal(await page.locator('.settings-footer').count(), 0);
    await page.locator('.custom-prompt-toolbar').getByRole('button', { name: '新建提示词' }).click();
    const editor = page.getByRole('dialog', { name: '编辑自定义提示词', exact: true });
    await editor.getByLabel('名称', { exact: true }).fill('立即保存');
    await editor.getByLabel('提示词正文').fill('失败后保留正文');
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key === 'ai-director-settings' && window.failPromptSave) throw new DOMException('full', 'QuotaExceededError');
        return original.call(this, key, value);
      };
      window.failPromptSave = true;
    });
    await editor.getByRole('button', { name: '保存提示词', exact: true }).click();
    await editor.getByRole('alert').waitFor();
    assert.equal(await editor.getByLabel('提示词正文').inputValue(), '失败后保留正文');
    assert.equal(await page.locator('.custom-prompt-card').count(), 0);
    await page.evaluate(() => { window.failPromptSave = false; });
    await editor.getByRole('button', { name: '保存提示词', exact: true }).click();
    await editor.waitFor({ state: 'detached' });
    const storedAfter = await page.evaluate(() => JSON.parse(localStorage.getItem('ai-director-settings')));
    assert.equal(storedAfter.customPromptLibrary.prompts[0].content, '失败后保留正文');
    const { customPromptLibrary, ...otherStored } = storedAfter;
    const { customPromptLibrary: oldLibrary, ...otherBefore } = storedBefore;
    assert.deepEqual(otherStored, otherBefore);
    await nav.getByRole('button', { name: '通用', exact: true }).click();
    assert.notEqual(await toggle.getAttribute('class'), originalToggle);
    assert.equal(await page.locator('.settings-footer button').count(), 2);
    await nav.getByRole('button', { name: '自定义提示词', exact: true }).click();
    await page.getByRole('button', { name: '编辑立即保存', exact: true }).click();
    await editor.getByLabel('提示词正文').fill('取消不保存');
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: '删除立即保存', exact: true }).click();
    const deletion = page.getByRole('dialog', { name: '删除自定义提示词', exact: true });
    await page.evaluate(() => { window.failPromptSave = true; });
    await deletion.getByRole('button', { name: '删除', exact: true }).click();
    await deletion.getByRole('alert').waitFor();
    assert.equal(await page.locator('.custom-prompt-card').count(), 1);
    await page.evaluate(() => { window.failPromptSave = false; });
    await deletion.getByRole('button', { name: '删除', exact: true }).click();
    assert.equal(await page.locator('.custom-prompt-card').count(), 0);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ai-director-settings')).customPromptLibrary.prompts.length), 0);
    await page.getByRole('button', { name: '关闭设置', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    assert.equal(await toggle.getAttribute('class'), originalToggle);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('chat preset icon inserts at the saved cursor without sending and composer uses 6px side spacing', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(async page => page.evaluate(() => {
    const settings = JSON.parse(localStorage.getItem('ai-director-settings'));
    settings.customPromptLibrary = { categories: ['测试'], prompts: [{ id: 'chat-preset', name: '对话规则', category: '测试', content: '预设正文\n保留换行', cover: '' }] };
    localStorage.setItem('ai-director-settings', JSON.stringify(settings));
  }));
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/customPromptLibrary.css', 'utf8') });
    const input = page.locator('.ai-compose-box textarea');
    const launcher = page.getByRole('button', { name: '选择预设提示词', exact: true });
    const content = '预设正文\n保留换行';
    const choose = async () => {
      await launcher.click();
      await page.getByRole('dialog', { name: '选择预设提示词', exact: true }).getByRole('button', { name: '查看对话规则', exact: true }).click();
      await page.getByRole('dialog', { name: '对话规则', exact: true }).getByRole('button', { name: '插入输入框', exact: true }).click();
    };
    const requestCount = await page.evaluate(() => fixtureCalls.filter(call => /^(chat_|generate_)/.test(call.command)).length);
    await choose();
    assert.equal(await input.inputValue(), content);
    await page.waitForFunction(() => document.activeElement === document.querySelector('.ai-compose-box textarea'));
    await input.fill('前文后文');
    await input.evaluate(el => el.setSelectionRange(2, 2));
    await choose();
    assert.equal(await input.inputValue(), `前文${content}后文`);
    await page.waitForFunction(() => document.activeElement === document.querySelector('.ai-compose-box textarea'));
    assert.equal(await input.evaluate(el => el.selectionStart), 2 + content.length);
    await input.fill('前文替换部分后文');
    await input.evaluate(el => el.setSelectionRange(2, 6));
    await choose();
    assert.equal(await input.inputValue(), `前文${content}后文`);
    await launcher.click();
    await page.keyboard.press('Escape');
    assert.equal(await input.inputValue(), `前文${content}后文`);
    assert.equal(await page.getByRole('dialog', { name: '选择预设提示词', exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => fixtureCalls.filter(call => /^(chat_|generate_)/.test(call.command)).length), requestCount);
    for (const width of [380, 300, 500]) {
      await page.locator('.workspace-layout').evaluate((el, width) => { el.style.setProperty('--ai-panel-width', `${width}px`); el.style.transition = 'none'; }, width);
      const layout = await page.locator('.workspace-ai').evaluate(panel => {
        const rect = panel.getBoundingClientRect(), box = panel.querySelector('.ai-compose-box').getBoundingClientRect();
        const tools = [...panel.querySelectorAll('.ai-compose-toolbar button')].map(button => button.getBoundingClientRect());
        return { left: box.left - rect.left - panel.clientLeft, right: rect.right - box.right, fits: tools.every(tool => tool.left >= box.left && tool.right <= box.right), first: panel.querySelector('.ai-input-tools button')?.getAttribute('aria-label') };
      });
      assert.equal(layout.left, 6);
      assert.equal(layout.right, 6);
      assert.equal(layout.fits, true, `toolbar fits panel width ${width}`);
      assert.equal(layout.first, '选择预设提示词');
    }
    await page.screenshot({ path: 'tmp/chat-preset-composer.png' });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('imports and exports the filtered library with covers, saves imports immediately and rejects malformed files', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(async page => page.evaluate(() => {
    delete window.__TAURI_INTERNALS__;
    const settings = JSON.parse(localStorage.getItem('ai-director-settings'));
    settings.customPromptLibrary = { categories: ['美术风格', '美术设定', '脚本'], prompts: [
      { id: 'style', name: '电影3D风格', category: '美术风格', content: '国创3D电影，柔和光影，统一色调。', cover: '' },
      { id: 'character', name: '角色三视图', category: '美术设定', content: '白色背景，正面特写和三视图，不要文字。', cover: '' },
      { id: 'scene', name: '场景俯视排版', category: '美术设定', content: '正交投影，无透视，全局布局。', cover: '' },
      { id: 'script', name: '脚本写作规则', category: '脚本', content: '按场景和人物组织脚本，保留对白。', cover: '' },
    ] };
    localStorage.setItem('ai-director-settings', JSON.stringify(settings));
  }));
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/customPromptLibrary.css', 'utf8') });
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '自定义提示词', exact: true }).click();
    const panel = page.locator('.settings-content');
    assert.equal(await panel.locator('.custom-prompt-card').count(), 4);
    const boxes = await panel.locator('.custom-prompt-card').evaluateAll(cards => cards.map(card => ({ top: card.getBoundingClientRect().top, left: card.getBoundingClientRect().left })));
    assert.equal(new Set(boxes.map(box => box.top)).size, 1);
    await page.screenshot({ path: 'tmp/custom-prompt-library-preview.png' });
    const importData = { format: 'ai-director-custom-prompts', version: 1, categories: ['导入分类'], prompts: [{ id: 'style', name: '电影3D风格', category: '导入分类', content: '导入正文\n保留换行', cover: '' }] };
    const input = panel.locator('input[type=file]');
    await input.setInputFiles({ name: 'library.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(importData)) });
    await page.getByRole('button', { name: '查看电影3D风格（2）', exact: true }).waitFor();
    assert.equal(await panel.locator('.custom-prompt-card').count(), 5);
    await panel.getByRole('searchbox').fill('导入正文');
    const downloadPromise = page.waitForEvent('download');
    await panel.getByRole('button', { name: '导出', exact: true }).click();
    const download = await downloadPromise;
    const exported = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    assert.equal(exported.format, 'ai-director-custom-prompts');
    assert.equal(exported.prompts.length, 1);
    assert.equal(exported.prompts[0].name, '电影3D风格（2）');
    assert.equal(exported.prompts[0].content, '导入正文\n保留换行');
    await input.setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{invalid') });
    await panel.getByRole('alert').waitFor();
    await panel.getByRole('searchbox').fill('');
    assert.equal(await panel.locator('.custom-prompt-card').count(), 5);
    await page.getByRole('button', { name: '关闭设置', exact: true }).click();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ai-director-settings')).customPromptLibrary.prompts.length), 5);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});


test('TXT imports, protects edits and exports saved content', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture();
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/customPromptLibrary.css', 'utf8') });
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '自定义提示词', exact: true }).click();
    await page.locator('.custom-prompt-toolbar').getByRole('button', { name: '新建提示词' }).click();
    const editor = page.getByRole('dialog', { name: '编辑自定义提示词' });
    const input = editor.locator('input[accept=".txt,text/plain"]');
    const text = editor.getByLabel('提示词正文');
    await input.setInputFiles({ name: '示例.txt', mimeType: 'text/plain', buffer: Buffer.from('导入正文\n第二行') });
    await text.waitFor();
    await page.waitForFunction(() => document.querySelector('#custom-prompt-text')?.value === '导入正文\n第二行');
    assert.equal(await editor.getByLabel('名称', { exact: true }).inputValue(), '示例');
    page.once('dialog', dialog => dialog.dismiss());
    await input.setInputFiles({ name: '替换.txt', mimeType: 'text/plain', buffer: Buffer.from('替换') });
    await page.waitForTimeout(100);
    assert.equal(await text.inputValue(), '导入正文\n第二行');
    page.once('dialog', dialog => dialog.accept());
    await text.evaluate(element => { const transfer = new DataTransfer(); transfer.items.add(new File(['拖入内容'], '拖入.txt', { type: 'text/plain' })); element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer })); });
    await page.waitForFunction(() => document.querySelector('#custom-prompt-text')?.value === '拖入内容');
    assert.equal(await editor.getByLabel('名称', { exact: true }).inputValue(), '示例');
    await input.setInputFiles({ name: '错误.txt', mimeType: 'text/plain', buffer: Buffer.from([255, 254, 255]) });
    assert.match(await editor.getByRole('alert').textContent(), /UTF-8/);
    assert.equal(await text.inputValue(), '拖入内容');
    await text.fill('修改后的正文\n保留换行');
    await editor.getByRole('button', { name: '保存提示词' }).click();
    await page.getByRole('button', { name: '查看示例' }).click();
    const preview = page.getByRole('dialog', { name: '示例', exact: true });
    await page.evaluate(() => { delete window.__TAURI_INTERNALS__; });
    await preview.getByRole('button', { name: '编辑' }).click();
    await editor.getByRole('button', { name: '保存提示词' }).click();
    await page.getByRole('button', { name: '查看示例' }).click();
    const downloadPromise = page.waitForEvent('download');
    await preview.getByRole('button', { name: '导出正文为 TXT' }).click();
    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), '示例.txt');
    assert.equal(fs.readFileSync(await download.path(), 'utf8'), '修改后的正文\n保留换行');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});



test('duplicate prompt names are blocked when creating or renaming', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(async page => page.evaluate(() => {
    const settings = JSON.parse(localStorage.getItem('ai-director-settings'));
    settings.customPromptLibrary = { categories: ['分类'], presetCategoriesRemoved: true, prompts: [
      { id: 'a', name: 'Test', category: '分类', content: '正文一', cover: '' },
      { id: 'b', name: '第二条', category: '', content: '正文二', cover: '' },
    ] };
    localStorage.setItem('ai-director-settings', JSON.stringify(settings));
  }));
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/customPromptLibrary.css', 'utf8') });
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '自定义提示词', exact: true }).click();
    await page.locator('.custom-prompt-toolbar').getByRole('button', { name: '新建提示词' }).click();
    const editor = page.getByRole('dialog', { name: '编辑自定义提示词' });
    const name = editor.getByLabel('名称', { exact: true });
    const save = editor.getByRole('button', { name: '保存提示词' });
    await name.fill('  test  ');
    await editor.getByLabel('提示词正文').fill('新正文');
    assert.equal(await save.isDisabled(), true);
    assert.match(await editor.getByRole('alert').textContent(), /名称已存在/);
    await name.fill('新的名称');
    assert.equal(await save.isEnabled(), true);
    await save.click();
    await page.getByRole('button', { name: '编辑Test', exact: true }).click();
    assert.equal(await save.isEnabled(), true);
    await name.fill('  第二条 ');
    assert.equal(await save.isDisabled(), true);
    await name.fill(' Test ');
    assert.equal(await save.isEnabled(), true);
    await save.click();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
