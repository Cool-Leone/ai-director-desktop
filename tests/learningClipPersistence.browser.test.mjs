import test from 'node:test';
import assert from 'node:assert/strict';
import { learningFixture, importReference, extractClips, seekLearningTime , recutSecondShot , prepareDraft, loadSavedDraft } from './learningClips.browser.fixture.mjs';

const ranges = video => video.draftShots?.map(shot => [shot.start, shot.end]);
const reopenProject = async page => {
  await page.getByRole('button', { name: '返回项目', exact: true }).click();
  await page.locator('.project-card').first().dblclick();
  await page.getByRole('region', { name: '视频学习与复刻' }).waitFor();
};

test('saves each video draft through video, workflow and project switches', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture();
  try {
    await importReference(page);
    await prepareDraft(page);
    await page.waitForFunction(() => fixtureContent.mediaLibrary.learningReferenceVideo.draftShots?.length === 3);
    await seekLearningTime(page,1.5);
    await recutSecondShot(page,1.25);
    await seekLearningTime(page,2.5);
    await page.getByRole('button', { name: '合并镜头3与上一镜', exact: true }).click();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.learningReferenceVideo.draftShots?.length === 2);
    const firstRanges = [[0, 1.25], [1.25, 3]];
    assert.deepEqual(ranges(await page.evaluate(() => fixtureContent.mediaLibrary.learningReferenceVideo)), firstRanges);

    await page.evaluate(() => {
      fixtureSelected = 'C:/source/second.mp4';
      fixtureRanges = [{ index: 1, start: 0, end: 1.5 }, { index: 2, start: 1.5, end: 3 }];
    });
    await page.getByRole('button', { name: '导入视频', exact: true }).click();
    await page.getByRole('button', { name: '选择视频 second.mp4', exact: true }).waitFor();
    assert.equal(await page.locator('.learning-timeline-segment').count(), 0);
    await prepareDraft(page);
    await page.waitForFunction(() => fixtureContent.mediaLibrary.learningReferenceVideo.draftShots?.length === 2);
    await page.getByRole('button', { name: '选择视频 reference.mp4', exact: true }).click();
    await page.getByRole('button', { name: '生成全部片段', exact: true }).waitFor();
    assert.equal(await page.locator('.learning-timeline-segment').count(), 2);
    assert.match(await page.locator('.learning-current-shot header').innerText(), /1\.25 秒/);

    const workflow = page.getByRole('navigation', { name: '创作阶段' });
    await workflow.getByRole('button', { name: '原分镜', exact: true }).click();
    await workflow.getByRole('button', { name: '主题', exact: true }).click();
    assert.equal(await page.locator('.learning-timeline-segment').count(), 2);
    assert.equal(await page.getByRole('button', { name: '生成全部片段', exact: true }).isEnabled(), true);
    await reopenProject(page);
    assert.equal(await page.locator('.learning-timeline-segment').count(), 2);
    const saved = await page.evaluate(() => fixtureContent.mediaLibrary.learningReferenceVideos);
    assert.deepEqual(saved.map(ranges), [firstRanges, [[0, 1.5], [1.5, 3]]]);

    await page.getByRole('button', { name: '选择视频 second.mp4', exact: true }).click();
    assert.match(await page.locator('.learning-current-shot header').innerText(), /1\.50 秒/);
    await page.getByRole('button', { name: '生成全部片段', exact: true }).click();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.learningReferenceVideo.clips?.length === 2 && !fixtureContent.mediaLibrary.learningReferenceVideo.draftShots);
    await reopenProject(page);
    assert.equal(await page.locator('.learning-timeline-segment').count(), 2);
    assert.match(await page.locator('.learning-shot-toolbar small').innerText(), /已生成 2/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('preserves failed render drafts and an explicitly empty draft without restoring old clips', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture();
  try {
    await importReference(page);
    await extractClips(page);
    await seekLearningTime(page,1.5);
    await recutSecondShot(page,1.4);
    await page.evaluate(() => { fixtureRenderFail = true; });
    await page.getByRole('button', { name: '生成全部片段', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '测试切割失败' }).waitFor();
    await reopenProject(page);
    const saved = await page.evaluate(() => fixtureContent.mediaLibrary.learningReferenceVideo);
    assert.deepEqual(ranges(saved), [[0, 1.4], [1.4, 2], [2, 3]]);
    assert.deepEqual(saved.clips.map(clip => [clip.start, clip.end]), [[0, 1], [1, 2], [2, 3]]);
    assert.equal(await page.getByRole('button', { name: '生成全部片段', exact: true }).isEnabled(), true);
    await loadSavedDraft(page,[]);
    await page.waitForFunction(() => fixtureContent.mediaLibrary.learningReferenceVideo.draftShots?.length === 0);
    await reopenProject(page);
    assert.equal(await page.locator('.learning-timeline-segment').count(), 0);
    assert.match(await page.locator('.learning-shot-toolbar small').innerText(), /待生成 0/);
    assert.equal(await page.getByRole('button', { name: '分析视频', exact: true }).isEnabled(), true);
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.learningReferenceVideo.clips.length), 3);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
