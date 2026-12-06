import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('video uses the connected generated image as a reference', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.creationCategory = '无限画布';
    fixtureContent.mediaLibrary = { infiniteCanvas2d: { items: [
      { id: 'image-node', type: 'image-generation', label: '图片一', x: 40, y: 40, generatedImagePath: 'C:/image.png' },
      { id: 'video-node', type: 'video-generation', x: 500, y: 40, prompt: '镜头移动', inputNodeIds: ['image-node'] },
    ], view: { x: 0, y: 0, zoom: 1 } }, assets: [] };
    const settings = JSON.parse(localStorage.getItem('ai-director-settings'));
    settings.activeVideoApiServiceId = 'video-a';
    settings.videoApiServices = [{ id: 'video-a', name: '视频服务', baseUrl: 'https://video.test', apiKey: 'key', model: 'test', videoApiFormat: 'openai-video' }];
    localStorage.setItem('ai-director-settings', JSON.stringify(settings));
    const native = window.fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      if (command === 'load_projects') return (await native(command, args)).map(project => ({ ...project, creationCategory: '无限画布' }));
      if (command === 'load_api_keys') return { 'api-test': 'test', 'video-a': 'key' };
      if (command === 'read_reference_image') { window.imageRead = args.path; return { dataUrl: 'data:image/png;base64,YWJj' }; }
      if (command === 'generate_test_video') { window.videoInput = args.input; return [{ localPath: 'C:/video.mp4' }]; }
      return native(command, args);
    };
  }), '2D 无限画布');
  try {
    await page.addStyleTag({ path: 'node_modules/@xyflow/react/dist/style.css' });
    const stage = page.getByRole('region', { name: '2D 无限画布' });
    await stage.getByText('正在恢复画布草稿…').waitFor({ state: 'hidden' });
    const node = stage.locator('.react-flow__node[data-id="video-node"]');
    await node.click();
    assert.equal(await node.getByRole('button', { name: '参考图 图片一' }).locator('img').count(), 1);
    await node.getByRole('button', { name: '生成视频', exact: true }).click();
    await page.waitForFunction(() => window.videoInput);
    assert.equal(await page.evaluate(() => window.imageRead), 'C:/image.png');
    assert.deepEqual(await page.evaluate(() => window.videoInput.referenceImages), ['data:image/png;base64,YWJj']);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
