import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('project loading and image checks keep the theme toolbar and form in place', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture(async page => {
    await page.setViewportSize({ width: 1920, height: 1200 });
    await page.addStyleTag({ content: fs.readFileSync('src/storyMindMap.css', 'utf8') });
    await page.evaluate(() => {
      const originalInvoke = fixtureInvoke;
      window.fixtureInvoke = async (command, args) => {
        if (command === 'load_projects') return (await originalInvoke(command, args)).map(project => ({ ...project, creationCategory: '故事表达' }));
        if (command === 'load_project_content') {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return { ...fixtureContent, creationCategory: '故事表达' };
        }
        if (command === 'plan_project_images') return new Promise(resolve => { window.finishImageCheck = resolve; });
        if (command === 'optimize_project_image') return new Promise((resolve, reject) => { window.failImageOptimization = reject; });
        return originalInvoke(command, args);
      };
      window.entryFrames = [];
      const measure = selector => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      const sample = () => {
        if (document.querySelector('.workspace-navigation')) {
          const frame = {
            main: measure('.workspace-main'),
            toolbar: measure('.story-theme-settings-toolbar'),
            workflow: measure('.script-compact-heading'),
            core: measure('#story-core-idea'),
            status: document.querySelector('.image-optimization-status')?.textContent ?? '',
          };
          if (JSON.stringify(frame) !== JSON.stringify(entryFrames.at(-1))) entryFrames.push(frame);
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
  }, '主题设定');
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  try {
    for (const theme of ['dark', 'light']) {
      for (const width of [1920, 1280]) {
        await page.getByRole('button', { name: '返回项目', exact: true }).click();
        await page.setViewportSize({ width, height: width === 1920 ? 1200 : 800 });
        await page.evaluate(theme => {
          document.documentElement.dataset.theme = theme;
          window.entryFrames = [];
          window.finishImageCheck = null;
        }, theme);
        await page.locator('.project-card').first().dblclick();
        await page.getByRole('region', { name: '主题设定', exact: true }).waitFor();
        await page.waitForFunction(() => typeof finishImageCheck === 'function');
        await settle();
        // Keep real image work pending long enough to sample progress, failure and retry.
        if (theme === 'dark' && width === 1280) {
          await page.evaluate(() => finishImageCheck([{ source: 'fixture.png', references: ['fixture.png'] }]));
          await page.waitForFunction(() => typeof failImageOptimization === 'function');
          await page.locator('.image-optimization-status').filter({ hasText: '图片优化：0 / 1' }).waitFor();
          await settle();
          await page.evaluate(() => failImageOptimization(new Error('测试图片处理失败')));
          await page.getByRole('button', { name: '重试', exact: true }).waitFor();
          const status = await page.locator('.image-optimization-status').boundingBox();
          const toolbar = await page.locator('.story-theme-settings-toolbar').boundingBox();
          assert.ok(status.y > toolbar.y + toolbar.height);
          fs.mkdirSync('tmp', { recursive: true });
          await page.screenshot({ path: 'tmp/project-entry-retry.png' });
          await page.evaluate(() => { window.finishImageCheck = null; });
          await page.getByRole('button', { name: '重试', exact: true }).click();
          await page.waitForFunction(() => typeof finishImageCheck === 'function');
          await settle();
        }
        await page.evaluate(() => finishImageCheck([]));
        await page.locator('.image-optimization-status').waitFor({ state: 'detached' });
        await settle();
        const frames = await page.evaluate(() => entryFrames);
        assert.ok(frames.some(frame => frame.status.includes('正在加载')), JSON.stringify(frames));
        assert.ok(frames.some(frame => frame.toolbar && frame.status.includes('正在检查')), JSON.stringify(frames));
        for (const frame of frames) {
          assert.deepEqual(frame.main, frames.at(-1).main, JSON.stringify({ theme, width, frames }));
          if (frame.toolbar) {
            assert.deepEqual(frame.toolbar, frames.at(-1).toolbar, JSON.stringify({ theme, width, frames }));
            assert.deepEqual(frame.workflow, frames.at(-1).workflow, JSON.stringify({ theme, width, frames }));
            assert.deepEqual(frame.core, frames.at(-1).core, JSON.stringify({ theme, width, frames }));
          }
        }
        if (width === 1280) {
          fs.mkdirSync('tmp', { recursive: true });
          await page.screenshot({ path: `tmp/project-entry-${theme}.png` });
        }
      }
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
