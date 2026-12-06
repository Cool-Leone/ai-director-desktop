import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('chat category exclusively contains conversation outputs, filters types, returns to conversations and survives deletion and reload', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(async page => page.evaluate(() => {
    const image = (id, extra = {}) => ({ id, kind: 'image', name: id, url: `https://fixture.test/${id}.png`, originalPath: `https://fixture.test/${id}.png`, source: 'AI 图片生成', prompt: '', ...extra });
    fixtureContent.aiChat = { activeChatId: 'current', messages: [{ role: 'user', text: '当前对话' }], chatHistory: [{ id: 'old', title: '雨夜对话', updatedAt: '10-30 12:00', messages: [
      { role: 'user', text: '生成一幅雨夜山门', attachments: [{ kind: 'image', path: 'D:/fixture/assets/ref.png', name: '参考附件', size: 12 }] },
      { role: 'assistant', text: '完成', generatedImages: ['https://fixture.test/chat-image.png'], generatedVideos: [{ localPath: 'https://fixture.test/chat-video.mp4', sourceUrl: 'https://fixture.test/video-source.mp4', contentType: 'video/mp4' }], generatedAudio: { id: 'chat-audio', path: 'https://fixture.test/music.wav', name: '雨夜配乐', byteSize: 100, style: '雨声', lyrics: '' } },
    ] }] };
    fixtureContent.mediaLibrary = { assets: [image('chat-image'), image('ref', { source: '导入参考图', originalPath: 'D:/fixture/assets/ref.png' }), image('board-image', { prompt: '分镜图片' }),
      { id: 'chat-video', kind: 'video', name: '雨夜视频', url: 'https://fixture.test/chat-video.mp4', localPath: 'https://fixture.test/chat-video.mp4', source: 'AI 视频生成', prompt: '雨夜视频提示词' },
      { id: 'web-video', kind: 'video', name: '网页视频', url: 'https://fixture.test/web-video.mp4', source: '豆包网页版', prompt: '' },
    ], visualAssets: [{ id: 'character', category: 'character', name: '山门角色', description: '', imageAssetId: 'chat-image', imageVersionIds: ['chat-image'] }], webVideoTasks: [{ id: 'web-task', chatSessionId: 'old', resultAssetId: 'web-video', title: '网页生成', prompt: '山门视频', createdAt: '2026-10-30T00:00:00Z', termination: { kind: 'stopped' } }] };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      if (command === 'load_projects') return (await native(command, args)).map(project => ({ ...project, path: 'D:/fixture' }));
      if (command === 'read_chat_image_attachment') return { dataUrl: 'data:image/png;base64,AA==', byteSize: 12 };
      return native(command, args);
    };
  }));
  try {
    await page.getByRole('button', { name: '素材库', exact: true }).click();
    const categories = page.getByRole('group', { name: '素材分类筛选', exact: true });
    const labels = await categories.locator('.media-category-control > button:first-child').allTextContents();
    assert.equal(labels[labels.indexOf('视频') + 1], '对话');
    const cards = page.locator('.media-library-card');
    const names = () => cards.locator(':scope > strong').allTextContents();
    await categories.getByRole('button', { name: '对话', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.media-library-card').length === 4);
    assert.deepEqual((await names()).sort(), ['山门角色', '雨夜视频', '网页视频', '雨夜配乐'].sort());
    const filters = page.getByRole('group', { name: '对话素材类型筛选', exact: true });
    for (const [kind, count] of [['图片', 1], ['视频', 2], ['音频', 1]]) {
      await page.getByRole('button', { name: '打开对话筛选', exact: true }).click();
      await filters.getByRole('button', { name: kind, exact: true }).click();
      await page.keyboard.press('Escape');
      assert.equal(await cards.count(), count);
    }
    await page.getByRole('button', { name: '打开对话筛选', exact: true }).click();
    await filters.getByRole('button', { name: '图片', exact: true }).click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.media-prompt-block p').textContent(), '生成一幅雨夜山门');
    await page.getByRole('button', { name: '雨夜对话 ↗', exact: true }).click();
    await page.waitForFunction(() => fixtureContent.aiChat.activeChatId === 'old');
    assert.equal(await page.locator('.ai-message.user').first().textContent().then(text => text.includes('生成一幅雨夜山门')), true);
    for (const category of ['角色', '场景', '道具', '音频', '视频']) {
      await categories.getByRole('button', { name: category, exact: true }).click();
      assert.deepEqual(await names(), [], category);
      assert.equal(await page.locator('.media-library-title small').textContent(), `${category} 0 项`);
    }
    await categories.getByRole('button', { name: '导入', exact: true }).click();
    assert.deepEqual(await names(), ['ref']);
    assert.equal(await categories.getByRole('button', { name: '编辑', exact: true }).count(), 0);
    await categories.getByRole('button', { name: '全部', exact: true }).click();
    assert.deepEqual(await names(), ['board-image']);
    assert.equal(await page.locator('.media-library-title small').textContent(), '1 项');
    await page.getByRole('button', { name: '新建对话', exact: true }).click();
    await page.waitForFunction(() => fixtureContent.aiChat.activeChatId !== 'old');
    await page.getByRole('button', { name: '历史对话', exact: true }).click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByLabel('删除历史对话 生成一幅雨夜山门', { exact: true }).click();
    await page.waitForFunction(() => !fixtureContent.aiChat.chatHistory.some(session => session.id === 'old'));
    await page.getByRole('button', { name: '历史对话', exact: true }).click();
    await categories.getByRole('button', { name: '对话', exact: true }).click();
    await page.getByRole('button', { name: '打开对话筛选', exact: true }).click();
    await filters.getByRole('button', { name: '全部', exact: true }).click();
    await page.keyboard.press('Escape');
    assert.equal(await cards.count(), 4);
    await page.getByLabel('搜索素材', { exact: true }).fill('雨夜对话');
    assert.equal(await cards.count(), 4);
    await page.getByLabel('搜索素材', { exact: true }).fill('');
    await page.screenshot({ path: 'tmp/chat-asset-library.png' });
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('button', { name: '素材库', exact: true }).click();
    await categories.getByRole('button', { name: '对话', exact: true }).click();
    assert.equal(await cards.count(), 4);
    assert.equal(await page.locator('.media-chat-source button').isDisabled(), true);
    await categories.getByRole('button', { name: '全部', exact: true }).click();
    assert.deepEqual(await names(), ['board-image']);
    await categories.getByRole('button', { name: '对话', exact: true }).click();
    // Shared trash state and permanent deletion must not resurrect historical output records.
    await page.getByRole('button', { name: '打开对话筛选', exact: true }).click();
    await filters.getByRole('button', { name: '音频', exact: true }).click();
    await page.keyboard.press('Escape');
    await cards.first().hover();
    await page.getByLabel('移入回收站 雨夜配乐', { exact: true }).click();
    assert.equal(await cards.count(), 0);
    await page.getByLabel('打开回收站', { exact: true }).click();
    assert.equal(await cards.count(), 1);
    await cards.first().hover();
    page.once('dialog', dialog => dialog.accept());
    await page.getByLabel('永久删除 雨夜配乐', { exact: true }).click();
    await page.waitForFunction(() => !fixtureContent.mediaLibrary.assets.some(asset => asset.id === 'chat-audio'));
    assert.equal(await cards.count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('new image, video and music results automatically enter only the chat category', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(async page => page.evaluate(() => {
    const settings = JSON.parse(localStorage.getItem('ai-director-settings'));
    Object.assign(settings, { chatProviderCategory: 'image', chatImageApiServiceId: 'fixture-image', chatVideoApiServiceId: 'fixture-video', imageApiServices: [{ id: 'fixture-image', name: '图片测试', apiFormat: 'openai-images', baseUrl: 'https://fixture.test/v1', model: 'image', apiKey: 'test' }], videoApiServices: [{ id: 'fixture-video', name: '视频测试', videoApiFormat: 'openai-video', baseUrl: 'https://fixture.test/v1', model: 'video', apiKey: 'test' }] });
    localStorage.setItem('ai-director-settings', JSON.stringify(settings));
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
    canvas.getContext('2d').fillRect(0, 0, 320, 180); window.fixtureImage = canvas.toDataURL();
    fixtureContent.aiChat = { activeChatId: 'new-chat', messages: [{ role: 'assistant', text: '描述你要完成的任务，也可以附上参考图片。' }], chatHistory: [] };
    fixtureContent.mediaLibrary = { assets: [] };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      if (command === 'load_api_keys') return { 'api-test': 'test', 'fixture-image': 'test', 'fixture-video': 'test' };
      if (command === 'generate_test_image') return [fixtureImage];
      if (command === 'cache_generated_images') return [{ id: 'new-image', originalPath: 'D:/fixture/assets/new-image.png', thumbnailPath: fixtureImage, byteSize: 512 }];
      if (command === 'generate_test_video') return [{ localPath: 'https://fixture.test/new-video.mp4', sourceUrl: 'https://fixture.test/new-video-source.mp4', contentType: 'video/mp4' }];
      if (command === 'submit_local_music') return { task_id: 'music-task', status: 'queued' };
      if (command === 'get_local_task') return { task_id: 'music-task', status: 'complete' };
      if (command === 'download_local_music') return { id: 'new-audio', path: 'https://fixture.test/new-audio.wav', byteSize: 128 };
      return native(command, args);
    };
  }));
  try {
    await page.getByRole('button', { name: '素材库', exact: true }).click();
    const categories = page.getByRole('group', { name: '素材分类筛选', exact: true });
    await categories.getByRole('button', { name: '对话', exact: true }).click();
    await page.locator('.ai-compose-box textarea').fill('生成云海图片');
    await page.locator('.ai-send').click();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.assets.some(asset => asset.id === 'new-image' && asset.chatOrigin?.sessionId === 'new-chat'));
    assert.equal(await page.locator('.media-library-card').count(), 1);
    await page.getByRole('button', { name: /^视频 API，/ }).click();
    await page.locator('.ai-compose-box textarea').fill('生成云海视频');
    await page.locator('.ai-send').click();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.assets.some(asset => asset.kind === 'video' && asset.chatOrigin?.sessionId === 'new-chat'));
    assert.equal(await page.locator('.media-library-card').count(), 2);
    await page.getByRole('button', { name: /^音频 API，/ }).click();
    await page.locator('.ai-compose-box textarea').fill('云海氛围配乐');
    await page.locator('.ai-send').click();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.assets.some(asset => asset.id === 'new-audio' && asset.chatOrigin?.sessionId === 'new-chat'));
    assert.equal(await page.locator('.media-library-card').count(), 3);
    await categories.getByRole('button', { name: '全部', exact: true }).click();
    assert.equal(await page.locator('.media-library-card').count(), 0);
    assert.equal(await page.locator('.media-library-title small').textContent(), '0 项');
    assert.deepEqual(await page.evaluate(() => fixtureContent.mediaLibrary.assets.map(asset => [asset.kind, asset.prompt, asset.chatOrigin.sessionId])), [
      ['image', '生成云海图片', 'new-chat'], ['video', '生成云海视频', 'new-chat'], ['audio', '云海氛围配乐', 'new-chat'],
    ]);
    // Removing an audio result permanently also removes its chat reference.
    await categories.getByRole('button', { name: '对话', exact: true }).click();
    await page.getByRole('button', { name: '打开对话筛选', exact: true }).click();
    await page.getByRole('group', { name: '对话素材类型筛选', exact: true }).getByRole('button', { name: '音频', exact: true }).click();
    await page.keyboard.press('Escape');
    await page.locator('.media-library-card').hover();
    await page.getByLabel('移入回收站 纯音乐 · 云海氛围配乐', { exact: true }).click();
    await page.getByLabel('打开回收站', { exact: true }).click();
    await page.locator('.media-library-card').hover();
    page.once('dialog', dialog => dialog.accept());
    await page.getByLabel('永久删除 纯音乐 · 云海氛围配乐', { exact: true }).click();
    await page.waitForFunction(() => !fixtureContent.mediaLibrary.assets.some(asset => asset.id === 'new-audio'));
    assert.equal(await page.evaluate(() => fixtureContent.aiChat.messages.some(message => message.generatedAudio?.id === 'new-audio')), false);
    assert.equal(await page.locator('.media-library-card').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
