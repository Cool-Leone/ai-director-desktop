import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('learning generation outer gutters match the dark editing surface', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture();
  try {
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    await page.getByRole('navigation', { name: 'AI 生成阶段' }).getByRole('button', { name: '资产与分镜', exact: true }).click();
    const shell = page.locator('.ai-generate-workspace:has(> .learning-generation-editor)');
    for (const theme of ['dark', 'light']) {
      const colors = await shell.evaluate((element, theme) => {
        document.documentElement.dataset.theme = theme;
        return {
          shell: getComputedStyle(element).backgroundColor,
          editor: getComputedStyle(element.querySelector('.learning-generation-editor')).backgroundColor,
        };
      }, theme);
      if (theme === 'dark') {
        assert.equal(colors.shell, 'rgb(13, 13, 13)');
        assert.equal(colors.shell, colors.editor);
      } else {
        assert.equal(colors.shell, 'rgb(255, 255, 255)');
      }
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
