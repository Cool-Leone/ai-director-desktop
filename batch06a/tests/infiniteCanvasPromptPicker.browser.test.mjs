import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('canvas generation nodes insert shared presets at the caret without replacing text', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.creationCategory = '无限画布';
    fixtureContent.mediaLibrary = { infiniteCanvas2d: { items: [
      { id: 'text-node', type: 'text', x: 30, y: 30 },
      { id: 'image-node', type: 'image-generation', x: 450, y: 30 },
      { id: 'video-node', type: 'video-generation', x: 30, y: 450 },
      { id: 'audio-node', type: 'audio-generation', x: 450, y: 450, providerId: 'music', musicMode: 'song' },
    ], view: { x: 0, y: 0, zoom: 0.65 } } };
    const settings = JSON.parse(localStorage.getItem('ai-director-settings'));
    settings.customPromptLibrary = { categories: [], presetCategoriesRemoved: true, prompts: [{ id: 'preset', name: '测试预设', category: '', content: '预设', cover: '' }] };
    settings.audioApiServices = [{ id: 'music', name: '本地音乐', baseUrl: 'http://localhost:9999/v1', apiKey: 'local', model: 'music', localUnified: true }];
    settings.activeAudioApiServiceId = 'music';
    localStorage.setItem('ai-director-settings', JSON.stringify(settings));
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => command === 'load_projects' ? (await native(command, args)).map(project => ({ ...project, creationCategory: '无限画布' })) : native(command, args);
  }), '2D 无限画布');
  try {
    await page.addStyleTag({ path: 'node_modules/@xyflow/react/dist/style.css' });
    await page.addStyleTag({ path: 'src/customPromptLibrary.css' });
    const stage = page.getByRole('region', { name: '2D 无限画布' });
    await stage.getByText('正在恢复画布草稿…').waitFor({ state: 'hidden' });
    for (const [id, label, target] of [['text-node', '文本生成提示词', '文本提示词'], ['image-node', '图片生成提示词', '图片提示词'], ['video-node', '视频生成提示词', '视频提示词'], ['audio-node', '音频生成话术', '音频描述']]) {
      const node = stage.locator(`[data-generation-id="${id}"], [data-text-node-id="${id}"]`).first();
      await node.click();
      const input = node.getByRole('textbox', { name: label });
      await input.fill('abcd');
      await input.evaluate(el => el.setSelectionRange(2, 2));
      await node.getByRole('button', { name: `选择预设提示词，插入${target}` }).click();
      await page.getByRole('dialog', { name: '选择预设提示词' }).getByRole('button', { name: '查看测试预设' }).click();
      await page.getByRole('dialog', { name: '测试预设' }).getByRole('button', { name: `插入${target}` }).click();
      assert.equal(await input.inputValue(), 'ab预设cd');
    }
    const audio = stage.locator('[data-generation-id="audio-node"]');
    const lyrics = audio.getByRole('textbox', { name: '歌曲歌词' });
    await lyrics.fill('歌词原文');
    await lyrics.evaluate(el => el.setSelectionRange(2, 2));
    await audio.getByRole('button', { name: '选择预设提示词，插入歌词' }).click();
    await page.getByRole('dialog', { name: '选择预设提示词' }).getByRole('button', { name: '查看测试预设' }).click();
    await page.getByRole('dialog', { name: '测试预设' }).getByRole('button', { name: '插入歌词' }).click();
    assert.equal(await lyrics.inputValue(), '歌词预设原文');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
