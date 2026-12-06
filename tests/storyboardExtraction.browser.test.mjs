import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture, importReference } from './learningClips.browser.fixture.mjs';

const openGeneration = async page => {
  await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
  await page.getByRole('navigation', { name: 'AI 生成阶段' }).getByRole('button', { name: 'AI生成', exact: true }).click();
};

test('re-extracts the twenty numbered table rows, persists them and sends no AI requests', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture();
  try {
    await importReference(page);
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.evaluate(() => {
      const library = fixtureContent.mediaLibrary;
      const video = { ...library.learningReferenceVideo, draftShots: Array.from({ length: 20 }, (_, index) => ({ index: index + 1, start: index / 10, end: (index + 1) / 10 })) };
      const other = { ...video, path: 'https://fixture.test/other.mp4', name: 'other.mp4' };
      const prompts = Object.fromEntries([...video.draftShots].reverse().map(range => [`${range.index}:${range.start}:${range.end}`, `场景背景：第${String(range.index).padStart(2, '0')}镜\n空间地图：只属于本镜\n段落01：镜内描述`]));
      const combined = video.draftShots.map(range => `镜头 ${String(range.index).padStart(2, '0')}｜${range.start.toFixed(3)}–${range.end.toFixed(3)}s\n${prompts[`${range.index}:${range.start}:${range.end}`]}`).join('\n\n');
      const chapterId = `learning-video:${video.path}`;
      library.learningReferenceVideo = video;
      library.learningReferenceVideos = [video, other];
      library.learningActiveVideoPath = video.path;
      library.learningShotPrompts = { [video.path]: prompts, [other.path]: { '1:0:0.1': '另一个视频的提示词' } };
      library.storyboards = { [chapterId]: { sourcePrompt: combined, shots: [{ id: 'broken-single-shot', prompt: combined }] } };
      fixtureContent.outline = [{ id: chapterId, title: video.name, visualPrompt: combined }, { id: `learning-video:${other.path}`, title: other.name, visualPrompt: '其他视频' }];
      fixtureCalls = [];
    });
    await page.locator('.project-card').first().dblclick();
    await openGeneration(page);
    assert.equal(await page.locator('.storyboard-table-body textarea').count(), 1);
    page.once('dialog', dialog => dialog.dismiss());
    await page.getByRole('button', { name: '重新提取', exact: true }).click();
    assert.equal(await page.locator('.storyboard-table-body textarea').count(), 1);
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '重新提取', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '已提取 20 镜' }).waitFor();
    assert.equal(await page.locator('.storyboard-table-body textarea').count(), 20);
    for (const number of ['01', '02', '20']) {
      assert.equal(await page.getByRole('textbox', { name: `分镜 ${number} 提示词`, exact: true }).inputValue(), `场景背景：第${number}镜\n空间地图：只属于本镜\n段落01：镜内描述`);
    }
    assert.equal(await page.getByText('未找到“段落01”类标题', { exact: false }).count(), 0);
    await page.getByRole('button', { name: '自动保存', exact: true }).click();
    const saved = await page.evaluate(() => {
      const library = fixtureContent.mediaLibrary, video = library.learningReferenceVideo;
      return { shots: library.storyboards[`learning-video:${video.path}`].shots, prompts: library.learningShotPrompts[video.path], other: library.learningShotPrompts['https://fixture.test/other.mp4'], requests: fixtureCalls.filter(call => /chat_with_model|upload_ai_file/.test(call.command)) };
    });
    assert.equal(saved.shots.length, 20);
    assert.deepEqual(saved.shots.map(shot => shot.shotNumber), Array.from({ length: 20 }, (_, i) => String(i + 1).padStart(2, '0')));
    assert.equal(saved.shots[0].id, 'learning-shot:1:0:0.1');
    assert.equal(saved.shots[19].id, 'learning-shot:20:1.9:2');
    assert.equal(Object.keys(saved.prompts).length, 20);
    assert.equal(saved.other['1:0:0.1'], '另一个视频的提示词');
    assert.deepEqual(saved.requests, []);
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    await openGeneration(page);
    assert.equal(await page.locator('.storyboard-table-body textarea').count(), 20);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('legacy shot headings split correctly even when no table prompts have been saved', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture();
  try {
    await importReference(page);
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.evaluate(() => {
      const video = fixtureContent.mediaLibrary.learningReferenceVideo;
      fixtureContent.outline = [{ id: `learning-video:${video.path}`, title: video.name, visualPrompt: '镜头 01｜0.000–1.000s\n第一镜内容\n\n镜头 02｜1.000–3.000s\n第二镜内容' }];
      delete fixtureContent.mediaLibrary.learningShotPrompts;
      delete fixtureContent.mediaLibrary.storyboards;
    });
    await page.locator('.project-card').first().dblclick();
    await openGeneration(page);
    await page.getByRole('button', { name: '提取分镜', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '已提取 2 镜' }).waitFor();
    assert.equal(await page.locator('.storyboard-table-body textarea').count(), 2);
    assert.match(await page.getByRole('textbox', { name: '分镜 01 提示词', exact: true }).inputValue(), /第一镜内容$/);
    assert.doesNotMatch(await page.getByRole('textbox', { name: '分镜 01 提示词', exact: true }).inputValue(), /第二镜/);
    assert.match(await page.getByRole('textbox', { name: '分镜 02 提示词', exact: true }).inputValue(), /第二镜内容$/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
