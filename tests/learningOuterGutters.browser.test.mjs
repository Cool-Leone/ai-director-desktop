import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('learning generation panels have 6px outer gutters', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture();
  try {
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    await page.getByRole('navigation', { name: 'AI 生成阶段' }).getByRole('button', { name: '资产与分镜', exact: true }).click();
    const toggles = page.getByRole('group', { name: '面板显示' });
    const names = ['参考', '分镜', '资产'];
    for (const [width, zoom] of [[1920, 1], [1100, 1], [1920, 1.5]]) {
      await page.setViewportSize({ width, height: 1200 });
      await page.evaluate(value => { document.body.style.zoom = String(value); }, zoom);
      for (const mask of [7, 6, 4, 5, 1, 3, 2, 7]) {
        for (let i = 0; i < names.length; i++) {
          const button = toggles.getByRole('button', { name: names[i], exact: true });
          if ((await button.getAttribute('aria-pressed') === 'true') !== Boolean(mask & (1 << i)) && (mask & (1 << i))) await button.click();
        }
        for (let i = 0; i < names.length; i++) {
          const button = toggles.getByRole('button', { name: names[i], exact: true });
          if ((await button.getAttribute('aria-pressed') === 'true') !== Boolean(mask & (1 << i)) && !(mask & (1 << i))) await button.click();
        }
        const gutters = await page.locator('.learning-generation-editor').evaluate(editor => {
          const workspace = editor.closest('.ai-generate-workspace').getBoundingClientRect();
          const header = editor.parentElement.querySelector('.ai-generate-compact-heading').getBoundingClientRect();
          const panels = [...editor.querySelectorAll(':scope > .learning-generation-list, :scope > .learning-shot-table-panel, :scope > .visual-asset-manager')].filter(panel => !panel.hidden).map(panel => panel.getBoundingClientRect());
          return { left: panels[0].left - workspace.left, right: workspace.right - panels.at(-1).right, top: panels[0].top - header.bottom, bottom: workspace.bottom - panels[0].bottom };
        });
        for (const [side, value] of Object.entries(gutters)) assert.ok(Math.abs(value - 6 * zoom) < 1.5, JSON.stringify({ width, zoom, mask, side, gutters }));
      }
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
