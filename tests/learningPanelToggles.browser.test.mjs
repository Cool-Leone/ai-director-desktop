import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('learning panels toggle independently and fill the workspace', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture();
  try {
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    await page.getByRole('navigation', { name: 'AI 生成阶段' }).getByRole('button', { name: '资产与分镜', exact: true }).click();
    const toggles = page.getByRole('group', { name: '面板显示' });
    const names = ['参考', '分镜', '资产'];
    const ids = ['#learning-reference-panel', '#learning-storyboard-panel', '#visual-asset-panel'];
    for (const width of [1920, 1100]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const mask of [7, 6, 4, 5, 1, 3, 2, 7]) {
        for (let i = 0; i < names.length; i++) {
          const button = toggles.getByRole('button', { name: names[i], exact: true });
          if (Boolean(mask & (1 << i)) && await button.getAttribute('aria-pressed') === 'false') await button.click();
        }
        for (let i = 0; i < names.length; i++) {
          const button = toggles.getByRole('button', { name: names[i], exact: true });
          if (!Boolean(mask & (1 << i)) && await button.getAttribute('aria-pressed') === 'true') await button.click();
          assert.equal(await page.locator(ids[i]).isVisible(), Boolean(mask & (1 << i)));
        }
        const boxes = await page.locator('.learning-generation-editor').evaluate(editor => {
          const rect = element => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right }; };
          return { editor: rect(editor), panels: [...editor.querySelectorAll(':scope > .learning-generation-list, :scope > .learning-shot-table-panel, :scope > .visual-asset-manager')].filter(element => !element.hidden).map(rect) };
        });
        assert.ok(Math.abs(boxes.panels[0].left - boxes.editor.left) < 2, JSON.stringify(boxes));
        assert.ok(Math.abs(boxes.panels.at(-1).right - boxes.editor.right) < 2, JSON.stringify(boxes));
        if ((mask & (mask - 1)) === 0) assert.equal(await toggles.getByRole('button', { name: names[Math.log2(mask)], exact: true }).isDisabled(), true);
      }
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
