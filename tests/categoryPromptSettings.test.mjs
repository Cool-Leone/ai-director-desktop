import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultLearningVideoPrompt } from '../src/learningVideoPrompt.ts';
import { blankCategoryPrompts, getCategoryPrompts, resolveCategoryPrompt, storeCategoryPrompts, switchPromptCategory } from '../src/categoryPromptSettings.ts';

const scopes = ['chat', 'framework', 'outline', 'outline-single', 'chapter-content', 'chapter-script', 'visual-assets', 'storyboard'];
const defaults = scopes.map(id => ({ id, scopeId: id, name: id, content: `故事默认:${id}`, defaultContent: `故事默认:${id}`, enabled: true, builtIn: true }));
const legacy = () => ({ theme: '深色', promptTemplates: [...defaults, { ...defaults[1], id: 'custom-story', content: '保留用户模板', builtIn: false }], activePromptTemplateIds: Object.fromEntries(scopes.map(id => [id, id])) });

test('existing settings remain the 故事表达提示词库 and 仿古创新 only seeds its video analysis template', () => {
  const settings = legacy();
  assert.deepEqual(getCategoryPrompts(settings, '故事表达', defaults).promptTemplates, settings.promptTemplates);
  const bank = getCategoryPrompts(settings, '仿古创新', defaults);
  assert.equal(bank.promptTemplates.length, scopes.length);
  assert.ok(bank.promptTemplates.filter(template => template.scopeId !== 'framework').every(template => template.content === '' && template.defaultContent === ''));
  for (const scope of scopes.filter(scope => scope !== 'framework')) assert.equal(resolveCategoryPrompt(settings, '仿古创新', scope, defaults), undefined);
  assert.equal(resolveCategoryPrompt(settings, '仿古创新', 'framework', defaults).content, defaultLearningVideoPrompt);
  assert.equal(settings.categoryPromptSettings, undefined);
});

test('switching categories preserves unsaved text, custom templates, enabled selections and other settings', () => {
  let draft = switchPromptCategory(legacy(), '故事表达', '仿古创新', defaults);
  assert.ok(draft.promptTemplates.filter(item => item.scopeId !== 'framework').every(item => item.content === ''));
  draft = { ...draft, promptTemplates: [...draft.promptTemplates.map(item => item.scopeId === 'framework' ? { ...item, enabled: false } : item), { ...defaults[1], id: 'custom-antique', content: '复刻策略', builtIn: false }], activePromptTemplateIds: { ...draft.activePromptTemplateIds, framework: 'custom-antique' }, theme: '浅色' };
  draft = { ...draft, promptTemplates: draft.promptTemplates.map(item => item.id === 'chapter-content' ? { ...item, content: '创新再创作' } : item) };
  draft = switchPromptCategory(draft, '仿古创新', '故事表达', defaults);
  assert.equal(draft.promptTemplates.find(item => item.id === 'custom-story').content, '保留用户模板');
  assert.equal(draft.theme, '浅色');
  draft = switchPromptCategory(draft, '故事表达', '仿古创新', defaults);
  assert.equal(draft.activePromptTemplateIds.framework, 'custom-antique');
  assert.equal(draft.promptTemplates.find(item => item.id === 'custom-antique').content, '复刻策略');
  assert.equal(resolveCategoryPrompt(draft, '仿古创新', 'chapter-content', defaults).content, '创新再创作');
});

