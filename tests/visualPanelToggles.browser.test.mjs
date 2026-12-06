import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('chapter, script and storyboard toggle independently and reclaim their space', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.creationCategory = '故事表达';
    fixtureContent.outline = [{ id: 'first', title: '第 1 章 - 雪路', description: '', script: '原脚本', visualPrompt: '原分镜' }];
    const originalInvoke = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      const result = await originalInvoke(command, args);
      return command === 'load_projects' ? result.map(project => ({ ...project, creationCategory: '故事表达' })) : result;
    };
  }), '主题设定');
  try {
    await page.setViewportSize({ width: 1920, height: 1200 });
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    const stages = page.getByRole('navigation', { name: 'AI 生成阶段' });
    await stages.getByRole('button', { name: '资产与分镜', exact: true }).click();
    const toggles = page.getByRole('group', { name: '面板显示' });
    const names = ['章节', '脚本', '分镜'];
    const selectors = ['.chapter-outline-panel', '.visual-script-panel', '.visual-prompt-panel'];
    for (const name of names) assert.equal(await toggles.getByRole('button', { name, exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.visual-outline-collapse-button').count(), 0);
    await page.getByRole('textbox', { name: '章节脚本编辑器' }).fill('保留的脚本草稿');
    await page.getByRole('textbox', { name: '视觉提示词编辑器' }).fill('保留的分镜草稿');

    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      const stageLayouts = [];
      for (const stage of ['资产与分镜', 'AI生成']) {
        await stages.getByRole('button', { name: stage, exact: true }).click();
        stageLayouts.push(await page.evaluate(() => {
          const header = document.querySelector('.ai-generate-compact-heading, .storyboard-toolbar');
          const tabs = header.querySelector('.ai-generate-tabs');
          const active = tabs.querySelector('button.active');
          const headerRect = header.getBoundingClientRect();
          const tabsRect = tabs.getBoundingClientRect();
          return {
            headerHeight: headerRect.height,
            headerTop: headerRect.top,
            tabsHeight: tabsRect.height,
            tabsTop: tabsRect.top,
            tabsCenterY: (tabsRect.top + tabsRect.bottom) / 2,
            headerCenterY: (headerRect.top + headerRect.bottom) / 2,
            activeBackground: getComputedStyle(active).backgroundColor,
            headerBackground: getComputedStyle(header).backgroundColor,
          };
        }));
      }
      assert.equal(stageLayouts[0].headerHeight, stageLayouts[1].headerHeight, JSON.stringify({ theme, stageLayouts }));
      assert.ok(Math.abs(stageLayouts[0].headerTop - stageLayouts[1].headerTop) < 1, JSON.stringify({ theme, stageLayouts }));
      assert.equal(stageLayouts[0].tabsHeight, stageLayouts[1].tabsHeight, JSON.stringify({ theme, stageLayouts }));
      assert.ok(Math.abs(stageLayouts[0].tabsTop - stageLayouts[1].tabsTop) < 1, JSON.stringify({ theme, stageLayouts }));
      assert.ok(Math.abs(stageLayouts[0].tabsCenterY - stageLayouts[0].headerCenterY) < 1, JSON.stringify({ theme, stageLayouts }));
      assert.ok(Math.abs(stageLayouts[1].tabsCenterY - stageLayouts[1].headerCenterY) < 1, JSON.stringify({ theme, stageLayouts }));
      assert.equal(stageLayouts[0].activeBackground, stageLayouts[1].activeBackground, JSON.stringify({ theme, stageLayouts }));
      assert.equal(stageLayouts[0].headerBackground, stageLayouts[1].headerBackground, JSON.stringify({ theme, stageLayouts }));
      await stages.getByRole('button', { name: '资产与分镜', exact: true }).click();
      const shell = await page.locator('.ai-generate-workspace').evaluate(element => ({ background: getComputedStyle(element).backgroundColor, radius: getComputedStyle(element).borderRadius }));
      assert.equal(shell.background, 'rgba(0, 0, 0, 0)', JSON.stringify({ theme, shell }));
      assert.equal(shell.radius, '0px', JSON.stringify({ theme, shell }));
      for (const [viewport, zoom] of [[1920, 1], [1100, 1], [1920, 1.5]]) {
        await page.setViewportSize({ width: viewport, height: 1200 });
        await page.evaluate(zoom => { document.body.style.zoom = String(zoom); }, zoom);
        for (let mask = 0; mask < 8; mask++) {
          for (let i = 0; i < 3; i++) {
            const button = toggles.getByRole('button', { name: names[i], exact: true });
            if ((await button.getAttribute('aria-pressed') === 'true') !== Boolean(mask & (1 << i))) await button.click();
            assert.equal(await page.locator(`.visual-editing-panels > ${selectors[i]}`).isVisible(), Boolean(mask & (1 << i)));
          }
          const geometry = await page.locator('.visual-prompt-editor').evaluate(editor => {
            const rect = element => {
              const box = element.getBoundingClientRect();
              return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
            };
            const panels = [...editor.children].filter(element => element.offsetWidth && element.offsetHeight);
            const editing = editor.querySelector('.visual-editing-panels');
            const visibleSurfaces = [...editing.querySelectorAll(':scope > .chapter-outline-panel, :scope > .chapter-content-panel'), editor.querySelector('.visual-asset-manager')].filter(element => element.offsetWidth && element.offsetHeight);
            return { main: rect(editor.closest('.workspace-main')), header: rect(editor.closest('.ai-generate-workspace').querySelector('.ai-generate-compact-heading')), editor: rect(editor), panels: panels.map(rect), assets: rect(editor.querySelector('.visual-asset-manager')), overflow: editing.scrollWidth - editing.clientWidth, surfaces: visibleSurfaces.map(element => ({ radius: getComputedStyle(element).borderRadius, background: getComputedStyle(element).backgroundColor })) };
          });
          const context = JSON.stringify({ theme, viewport, zoom, mask, geometry });
          assert.ok(geometry.overflow <= 1, context);
          assert.ok(Math.abs(geometry.editor.left - geometry.main.left - 6 * zoom) < 2, context);
          assert.ok(Math.abs(geometry.main.right - geometry.editor.right - 6 * zoom) < 2, context);
          assert.ok(Math.abs(geometry.main.bottom - geometry.editor.bottom - 6 * zoom) < 2, context);
          assert.ok(Math.abs(geometry.header.left - geometry.main.left - 6 * zoom) < 2, context);
          assert.ok(Math.abs(geometry.main.right - geometry.header.right - 6 * zoom) < 2, context);
          assert.ok(Math.abs(geometry.editor.top - geometry.header.bottom - 6 * zoom) < 2, context);
          for (const surface of geometry.surfaces) {
            assert.equal(surface.radius, '6px', context);
            assert.notEqual(surface.background, 'rgba(0, 0, 0, 0)', context);
          }
          assert.ok(Math.abs(geometry.assets.right - geometry.editor.right) < 3, context);
          assert.ok(Math.abs(geometry.assets.bottom - geometry.editor.bottom) < 3, context);
          assert.ok(Math.abs(Math.min(...geometry.panels.map(panel => panel.left)) - geometry.editor.left) < 3, context);
          for (const panel of geometry.panels) {
            assert.ok(panel.width > 0 && panel.height > 0 && panel.right <= geometry.editor.right + 2, context);
          }
          // The editing area and assets are separated by 6 CSS pixels when both are visible.
          for (const fraction of [.25, .75]) {
            const y = geometry.editor.top + geometry.editor.height * fraction;
            const occupied = geometry.panels.filter(panel => panel.top <= y && panel.bottom >= y).sort((a, b) => a.left - b.left);
            let right = geometry.editor.left;
            for (const [index, panel] of occupied.entries()) { assert.ok(Math.abs(panel.left - right - (index ? 6 * zoom : 0)) < 3, context); right = panel.right; }
            assert.ok(Math.abs(right - geometry.editor.right) < 3, context);
          }
          if (theme === 'dark' && zoom === 1 && [0, 5, 7].includes(mask)) {
            fs.mkdirSync('tmp', { recursive: true });
            await page.screenshot({ path: `tmp/visual-panels-${viewport}-${mask}.png` });
          }
        }
      }
    }
    assert.equal(await page.getByRole('textbox', { name: '章节脚本编辑器' }).inputValue(), '保留的脚本草稿');
    assert.equal(await page.getByRole('textbox', { name: '视觉提示词编辑器' }).inputValue(), '保留的分镜草稿');
    await toggles.getByRole('button', { name: '脚本', exact: true }).click();
    await stages.getByRole('button', { name: 'AI生成', exact: true }).click();
    await stages.getByRole('button', { name: '资产与分镜', exact: true }).click();
    assert.equal(await toggles.getByRole('button', { name: '脚本', exact: true }).getAttribute('aria-pressed'), 'false');
    await toggles.getByRole('button', { name: '脚本', exact: true }).click();
    await page.evaluate(() => { document.body.style.zoom = '1'; });
    await page.setViewportSize({ width: 1920, height: 1200 });
    const divider = page.getByRole('separator', { name: '调整脚本与提示词宽度' });
    const before = await page.locator('.visual-script-panel').evaluate(element => element.offsetWidth);
    await divider.focus();
    await page.keyboard.press('ArrowRight');
    assert.ok(await page.locator('.visual-script-panel').evaluate(element => element.offsetWidth) > before);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
