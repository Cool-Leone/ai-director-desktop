import assert from 'node:assert/strict';
import test from 'node:test';
import { storyboardActivePromptVariant, storyboardVariantPrompt, updateStoryboardVariantPrompt, resetStoryboardVariantPrompt, storyboardShotsForVariant, storyboardVariantUserPrompt, cleanStoryboardVariantReply, migrateStoryboardShotVariants, migrateStoryboardChapterVariants, migrateStoryboardTaskVariant } from '../src/storyboardPromptVariants.ts';
import { storyboardImageContinuity } from '../src/storyboardImageRequest.ts';

test('only 原分镜 and 新分镜 remain; a missing 新分镜 inherits the original text', () => {
  const shot = { id: 'shot', prompt: '原分镜', imageAssetIds: ['image'], referenceAssetIds: ['ref'] };
  assert.equal(storyboardActivePromptVariant(), 'original');
  assert.equal(storyboardActivePromptVariant({ shots: [shot] }), 'original');
  assert.equal(storyboardVariantPrompt(shot, 'original'), '原分镜');
  assert.equal(storyboardVariantPrompt(shot, 'modified'), '原分镜');
  assert.equal(storyboardShotsForVariant({ shots: [shot], promptVariant: 'modified' })[0].prompt, '原分镜');
  let updated = updateStoryboardVariantPrompt(shot, 'modified', '新分镜内容');
  updated = updateStoryboardVariantPrompt(updated, 'original', '编辑原分镜');
  assert.equal(updated.prompt, '原分镜');
  assert.deepEqual(updated.promptVariants, { modified: '新分镜内容' });
  assert.equal(shot.prompt, '原分镜');
  assert.deepEqual(updated.imageAssetIds, ['image']);
  assert.deepEqual(updated.referenceAssetIds, ['ref']);
});

test('新分镜 keeps its own text, falls back to the live original and resets back to it', () => {
  const original = { id: 'one', prompt: '原稿', referenceAssetIds: ['ref'] };
  let shot = updateStoryboardVariantPrompt(original, 'modified', '新稿A');
  assert.equal(storyboardActivePromptVariant({ shots: [shot], promptVariant: 'modified' }), 'modified');
  assert.equal(storyboardVariantPrompt(shot, 'modified'), '新稿A');
  shot = updateStoryboardVariantPrompt(shot, 'modified', '');
  assert.equal(storyboardVariantPrompt(shot, 'modified'), '', 'an explicitly cleared 新分镜 stays independent');
  shot = updateStoryboardVariantPrompt(shot, 'modified', '新稿B');
  const reloaded = JSON.parse(JSON.stringify(shot));
  assert.equal(storyboardVariantPrompt(reloaded, 'modified'), '新稿B');
  shot = resetStoryboardVariantPrompt(reloaded, 'modified');
  assert.equal(storyboardVariantPrompt(shot, 'modified'), '原稿', 'resetting restores live inheritance from 原分镜');
  assert.equal(shot.prompt, '原稿');
  assert.deepEqual(shot.referenceAssetIds, ['ref']);
  assert.deepEqual(original.promptVariants, undefined);
});

test('active text is used for continuity without mutating stored versions or shot identities', () => {
  const chapter = { promptVariant: 'modified', shots: [{ id: 'one', prompt: '原镜一', promptVariants: { modified: '新镜一' } }, { id: 'two', prompt: '原镜二', parentShotId: 'one', shotNumber: '01a' }] };
  const shots = storyboardShotsForVariant(chapter);
  assert.deepEqual(shots.map(shot => shot.prompt), ['新镜一', '原镜二']);
  assert.equal(storyboardImageContinuity(shots, 'two', []).prompt, '新镜一');
  assert.equal(shots[1].shotNumber, '01a');
  assert.equal(chapter.shots[0].prompt, '原镜一');
  const request = storyboardVariantUserPrompt('章节', '01a', chapter.shots[1]);
  assert.ok(request.includes('原镜二') && request.includes('01a'));
  assert.ok(request.endsWith('【原分镜提示词，唯一改写来源】\n原镜二'));
  assert.equal(cleanStoryboardVariantReply('```text\n完整提示词\n```'), '完整提示词');
  assert.throws(() => cleanStoryboardVariantReply('  '), /未返回有效/);
});



