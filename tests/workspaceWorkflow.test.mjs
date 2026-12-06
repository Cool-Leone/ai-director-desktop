import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWorkspaceContext, getScriptWorkflowStageIndex, parseWorkspaceWorkflowCommand } from '../src/workspaceWorkflow.ts';

test('advances past the outline stage when all chapter descriptions are complete', () => {
  assert.equal(getScriptWorkflowStageIndex({
    hasTheme: true,
    hasFramework: true,
    hasChapterOutline: false,
    isLearningAndReplication: false,
    chapters: [{ description: '第一章大纲' }, { description: '第二章大纲' }],
  }), 3);
});

test('keeps the outline stage active while a chapter description is missing', () => {
  assert.equal(getScriptWorkflowStageIndex({
    hasTheme: true,
    hasFramework: true,
    hasChapterOutline: false,
    isLearningAndReplication: false,
    chapters: [{ description: '第一章大纲' }, { description: '' }],
  }), 2);
});

test('recognizes read-only inspection and navigation intents', () => {
  assert.deepEqual(parseWorkspaceWorkflowCommand('检查当前项目还缺什么'), { type: 'inspect' });
  assert.deepEqual(parseWorkspaceWorkflowCommand('跳到第 3 章'), { type: 'navigate', workspace: 'script', chapterNumber: 3 });
  assert.deepEqual(parseWorkspaceWorkflowCommand('打开素材库'), { type: 'navigate', workspace: 'generate' });
});

test('recognizes generation commands and defaults full draft to preserving existing content', () => {
  assert.deepEqual(parseWorkspaceWorkflowCommand('帮我生成完整初稿'), { type: 'full-draft', mode: 'preserve' });
  assert.deepEqual(parseWorkspaceWorkflowCommand('覆盖重做完整初稿'), { type: 'full-draft', mode: 'overwrite' });
  assert.deepEqual(parseWorkspaceWorkflowCommand('生成第 2 章正文'), { type: 'chapter-body', chapterNumber: 2 });
  assert.deepEqual(parseWorkspaceWorkflowCommand('补全本章影视脚本'), { type: 'chapter-script', chapterNumber: undefined });
  assert.equal(parseWorkspaceWorkflowCommand('请分析这张图片'), null);
});

test('builds a compact context with missing-work indicators and selected chapter text', () => {
  const context = buildWorkspaceContext({
    projectName: '演示项目', category: '故事表达', workspace: '剧本', workName: '雨夜', coreIdea: '一场交易', genre: '悬疑',
    chapterCount: 2, selectedChapterIndex: 0,
    chapters: [{ title: '相遇', description: '雨夜相遇', content: '正文', script: '', visualPrompt: '' }],
  });
  assert.match(context, /第1章《相遇》，缺少：脚本、分镜提示词/);
  assert.match(context, /当前章大纲：雨夜相遇/);
  assert.match(context, /当前章正文：正文/);
});
