import assert from 'node:assert/strict';
import test from 'node:test';
import { runOutlineBatches, canResumeOutline, applyOutlineBatch, applyOutlineSummary } from '../src/outlineBatches.ts';
import { autoDraftPlan } from '../src/autoDraftPlan.ts';
import { switchCreationCategory } from '../src/creationCategories.ts';

function fixture(total) {
  let content = { creationCategory: '故事表达', framework: '完整框架', outline: [{ id: 'old', title: '旧章', description: '旧大纲', content: '旧正文' }] };
  const calls = [], saved = [];
  let failAt = '', mutateAt = '';
  const options = {
    input: { chapterCount: total, outlineContextKey: 'story-key', systemPrompt: '创作要求', coreIdea: '主题', frameworkSections: { coreSeed: '框架' }, config: {} },
    resume: false, read: () => content,
    save: async value => { content = structuredClone(value); saved.push(structuredClone(value)); return content; },
    snapshot: () => JSON.stringify(content), check: () => {}, progress: () => {},
    request: async (source, command, input) => {
      calls.push({ command, input: structuredClone(input) });
      if (source.startsWith(mutateAt || '!')) content.outline[0].description = '生成期间用户修改';
      if (source.startsWith(failAt || '!')) throw Error('模拟中断');
      return command === 'generate_outline_summary' ? { summary: ('摘要' + input.startChapter).repeat(400).slice(0, 900) }
        : { chapters: Array.from({ length: input.batchChapterCount }, (_, i) => ({ title: `第${input.batchStartChapter + i}章`, outline: `原始大纲${input.batchStartChapter + i}` })) };
    },
  };
  return { options, calls, saved, read: () => content, fail: value => failAt = value, mutate: value => mutateAt = value };
}

test('boundaries generate at most 50 chapters and summarize only when chapter 101 is needed', async () => {
  for (const count of [1, 50, 51, 100, 101, 150, 151, 200, 201, 221]) {
    const f = fixture(count);
    const result = await runOutlineBatches(f.options);
    const batches = f.calls.filter(call => call.command === 'generate_outline');
    const summaries = f.calls.filter(call => call.command === 'generate_outline_summary');
    assert.equal(result.outline.length, count);
    assert.equal(batches.length, Math.ceil(count / 50));
    assert.equal(summaries.length, Math.max(0, Math.ceil(count / 50) - 2));
    assert.equal(result.outline.at(-1).title, `第${count}章`);
    if (count <= 100) assert.equal(f.saved.every(item => item.outlineBatchState.summaries.length === 0), true);
    if (count > 100) assert.deepEqual(f.calls.slice(0, 3).map(call => call.command), ['generate_outline', 'generate_outline', 'generate_outline_summary']);
    for (const { input } of batches) {
      const completed = input.batchStartChapter - 1;
      assert.ok(input.batchChapterCount <= 50);
      assert.equal(input.previousChapterOutlines.length, completed ? 50 : 0);
      assert.deepEqual(input.previousOutlineSummaries.map(item => [item.startChapter, item.endChapter]), Array.from({ length: Math.max(0, completed / 50 - 1) }, (_, i) => [i * 50 + 1, i * 50 + 50]));
      if (completed) assert.equal(input.previousChapterOutlines[0].title, `第${completed - 49}章`);
      assert.equal(input.systemPrompt, '创作要求');
      assert.equal(input.coreIdea, '主题');
      assert.equal(input.frameworkSections.coreSeed, '框架');
    }
    for (const { input } of summaries) {
      assert.equal(input.chapters.length, 50);
      assert.equal(input.chapters[0].outline, `原始大纲${input.startChapter}`);
      assert.equal(input.chapters.at(-1).outline, `原始大纲${input.endChapter}`);
      assert.equal(input.previousOutlineSummaries, undefined, 'summaries use original outlines only');
    }
  }
});

