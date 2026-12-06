import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('project views default to recent and share one scrollable four-column card grid', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    const originalInvoke = window.fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      if (command !== 'load_projects') return originalInvoke(command, args);
      const [project] = await originalInvoke(command, args);
      return Array.from({ length: 64 }, (_, index) => ({
        ...project, id: `project-${index}`, name: index === 0 ? '流放罪女，我靠百草图录养出一方桃源' : `项目 ${String(index + 1).padStart(2, '0')}`,
        creationCategory: '故事表达', format: '16:9 · 1920 × 1080', duration: '00:00', color: 'cosmos',
        updatedAt: index === 63 ? '2026-11-15T18:00:00Z' : project.updatedAt,
      }));
    };
  }), '主题设定', { showScrollbars: true });
  try {
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    const views = page.getByRole('group', { name: '项目显示范围' });
    const recentView = views.getByRole('button', { name: '最近', exact: true });
    const allView = views.getByRole('button', { name: '全部', exact: true });
    await page.getByRole('region', { name: '最近项目列表', exact: true }).waitFor();
    assert.equal(await recentView.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.project-card').count(), 12);
    assert.equal(await page.locator('.project-card h3').first().textContent(), '项目 64');
    assert.equal(await page.locator('.project-grid').count(), 1);
    await allView.click();
    const list = page.getByRole('region', { name: '全部项目列表', exact: true });
    await list.waitFor();
    assert.equal(await page.locator('.project-card').count(), 64);
    const positions = () => page.evaluate(() => ({
      page: scrollY,
      toolbar: document.querySelector('.project-toolbar-shell').getBoundingClientRect().y,
      filters: document.querySelector('.project-browser-heading').getBoundingClientRect().y,
    }));
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const assertControlRow = async () => {
      const row = await page.locator('.project-browser-heading').evaluate(element => {
        const bounds = selector => {
          const { x, y, right, bottom, height } = element.querySelector(selector).getBoundingClientRect();
          return { x, y, right, bottom, height };
        };
        return {
          right: element.getBoundingClientRect().right,
          switch: bounds('.project-view-switch'),
          description: bounds('.project-view-summary p'),
          filters: bounds('.project-category-filters'),
          buttons: [...element.querySelectorAll('button')].map(button => {
            const { y, height } = button.getBoundingClientRect();
            return { y, height };
          }),
        };
      });
      assert.equal(row.buttons.length, 5);
      for (const button of row.buttons) {
        assert.ok(Math.abs(button.height - row.buttons[0].height) < 1, JSON.stringify(row));
        assert.ok(Math.abs(button.y - row.buttons[0].y) < 1, JSON.stringify(row));
      }
      assert.ok(row.description.x > row.switch.right, JSON.stringify(row));
      assert.ok(row.description.right < row.filters.x, JSON.stringify(row));
      assert.ok(row.description.y >= row.switch.y && row.description.bottom <= row.switch.bottom + 1, JSON.stringify(row));
      assert.ok(Math.abs(row.filters.right - row.right) < 1, JSON.stringify(row));
    };
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      for (const [width, height, zoom] of [[1920, 1200, 1.5], [1280, 800, 1], [920, 650, 1], [1920, 1080, 2]]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(zoom => { document.body.style.zoom = String(zoom); }, zoom);
        await recentView.click();
        await assertControlRow();
        await allView.click();
        await assertControlRow();
        await list.evaluate(element => { element.scrollTop = 0; });
        await page.mouse.move(0, 0);
        const layout = await list.evaluate(element => ({
          height: element.getBoundingClientRect().height,
          bottom: element.getBoundingClientRect().bottom,
          viewport: innerHeight,
          scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
          columns: getComputedStyle(element.querySelector('.project-grid')).gridTemplateColumns.split(' ').length,
          gridWidth: element.querySelector('.project-grid').clientWidth,
          gridScrollWidth: element.querySelector('.project-grid').scrollWidth,
        }));
        assert.ok(layout.height >= 60, JSON.stringify({ width, height, zoom, ...layout }));
        assert.ok(layout.bottom <= layout.viewport + 1, JSON.stringify(layout));
        assert.ok(layout.scrollHeight > layout.clientHeight, JSON.stringify(layout));
        assert.equal(layout.columns, 4, JSON.stringify(layout));
        assert.ok(layout.gridScrollWidth <= layout.gridWidth + 1, JSON.stringify(layout));
        const before = await positions();
        const rect = await list.boundingBox();
        if (width === 1920 && zoom === 1.5) {
          const scrollbar = await list.evaluate(element => ({
            width: element.offsetWidth - element.clientWidth,
            thumbRatio: element.clientHeight / element.scrollHeight,
          }));
          assert.ok(scrollbar.width > 0, JSON.stringify(scrollbar));
          const thumbX = rect.x + rect.width - scrollbar.width * zoom / 2;
          const thumbY = rect.y + rect.height * scrollbar.thumbRatio / 2;
          await page.mouse.move(thumbX, thumbY);
          await page.mouse.down();
          await page.mouse.move(thumbX, thumbY + 100, { steps: 8 });
          await page.mouse.up();
          assert.ok(await list.evaluate(element => element.scrollTop > 0));
          assert.deepEqual(await positions(), before);
          await list.evaluate(element => { element.scrollTop = 0; });
        }
        await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
        await page.mouse.wheel(0, 500);
        await page.waitForFunction(() => document.querySelector('.project-cards-scroll').scrollTop > 0);
        assert.deepEqual(await positions(), before);
        await list.evaluate(element => { element.scrollTop = element.scrollHeight; });
        await page.mouse.wheel(0, 700);
        await settle();
        assert.deepEqual(await positions(), before);
        const scrollAtEnd = await list.evaluate(element => element.scrollTop);
        const header = await views.boundingBox();
        await page.mouse.move(header.x + header.width / 2, header.y + header.height / 2);
        await page.mouse.wheel(0, 500);
        await settle();
        assert.deepEqual(await positions(), before);
        assert.equal(await list.evaluate(element => element.scrollTop), scrollAtEnd);
        await list.focus();
        await list.evaluate(element => { element.scrollTop = 0; });
        await list.press('PageDown');
        await page.waitForFunction(() => document.querySelector('.project-cards-scroll').scrollTop > 0);
        assert.deepEqual(await positions(), before);
        if (width === 1920 && zoom === 1.5) {
          await list.evaluate(element => { element.blur(); element.scrollTop = 200; });
          await page.mouse.move(0, 0);
          fs.mkdirSync('tmp', { recursive: true });
          await page.screenshot({ path: `tmp/project-list-scroll-${theme}.png` });
          await recentView.click();
          await page.getByRole('region', { name: '最近项目列表', exact: true }).waitFor();
          assert.equal(await page.locator('.project-card').count(), 12);
          const recentLayout = await page.locator('.project-cards-scroll').evaluate(element => ({
            clientHeight: element.clientHeight, scrollHeight: element.scrollHeight,
            rows: new Set([...element.querySelectorAll('.project-card')].map(card => card.offsetTop)).size,
          }));
          assert.equal(recentLayout.rows, 3, JSON.stringify(recentLayout));
          assert.ok(recentLayout.scrollHeight <= recentLayout.clientHeight + 1, JSON.stringify(recentLayout));
          await page.screenshot({ path: `tmp/project-list-recent-${theme}.png` });
          await allView.click();
          await list.waitFor();
          assert.equal(await list.evaluate(element => element.scrollTop), 0);
        }
      }
    }
    const search = page.getByRole('textbox', { name: '搜索项目' });
    await search.fill('不存在的项目');
    await list.getByRole('heading', { name: '没有找到项目' }).waitFor();
    await page.waitForFunction(() => document.querySelector('.project-cards-scroll').scrollTop === 0);
    await search.fill('百草图录');
    await page.waitForFunction(() => document.querySelectorAll('.project-grid .project-card').length === 1);
    await recentView.focus();
    await recentView.press('Enter');
    const recentList = page.getByRole('region', { name: '最近项目列表', exact: true });
    await recentList.waitFor();
    assert.equal(await page.locator('.project-card').count(), 1);
    await allView.click();
    await list.locator('.project-card').dblclick();
    await page.getByRole('region', { name: '主题设定', exact: true }).waitFor();
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await list.waitFor();
    assert.equal(await list.evaluate(element => element.scrollTop), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