test('Apply/Save from 仿古创新 preserves 故事表达提示词库 and resolves correct prompts after reload', () => {
  let draft = switchPromptCategory(legacy(), '故事表达', '仿古创新', defaults);
  draft = { ...draft, promptTemplates: draft.promptTemplates.map(item => ({ ...item, content: `复刻:${item.scopeId}`, outputEnd: '完成' })) };
  const saved = storeCategoryPrompts(draft, '仿古创新');
  const reloaded = JSON.parse(JSON.stringify(saved));
  assert.deepEqual(reloaded.promptTemplates, legacy().promptTemplates);
  assert.equal(reloaded.categoryPromptSettings['故事表达'], undefined);
  for (const scope of scopes) {
    assert.equal(resolveCategoryPrompt(reloaded, '仿古创新', scope, defaults).content, `复刻:${scope}`);
    assert.equal(resolveCategoryPrompt(reloaded, '故事表达', scope, defaults).content, `故事默认:${scope}`);
  }
  assert.equal(draft.promptTemplates[0].content, '复刻:chat');
  assert.deepEqual(storeCategoryPrompts(draft, '仿古创新'), saved);
});

test('legacy blank learning analysis is seeded without falling back to story rules', () => {
  const settings = { ...legacy(), categoryPromptSettings: { 仿古创新: blankCategoryPrompts(defaults) } };
  assert.equal(resolveCategoryPrompt(settings, '仿古创新', 'framework', defaults).content, defaultLearningVideoPrompt);
  const updated = { ...settings, categoryPromptSettings: { 仿古创新: { ...settings.categoryPromptSettings.仿古创新, promptTemplates: settings.categoryPromptSettings.仿古创新.promptTemplates.map(item => ({ ...item, content: '   ' })) } } };
  assert.equal(resolveCategoryPrompt(updated, '仿古创新', 'framework', defaults), undefined);
});

test('learning video label, restore default and saved edits leave story prompts untouched', () => {
  const original = legacy();
  const snapshot = JSON.stringify(original);
  let draft = switchPromptCategory(original, '故事表达', '仿古创新', defaults);
  const analysis = draft.promptTemplates.find(item => item.id === 'framework');
  assert.equal(analysis.name, '分析视频');
  assert.equal(analysis.defaultContent, defaultLearningVideoPrompt);
  draft = { ...draft, promptTemplates: draft.promptTemplates.map(item => item.id === 'framework' ? { ...item, content: '只分析构图' } : item) };
  const saved = storeCategoryPrompts(draft, '仿古创新');
  assert.deepEqual(saved.promptTemplates, original.promptTemplates);
  assert.deepEqual(saved.activePromptTemplateIds, original.activePromptTemplateIds);
  assert.equal(resolveCategoryPrompt(saved, '仿古创新', 'framework', defaults).content, '只分析构图');
  assert.equal(resolveCategoryPrompt(saved, '故事表达', 'framework', defaults).content, '故事默认:framework');
  draft = switchPromptCategory(saved, '故事表达', '仿古创新', defaults);
  draft = { ...draft, promptTemplates: draft.promptTemplates.map(item => item.id === 'framework' ? { ...item, content: item.defaultContent } : item) };
  assert.equal(resolveCategoryPrompt(storeCategoryPrompts(draft, '仿古创新'), '仿古创新', 'framework', defaults).content, defaultLearningVideoPrompt);
  assert.equal(JSON.stringify(original), snapshot);
});

test('migration preserves existing learning custom content, selections and deliberate empty content', () => {
  const bank = blankCategoryPrompts(defaults);
  bank.promptTemplates.push({ ...defaults[1], id: 'custom-learning', name: '自定义分析', builtIn: false, content: '我的分析规则' });
  bank.activePromptTemplateIds.framework = 'custom-learning';
  const settings = { ...legacy(), categoryPromptSettings: { 仿古创新: bank } };
  assert.equal(resolveCategoryPrompt(settings, '仿古创新', 'framework', defaults).content, '我的分析规则');
  const edited = getCategoryPrompts(settings, '仿古创新', defaults);
  edited.promptTemplates = edited.promptTemplates.filter(item => item.id !== 'custom-learning').map(item => item.id === 'framework' ? { ...item, content: '' } : item);
  edited.activePromptTemplateIds.framework = 'framework';
  assert.equal(resolveCategoryPrompt({ ...settings, categoryPromptSettings: { 仿古创新: edited } }, '仿古创新', 'framework', defaults), undefined);
});