test('first failure preserves the original; later failure resumes persisted chapters and independent summaries', async () => {
  const first = fixture(151);
  first.fail('第 1—50');
  await assert.rejects(runOutlineBatches(first.options), /模拟中断/);
  assert.equal(first.read().outline[0].content, '旧正文');
  const f = fixture(151);
  f.fail('第 151—151');
  await assert.rejects(runOutlineBatches(f.options), /模拟中断/);
  assert.equal(f.read().outline.length, 150);
  assert.equal(f.read().outlineBatchState.summaries.length, 2);
  assert.equal(canResumeOutline(f.read(), 'story-key', 151), true);
  assert.equal(autoDraftPlan(f.read(), 151, 'preserve').outline, 1);
  const before = f.calls.length;
  f.fail('');
  await runOutlineBatches({ ...f.options, resume: true });
  assert.deepEqual(f.calls.slice(before).map(call => call.command), ['generate_outline']);
  assert.equal(f.read().outline.length, 151);
});

test('an edited historical block refreshes only its own summary on resume', async () => {
  const f = fixture(151);
  f.fail('第 151—151');
  await assert.rejects(runOutlineBatches(f.options));
  const secondSummary = structuredClone(f.read().outlineBatchState.summaries[1]);
  f.read().outline[0].description = '用户修订原始事件';
  const before = f.calls.length;
  f.fail('');
  await runOutlineBatches({ ...f.options, resume: true });
  assert.deepEqual(f.calls.slice(before).map(call => call.command), ['generate_outline_summary', 'generate_outline']);
  assert.equal(f.calls[before].input.chapters[0].outline, '用户修订原始事件');
  assert.deepEqual(f.read().outlineBatchState.summaries[1], secondSummary);
});

test('rejects stale in-flight replies, incompatible resume inputs, wrong counts and invalid summaries', async () => {
  const f = fixture(101);
  f.mutate('第 51—100');
  await assert.rejects(runOutlineBatches(f.options), /已变更/);
  assert.equal(f.read().outline.length, 50);
  await assert.rejects(runOutlineBatches({ ...f.options, resume: true, input: { ...f.options.input, outlineContextKey: 'changed' } }), /无法继续/);
  assert.throws(() => applyOutlineBatch(f.read(), { batchStartChapter: 51, batchChapterCount: 50, chapterCount: 101, outlineContextKey: 'story-key' }, { chapters: [] }), /回复章数/);
  const g = fixture(101);
  g.fail('第 1—50 章独立');
  await assert.rejects(runOutlineBatches(g.options));
  const input = g.calls.at(-1).input;
  for (const length of [0, 799, 1001]) assert.throws(() => applyOutlineSummary(g.read(), input, { summary: '字'.repeat(length) }), /未保存摘要/);
  for (const length of [800, 1000]) assert.equal(applyOutlineSummary(g.read(), input, { summary: '字'.repeat(length) }).outlineBatchState.summaries.length, 1);
});

test('category switches preserve and isolate batch progress and summary caches', async () => {
  const f = fixture(101);
  await runOutlineBatches(f.options);
  const other = switchCreationCategory(f.read(), '仿古创新', '项目');
  assert.equal(other.outlineBatchState, undefined);
  assert.deepEqual(other.outline, []);
  const restored = switchCreationCategory(other, '故事表达', '项目');
  assert.deepEqual(restored.outlineBatchState, f.read().outlineBatchState);
});

test('a stop after the final saved batch resumes at content without regenerating outlines', async () => {
  const f = fixture(101);
  let stopped = false;
  await assert.rejects(runOutlineBatches({ ...f.options, progress: (_status, completed) => { if (completed === 101) stopped = true; }, check: () => { if (stopped) throw Error('已停止'); } }), /已停止/);
  assert.equal(f.read().outline.length, 101);
  const plan = autoDraftPlan(f.read(), 101, 'overwrite', { stage: 'outline', chapterIndex: 101 });
  assert.equal(plan.outline, 0);
  assert.equal(plan.bodies, 101);
});
