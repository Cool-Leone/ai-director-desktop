import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('storyboard bottom gutter matches the workspace background in both themes', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture(async page => page.evaluate(() => {
    const id = 'learning-video:https://fixture.test/reference.mp4';
    fixtureContent.outline = [{ id, title: '分镜', visualPrompt: '测试' }];
    fixtureContent.mediaLibrary = { assets: [], learningReferenceVideo: { name: '分镜', path: 'https://fixture.test/reference.mp4', duration: 3, shots: [], clips: [] }, storyboards: { [id]: { shots: [{ id: 'a', prompt: '测试' }] } } };
  }));
  try {
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    await page.getByRole('navigation', { name: 'AI 生成阶段' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    for (const theme of ['dark', 'light']) {
      const colors = await page.locator('.ai-generate-workspace:has(> .storyboard-workspace)').evaluate((shell, theme) => {
        document.documentElement.dataset.theme = theme;
        return [getComputedStyle(shell).backgroundColor, getComputedStyle(shell.querySelector('.storyboard-workspace')).backgroundColor];
      }, theme);
      assert.equal(colors[0], colors[1], `${theme} bottom gutter matches the storyboard surface`);
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
