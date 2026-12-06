import assert from 'node:assert/strict';
import test from 'node:test';
import { extractClips, importReference, learningFixture } from './learningClips.browser.fixture.mjs';

test('asset panel surfaces match across generation workflows', { timeout: 90000 }, async () => {
  const surfaces = [];
  for (const learning of [false, true]) {
    const configure = learning ? undefined : page => page.evaluate(() => {
      fixtureContent.creationCategory = '故事表达';
      fixtureContent.outline = [{ id: 'first', title: '第一章', description: '', script: '', visualPrompt: '' }];
      const originalInvoke = fixtureInvoke;
      window.fixtureInvoke = async (command, args) => {
        const result = await originalInvoke(command, args);
        return command === 'load_projects' ? result.map(project => ({ ...project, creationCategory: '故事表达' })) : result;
      };
    });
    const { browser, page, errors } = await learningFixture(configure, learning ? '视频学习与复刻' : '主题设定');
    try {
      if (learning) {
        await importReference(page);
        await extractClips(page);
      }
      await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
      await page.getByRole('navigation', { name: 'AI 生成阶段' }).getByRole('button', { name: '资产与分镜', exact: true }).click();
      const themes = {};
      for (const theme of ['dark', 'light']) {
        themes[theme] = await page.locator('.visual-asset-manager').evaluate((panel, theme) => {
          document.documentElement.dataset.theme = theme;
          return {
            panel: getComputedStyle(panel).backgroundColor,
            list: getComputedStyle(panel.querySelector('.visual-asset-list')).backgroundColor,
            empty: getComputedStyle(panel.querySelector('.visual-asset-empty')).backgroundColor,
          };
        }, theme);
        if (learning) {
          const storyboard = await page.locator('.learning-shot-table-panel').evaluate(panel => ({
            panel: getComputedStyle(panel).backgroundColor,
            table: getComputedStyle(panel.querySelector('.learning-shot-table-scroll')).backgroundColor,
          }));
          assert.equal(storyboard.panel, themes[theme].panel, theme);
          assert.notEqual(storyboard.table, storyboard.panel, theme);
        }
      }
      assert.deepEqual(errors, []);
      surfaces.push(themes);
    } finally { await browser.close(); }
  }
  assert.deepEqual(surfaces[1], surfaces[0]);
  assert.equal(surfaces[1].dark.panel, 'rgb(48, 48, 48)');
  assert.equal(surfaces[1].light.panel, 'rgb(238, 238, 238)');
  assert.equal(surfaces[1].dark.list, 'rgba(0, 0, 0, 0)');
  assert.equal(surfaces[1].dark.empty, 'rgba(0, 0, 0, 0)');
});
