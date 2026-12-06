import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('star controls collapse AI without a sidebar gap and restore chat and panel width', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    localStorage.setItem('ai-director-ai-panel-width', '420');
    fixtureContent.aiChat = {
      activeChatId: 'collapse-chat',
      messages: [{ role: 'assistant', text: '收起后仍保留的对话' }],
      chatHistory: [],
    };
  }));
  try {
    await page.setViewportSize({ width: 1920, height: 1200 });
    await page.addStyleTag({ content: ['imageEditing', 'editSubtitles', 'editCover'].map(name => fs.readFileSync(`src/${name}.css`, 'utf8')).join('\n') });
    const workflow = page.getByRole('navigation', { name: '项目工作流' });
    const panel = page.locator('.workspace-ai');
    const composer = page.locator('.ai-compose-box textarea');
    const collapse = () => page.getByRole('button', { name: '收起 AI 助手', exact: true });
    const restore = () => page.getByRole('button', { name: '展开 AI 助手', exact: true });
    await composer.fill('收起后保留的草稿');

    // Remember a user-adjusted width rather than only exercising the default.
    const handle = await page.getByRole('separator', { name: '调整 AI 对话面板宽度' }).boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x - 50, handle.y + handle.height / 2, { steps: 5 });
    await page.mouse.up();
    const savedWidth = await page.evaluate(() => Number(localStorage.getItem('ai-director-ai-panel-width')));
    assert.ok(savedWidth > 420);
    assert.equal(await page.locator('.ai-panel-collapse-button').count(), 0);

    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      for (const zoom of [1, 1.5]) {
        await page.evaluate(zoom => { document.body.style.zoom = String(zoom); }, zoom);
        for (const tab of ['剧本', 'AI生成', '素材库', '剪辑']) {
          await workflow.getByRole('button', { name: tab, exact: true }).click();
          await page.locator('.workspace-layout').evaluate(async element => {
            await Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {})));
          });
          const expandedWidth = await panel.evaluate(element => element.getBoundingClientRect().width);
          assert.equal(await collapse().getAttribute('aria-expanded'), 'true');
          assert.equal(await collapse().innerText(), '✦');
          await collapse().click();
          await restore().waitFor();
          await page.waitForFunction(() => {
            const layout = document.querySelector('.workspace-layout').getBoundingClientRect();
            const main = document.querySelector('.workspace-main').getBoundingClientRect();
            const header = document.querySelector('.workspace-navigation').getBoundingClientRect();
            return Math.abs(main.right - layout.right) < .1 && Math.abs(header.right - layout.right) < .1;
          });
          assert.equal(await panel.count(), 0);
          assert.equal(await page.locator('.shared-ai-panel-home').isVisible(), false);
          assert.equal(await restore().locator('..').getAttribute('class'), 'workspace-top-actions');
          assert.equal(await restore().getAttribute('aria-expanded'), 'false');
          assert.equal(await restore().innerText(), '✦');
          if (theme === 'dark' && zoom === 1.5 && tab === '剪辑') {
            fs.mkdirSync('tmp', { recursive: true });
            await page.screenshot({ path: 'tmp/ai-panel-collapsed.png' });
          }
          await restore().focus();
          await page.keyboard.press('Enter');
          await collapse().waitFor();
          await page.locator('.workspace-layout').evaluate(async element => {
            await Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {})));
          });
          const restoredWidth = await panel.evaluate(element => element.getBoundingClientRect().width);
          assert.ok(Math.abs(restoredWidth - expandedWidth) < .1, JSON.stringify({ theme, zoom, tab, expandedWidth, restoredWidth }));
          assert.equal(await composer.inputValue(), '收起后保留的草稿');
          assert.equal(await page.locator('.ai-message-markdown').filter({ hasText: '收起后仍保留的对话' }).count(), 1);
          assert.equal(await page.evaluate(() => Number(localStorage.getItem('ai-director-ai-panel-width'))), savedWidth);
          if (theme === 'dark' && zoom === 1.5 && tab === '剪辑') {
            await page.screenshot({ path: 'tmp/ai-panel-expanded.png' });
          }
        }
      }
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
