import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('toolbars fit without horizontal scrolling, shorten providers and keep assets fixed', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.creationCategory = '故事表达';
    fixtureContent.outline = [{ id: 'first', title: '第 1 章 - 雪路上睁眼', script: '雪'.repeat(974), visualPrompt: '' }];
    localStorage.setItem('ai-director-visual-chapter-width', '360');
    const settings = JSON.parse(localStorage.getItem('ai-director-settings'));
    settings.aiServices[0].name = 'DeepSeek 网页版 · 较长的供应商名称';
    localStorage.setItem('ai-director-settings', JSON.stringify(settings));
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { cancel() {}, speak() {}, pause() {}, resume() {} } });
    const original = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      const result = await original(command, args);
      return command === 'load_projects' ? result.map(project => ({ ...project, creationCategory: '故事表达' })) : result;
    };
  }), '主题设定');
  const editor = page.locator('.visual-prompt-editor');
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  async function check() {
    await settle();
    const layout = await editor.evaluate(editor => {
      const rect = element => {
        const r = element.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height };
      };
      const panels = [...editor.querySelectorAll('.visual-editing-panels > .chapter-content-panel')];
      return {
        outer: rect(editor),
        assets: rect(editor.querySelector('.visual-asset-manager')),
        assetWidth: editor.querySelector('.visual-asset-manager').offsetWidth,
        chapterWidth: editor.querySelector('.chapter-outline-panel').offsetWidth,
        stacked: editor.dataset.editorsStacked === 'true',
        scrollWidth: editor.querySelector('.visual-editing-panels').scrollWidth,
        clientWidth: editor.querySelector('.visual-editing-panels').clientWidth,
        providers: [...editor.querySelectorAll('.chapter-body-heading .framework-provider-button')].map(button => ({ width: button.offsetWidth, title: button.title, ellipsis: getComputedStyle(button.querySelector('.framework-provider-label')).textOverflow })),
        prefixHeight: editor.querySelector('.visual-asset-prefix-button').offsetHeight,
        chapterSearchTopDelta: (() => {
          const search = editor.querySelector('#visual-chapter-panel .chapter-search')?.getBoundingClientRect();
          const speech = editor.querySelector('.visual-script-panel .chapter-speech-button')?.getBoundingClientRect();
          return search && speech ? search.top - speech.top : null;
        })(),
        chapterCardTopDelta: (() => {
          const card = editor.querySelector('#visual-chapter-panel .visual-prompt-node')?.getBoundingClientRect();
          const textarea = editor.querySelector('.visual-script-panel .chapter-longform-textarea')?.getBoundingClientRect();
          return card && textarea ? card.top - textarea.top : null;
        })(),
        panels: panels.map(panel => {
          const heading = panel.querySelector('.chapter-body-heading');
          const count = heading.querySelector('.chapter-word-count').getBoundingClientRect();
          const controls = [...heading.querySelectorAll('button, select')];
          return { ...rect(panel), width: panel.offsetWidth, headerOverflow: heading.scrollWidth > heading.clientWidth, countY: (count.top + count.bottom) / 2,
            controls: controls.map(control => ({ ...rect(control), height: control.offsetHeight })),
            minimum: Number.parseFloat(editor.style.getPropertyValue(panel.classList.contains('visual-script-panel') ? '--script-toolbar-min-width' : '--storyboard-toolbar-min-width')) };
        }),
      };
    });
    assert.equal(layout.assetWidth, 292);
    assert.ok(Math.abs(layout.chapterSearchTopDelta) < 1, JSON.stringify(layout));
    assert.ok(Math.abs(layout.chapterCardTopDelta) < 1, JSON.stringify(layout));
    assert.ok(Math.abs(layout.assets.right - layout.outer.right) < 2);
    assert.ok(Math.abs(layout.assets.top - layout.outer.top) < 2);
    assert.ok(Math.abs(layout.assets.bottom - layout.outer.bottom) < 2);
    const [script, prompt] = layout.panels;
    assert.ok(layout.scrollWidth <= layout.clientWidth + 1, JSON.stringify(layout));
    for (const provider of layout.providers) {
      assert.equal(provider.width, 72);
      assert.ok(provider.title.includes('DeepSeek 网页版'));
      assert.equal(provider.ellipsis, 'ellipsis');
    }
    if (layout.stacked) {
      assert.ok(script.bottom <= prompt.top + 1);
      assert.ok(Math.abs(script.left - prompt.left) < 2);
    } else {
      assert.ok(Math.abs(script.top - prompt.top) < 2);
      assert.ok(Math.abs(script.bottom - prompt.bottom) < 2);
      assert.ok(script.right <= prompt.left + 1);
    }
    for (const panel of layout.panels) {
      assert.equal(panel.headerOverflow, false);
      if (!layout.stacked) assert.ok(panel.width >= panel.minimum);
      for (const control of panel.controls) {
        assert.equal(control.height, layout.prefixHeight);
        if (!layout.stacked) assert.ok(Math.abs((control.top + control.bottom) / 2 - panel.countY) < 2);
      }
    }
    return layout;
  }
  try {
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    await page.getByRole('navigation', { name: 'AI 生成阶段' }).getByRole('button', { name: '资产与分镜', exact: true }).click();
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      for (const [width, zoom] of [[1920, 1], [1920, 1.5], [1100, 1], [1280, 1.5]]) {
        await page.setViewportSize({ width, height: 1200 });
        await page.evaluate(zoom => { document.body.style.zoom = String(zoom); }, zoom);
        const layout = await check();
        if (width === 1920 && zoom === 1.5) {
          assert.ok(layout.chapterWidth < 360);
          fs.mkdirSync('tmp', { recursive: true });
          await page.screenshot({ path: `tmp/visual-toolbar-horizontal-${theme}.png` });
        }
      }
    }
    await page.setViewportSize({ width: 1920, height: 1200 });
    await page.evaluate(() => { document.body.style.zoom = '1'; });
    const separator = page.getByRole('separator', { name: '调整脚本与提示词宽度' });
    await separator.focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await check();
    // Drag both separators against their limits; neither toolbar may wrap.
    for (const label of ['调整脚本与提示词宽度', '调整章节与脚本宽度']) {
      const divider = page.getByRole('separator', { name: label });
      for (const direction of [-1, 1]) {
        const box = await divider.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + 40);
        await page.mouse.down();
        await page.mouse.move(direction < 0 ? 1 : 1400, box.y + 40, { steps: 4 });
        await page.mouse.up();
        await check();
      }
    }
    await page.getByRole('textbox', { name: '章节脚本编辑器' }).fill('字'.repeat(12345));
    await check();
    await page.locator('.visual-script-panel .chapter-speech-button').click();
    await page.getByRole('button', { name: '■ 停止', exact: true }).waitFor();
    await check();
    await page.getByRole('button', { name: 'Ⅱ 暂停', exact: true }).click();
    await check();
    await page.getByRole('button', { name: '■ 停止', exact: true }).click();
    await page.getByRole('button', { name: '收起 AI 助手', exact: true }).click();
    await check();
    await page.getByRole('textbox', { name: '视觉提示词编辑器' }).fill('新增分镜提示词');
    await check();
    await page.getByRole("navigation", { name: "AI 生成阶段" }).getByRole("button", { name: "AI生成", exact: true }).click();
    assert.deepEqual(await page.getByRole("combobox", { name: "选择生成章节" }).locator("option").allTextContents(), ["选择章节", "第 1 章 - 雪路上睁眼"]);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
