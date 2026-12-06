import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('theme editor hotspot dialog generates only on request and protects existing text', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent = { creationCategory: '故事表达', workName: '随意项目名', storyTheme: { coreIdea: '原有主题', guide: '保留指导', genre: '现实', chapterCount: 3, minChapterContentWordCount: 1000, maxChapterContentWordCount: 2000 }, outline: [] };
    const original = fixtureInvoke;
    window.themeBatch = 0;
    window.fixtureInvoke = async (command, args) => {
      if (command === 'load_projects') return [{ id: 'project', name: '随意项目名', creationCategory: '故事表达', ratio: '16:9', resolution: '1920 × 1080', path: 'fixture', state: '制作中', createdAt: '2026-10-26', updatedAt: '2026-10-26', format: '', duration: '', color: 'blue' }];
      if (command === 'fetch_hot_topics') { fixtureCalls.push({ command }); if (window.failHot) throw Error('热点不可用'); return { sources: [{ name: '热榜', url: 'https://example.com/hot' }], fetchedAt: '2026-11-24T08:00:00Z', topics: [1,2,3].map(rank => ({ rank, title: `热点${rank}`, source: '热榜', url: `https://example.com/${rank}` })) }; }
      if (command === 'chat_with_model' || command === 'run_logged_ai_generation' && args.command === 'chat_with_model') { fixtureCalls.push({ command, args }); window.themeBatch++; return JSON.stringify([1,2,3].map(i => ({ title: `主题${window.themeBatch}-${i}`, pitch: `简介${i}`, genre: '现实', hook: '悬念', trend: `热点${i}` }))); }
      return original(command, args);
    };
  }), '主题设定');
  try {
    const trigger = page.getByRole('button', { name: 'AI 生成主题', exact: true });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'AI 生成主题' });
    assert.equal(await page.evaluate(() => fixtureCalls.filter(c => c.command === 'fetch_hot_topics').length), 0);
    await dialog.getByRole('button', { name: '根据热点生成' }).click();
    await dialog.getByRole('option', { name: /主题1-1/ }).waitFor();
    assert.equal(await dialog.getByRole('option').count(), 3);
    await dialog.getByRole('button', { name: '换一批' }).click();
    await dialog.getByRole('option', { name: /主题2-1/ }).click();
    await dialog.getByRole('button', { name: '使用这个主题' }).click();
    await dialog.getByText('替换现有主题？').waitFor();
    assert.equal(await page.locator('#story-core-idea').inputValue(), '原有主题');
    await dialog.getByRole('button', { name: '保留原内容' }).click();
    assert.equal(await page.locator('#story-core-idea').inputValue(), '原有主题');
    await dialog.getByRole('button', { name: '使用这个主题' }).click();
    await dialog.getByRole('button', { name: '确认替换' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#story-core-idea').inputValue(), '主题2-1：简介1');
    assert.equal(await page.locator('#story-guide').inputValue(), '保留指导');
    await page.waitForFunction(() => fixtureContent.storyTheme.coreIdea === '主题2-1：简介1');
    assert.equal(await page.evaluate(() => fixtureContent.storyTheme.chapterCount), 3);
    await trigger.click();
    await page.evaluate(() => { window.failHot = true; });
    await dialog.getByRole('button', { name: '换一批' }).click();
    await dialog.getByRole('alert').filter({ hasText: '实时热点暂时无法获取' }).waitFor();
    assert.equal(await dialog.getByRole('option').count(), 3);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
