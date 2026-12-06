import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { learningFixture } from './learningClips.browser.fixture.mjs';
import { selectTimeline, timelineValue } from './editTimelineSwitcher.helpers.mjs';

test('long chapter menu stays within the window, reveals selection and supports keyboard navigation', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.creationCategory = '故事表达';
    fixtureContent.outline = Array.from({ length: 240 }, (_, i) => ({ id: `c${i + 1}`, title: `章节标题 ${i + 1}`, description: '' }));
    fixtureContent.mediaLibrary = {
      editTimelines: [{ id: 'legacy', name: '时间线 01', assetIds: [] }], editActiveTimelineId: 'legacy',
    };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      const result = await native(command, args);
      return command === 'load_projects' ? result.map(project => ({ ...project, creationCategory: '故事表达' })) : result;
    };
  }), '主题设定');
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/editAssetChapters.css', 'utf8') + fs.readFileSync('src/editTimelineSwitcher.css', 'utf8') });
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    const trigger = page.getByRole('combobox', { name: '切换章节时间线', exact: true });
    const menu = page.getByRole('listbox', { name: '章节时间线列表', exact: true });
    const sidebar = page.locator('.edit-chapter-list');
    const scrollbar = await sidebar.evaluate(element => ({ color: getComputedStyle(element).scrollbarColor, scheme: getComputedStyle(element).colorScheme }));
    assert.notEqual(scrollbar.color, 'auto');
    assert.equal(scrollbar.scheme, 'dark');
    await selectTimeline(page, 'chapter-timeline:c220');
    const current = '第 220 章 · 章节标题 220';
    await trigger.click();
    assert.equal(await menu.getByRole('option').count(), 241);
    assert.equal(await menu.getByRole('option', { selected: true }).innerText(), `${current}\n✓`);
    const within = async () => menu.evaluate(element => {
      const selected = element.querySelector('[aria-selected="true"]');
      const bounds = element.parentElement.getBoundingClientRect(), rect = selected.getBoundingClientRect();
      const viewport = element.getBoundingClientRect();
      const anchor = document.querySelector('[aria-label="切换章节时间线"]').getBoundingClientRect();
      return { height: bounds.height, top: bounds.top, bottom: bounds.bottom, left: bounds.left, right: bounds.right,
        viewportHeight: innerHeight, viewportWidth: innerWidth, visible: rect.top >= viewport.top && rect.bottom <= viewport.bottom, scrollTop: element.scrollTop,
        overflow: element.scrollWidth > element.clientWidth, anchored: Math.abs(bounds.bottom - (anchor.top - 6)) < 2 || Math.abs(bounds.top - (anchor.bottom + 6)) < 2 };
    });
    let bounds = await within();
    assert.ok(bounds.height <= 360 && bounds.top >= 8 && bounds.bottom <= bounds.viewportHeight - 8);
    assert.ok(bounds.visible && bounds.scrollTop > 0 && !bounds.overflow && bounds.anchored);
    const color = await menu.evaluate(element => getComputedStyle(element).scrollbarColor);
    assert.notEqual(color, 'auto');
    await menu.hover();
    await page.screenshot({ path: 'tmp/edit-timeline-switcher-dark.png' });
    // Navigation changes the active option without switching until Enter.
    await trigger.press('ArrowDown');
    assert.equal(await timelineValue(page), 'chapter-timeline:c220');
    await trigger.press('Enter');
    await menu.waitFor({ state: 'detached' });
    assert.equal(await timelineValue(page), 'chapter-timeline:c221');
    await trigger.press('ArrowUp');
    await trigger.press('Home');
    await trigger.press('Enter');
    assert.equal(await timelineValue(page), 'chapter-timeline:c1');
    await trigger.press('Enter');
    await trigger.press('End');
    await trigger.press('Enter');
    assert.equal(await timelineValue(page), 'legacy');
    await trigger.click();
    await trigger.press('Home');
    await trigger.press('Escape');
    assert.equal(await timelineValue(page), 'legacy');
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(await trigger.evaluate(element => element === document.activeElement), true);
    await trigger.click();
    await trigger.press('Tab');
    await menu.waitFor({ state: 'detached' });
    await trigger.click();
    await page.getByRole('navigation', { name: '素材目录' }).locator('[data-edit-asset-group="library"]').click();
    await menu.waitFor({ state: 'detached' });
    assert.equal(await timelineValue(page), 'legacy');
    // The open menu repositions on resize and still shows the current entry.
    await selectTimeline(page, 'chapter-timeline:c220');
    await trigger.click();
    for (const [width, height] of [[1280, 800], [920, 640]]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(80);
      bounds = await within();
      assert.ok(bounds.top >= 8 && bounds.bottom <= height - 8 && bounds.left >= 8 && bounds.right <= width - 8);
      assert.ok(bounds.visible && !bounds.overflow && bounds.anchored);
    }
    await page.screenshot({ path: 'tmp/edit-timeline-switcher-920.png' });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    assert.equal(await menu.evaluate(element => getComputedStyle(element).colorScheme), 'light');
    await page.screenshot({ path: 'tmp/edit-timeline-switcher-light.png' });
    await trigger.press('Escape');

    // Searches are independent and never change selection until a result is chosen.
    const chapterSidebar = page.getByRole('navigation', { name: '素材目录', exact: true });
    const sidebarSearch = chapterSidebar.getByRole('searchbox', { name: '搜索素材目录', exact: true });
    const chapterRows = chapterSidebar.locator('.edit-asset-tree-label').filter({ hasText: /^第/ });
    const originalSelection = await chapterSidebar.locator('[aria-current="true"]').getAttribute('title');
    await sidebarSearch.fill('第１８章');
    assert.equal(await chapterRows.count(), 1);
    assert.match(await chapterRows.innerText(), /第 18 章/);
    assert.equal(await timelineValue(page), 'chapter-timeline:c220');
    await trigger.click();
    const timelineSearch = page.getByRole('searchbox', { name: '搜索章节时间线', exact: true });
    assert.equal(await timelineSearch.inputValue(), '');
    assert.equal(await timelineSearch.evaluate(element => element === document.activeElement), true);
    await timelineSearch.fill(' ２２０ 标题 ');
    assert.equal(await menu.getByRole('option').count(), 1);
    assert.match(await menu.getByRole('option').innerText(), /220/);
    assert.equal(await sidebarSearch.inputValue(), '第１８章');
    await timelineSearch.fill('不存在的章节');
    assert.equal(await menu.getByRole('option').count(), 0);
    await menu.getByRole('status').filter({ hasText: '未找到相关章节' }).waitFor();
    await timelineSearch.press('Enter');
    assert.equal(await timelineValue(page), 'chapter-timeline:c220');
    await timelineSearch.press('Escape');
    assert.equal(await menu.getByRole('option').count(), 241);
    await timelineSearch.fill('第18章');
    await timelineSearch.press('Enter');
    assert.equal(await timelineValue(page), 'chapter-timeline:c18');
    assert.equal(await sidebarSearch.inputValue(), '第１８章');
    assert.equal(await chapterRows.count(), 1);
    await sidebarSearch.fill('不存在的章节');
    assert.equal(await chapterRows.count(), 0);
    await chapterSidebar.getByRole('status').filter({ hasText: '未找到相关分类或章节' }).waitFor();
    // Asset scope still points to the same row even when hidden by the query.
    await chapterSidebar.getByRole('button', { name: '清空搜索素材目录', exact: true }).click();
    assert.equal(await chapterRows.count(), 240);
    assert.equal(await chapterSidebar.locator('[aria-current="true"]').getAttribute('title'), originalSelection);
    assert.equal(await sidebarSearch.evaluate(element => element === document.activeElement), true);
    await sidebarSearch.fill(' １８ 标题 ');
    assert.ok(await chapterRows.count() > 0);
    await sidebarSearch.press('Escape');
    assert.equal(await chapterRows.count(), 240);

    await trigger.click();
    await timelineSearch.fill('时间线01');
    assert.equal(await menu.getByRole('option').count(), 1);
    await page.getByRole('button', { name: '清空搜索章节时间线', exact: true }).click();
    assert.equal(await menu.getByRole('option').count(), 241);
    // Scrolling only moves results; the search field stays in place.
    const searchTop = (await timelineSearch.boundingBox()).y;
    await menu.evaluate(element => { element.scrollTop = element.scrollHeight; });
    assert.equal((await timelineSearch.boundingBox()).y, searchTop);
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await timelineSearch.fill('第18章');
      await page.screenshot({ path: `tmp/edit-chapter-search-${theme}.png` });
      const searchBounds = await sidebarSearch.evaluate(element => {
        const header = element.closest('header');
        return { width: element.clientWidth, overflow: header.scrollWidth > header.clientWidth };
      });
      assert.ok(searchBounds.width >= 30);
      assert.equal(searchBounds.overflow, false);
    }
    await timelineSearch.press('Escape');
    await timelineSearch.press('Escape');
    assert.equal(await trigger.evaluate(element => element === document.activeElement), true);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