test('新分镜 references include exactly two neighbors on each side in chapter order, including supplements', () => {
  const shots = Array.from({ length: 7 }, (_, index) => ({ id: `shot-${index}`, shotNumber: String(index + 1).padStart(2, '0'), prompt: `原稿-${index}`, promptVariants: { modified: `新稿-${index}` } }));
  shots[2].shotNumber = '02a';
  shots[2].parentShotId = shots[1].id;
  const before = JSON.stringify(shots);
  const request = storyboardVariantUserPrompt('章节', '04', shots[3], { shots });
  for (const index of [1, 2, 4, 5]) {
    assert.ok(request.includes(`原稿-${index}`));
    assert.ok(request.includes(`新稿-${index}`));
  }
  assert.ok(request.includes('【参考镜号：02a】'));
  assert.ok(request.indexOf('原稿-1') < request.indexOf('原稿-2'));
  assert.ok(request.indexOf('原稿-4') < request.indexOf('原稿-5'));
  assert.ok(!request.includes('原稿-0') && !request.includes('原稿-6'));
  assert.ok(!request.includes('新稿-3'), 'the shot itself is never listed as its own reference');
  assert.equal(request.split('原稿-3').length - 1, 1, 'the source appears once, as the only rewrite input');
  assert.ok(request.endsWith('【原分镜提示词，唯一改写来源】\n原稿-3'));
  assert.ok(request.includes('不要重复前镜已完成的动作') && request.includes('不要提前演出后镜事件'));
  assert.ok(!request.includes('衔接校对') && !request.includes('H3'), 'the retired review pass is gone');
  assert.equal(JSON.stringify(shots), before);
});

test('boundaries and a missing or empty 新分镜 are explicit, never inherited from source text', () => {
  const shots = [
    { id: 'a', prompt: '原稿甲' },
    { id: 'b', prompt: '原稿乙', promptVariants: { modified: '新稿乙' } },
    { id: 'c', prompt: '原稿丙', promptVariants: { modified: '  ' } },
  ];
  const first = storyboardVariantUserPrompt('章节', '01', shots[0], { shots });
  assert.ok(first.includes('（本章无前镜）'));
  assert.ok(first.includes('新分镜提示词（剧情参考以此为准）：\n新稿乙'));
  assert.ok(first.includes('新分镜提示词（剧情参考以此为准）：\n（空）'), 'a blank 新分镜 is shown as empty instead of silently falling back');
  const last = storyboardVariantUserPrompt('章节', '03', shots[2], { shots });
  assert.ok(last.includes('（本章无后镜）'));
  assert.ok(last.includes('【参考镜号：01】') && last.includes('【参考镜号：02】'));
  const single = storyboardVariantUserPrompt('章节', '01', shots[0], { shots: shots.slice(0, 1) });
  assert.ok(single.includes('（本章无前镜）') && single.includes('（本章无后镜）'));
  assert.ok(!single.includes('【参考镜号：'));
  assert.ok(!storyboardVariantUserPrompt('章节', '01', shots[0], { shots: shots.slice(1) }).includes('【参考镜号：'));
});

test('retired S3/H3/30s versions migrate into 新分镜 without losing text', () => {
  const untouched = { id: 'a', prompt: '原稿' };
  assert.equal(migrateStoryboardShotVariants(untouched), untouched, 'shots without versions are returned as-is');

  const kept = migrateStoryboardShotVariants({ id: 'b', prompt: '原稿', promptVariants: { modified: '手改新稿', h3: '旧H3', s3: '旧S3', '30s': '旧30s' } });
  assert.deepEqual(kept.promptVariants, { modified: '手改新稿' }, 'an existing 新分镜 wins over retired drafts');

  const promoted = migrateStoryboardShotVariants({ id: 'c', prompt: '原稿', promptVariants: { s3: '旧S3', h3: '旧H3', '30s': '旧30s' } });
  assert.deepEqual(promoted.promptVariants, { modified: '旧H3' }, 'H3 is promoted when no 新分镜 exists');

  const onlyThirty = migrateStoryboardShotVariants({ id: 'd', prompt: '原稿', promptVariants: { '30s': '旧30s' } });
  assert.deepEqual(onlyThirty.promptVariants, { modified: '旧30s' });

  const blankRetired = migrateStoryboardShotVariants({ id: 'e', prompt: '原稿', promptVariants: { h3: '   ' } });
  assert.deepEqual(blankRetired.promptVariants, {}, 'blank retired drafts never become 新分镜');

  assert.deepEqual(migrateStoryboardShotVariants({ id: 'f', prompt: '原稿', promptVariants: {} }).promptVariants, {});
});

test('chapter and web task prompt versions migrate to the two-version model', () => {
  const chapter = { sourcePrompt: '原', promptVariant: 's3', shots: [{ id: 'a', prompt: '原稿' }] };
  const migrated = migrateStoryboardChapterVariants(chapter);
  assert.equal(migrated.promptVariant, 'modified');
  assert.equal(chapter.promptVariant, 's3', 'the input chapter is not mutated');
  assert.equal(migrateStoryboardChapterVariants({ sourcePrompt: '原', shots: [] }).promptVariant, 'original');
  assert.equal(migrateStoryboardChapterVariants({ sourcePrompt: '原', shots: [], promptVariant: 'original' }).promptVariant, 'original');
  const stable = { sourcePrompt: '原', shots: [], promptVariant: 'original' };
  assert.equal(migrateStoryboardChapterVariants(stable), stable, 'unchanged chapters keep their identity');

  assert.deepEqual(migrateStoryboardTaskVariant({ id: 't', promptVariant: '30s' }), { id: 't', promptVariant: 'modified' });
  const task = { id: 't', promptVariant: 'modified' };
  assert.equal(migrateStoryboardTaskVariant(task), task);
});
