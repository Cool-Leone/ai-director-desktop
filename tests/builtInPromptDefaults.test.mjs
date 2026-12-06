import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { applyBuiltInPromptDefaults, mergeBuiltInPromptBank, migrateChapterContentTemplate, setBuiltInPromptDefaults } from '../src/builtInPromptDefaults.ts';
import { getCategoryPrompts, switchPromptCategory, storeCategoryPrompts } from '../src/categoryPromptSettings.ts';

const base = ['chat', 'framework'].map(id => ({ id, scopeId: id, name: id, description: '', content: `原始:${id}`, defaultContent: `原始:${id}`, enabled: true, builtIn: true }));
const initial = () => ({ promptTemplates: structuredClone(base), activePromptTemplateIds: { chat: 'chat', framework: 'framework' } });
const prompt = (id, content, extra = {}) => ({ ...base[0], id, content, defaultContent: content, ...extra });
const defaults = (story = [], learning = []) => ({ version: 1, categories: { 故事表达: story, 仿古创新: learning } });
const defaultsJson = JSON.parse(fs.readFileSync('src/builtInPromptDefaults.json', 'utf8'));
test.afterEach(() => setBuiltInPromptDefaults(defaults()));

test('the full-auto chapter prompt asks for plain prose without a JSON protocol', () => {
  const published = defaultsJson.categories['故事表达'].find(item => item.id === 'custom-prompt-1794463587216');
  assert.ok(published.content.includes('只输出正文本身'));
  assert.ok(!published.content.includes('唯一返回结构示例'));
  assert.ok(!published.content.includes('正文与摘要返回协议'));
});

test('chapter template migration is a no-op and manual edits are preserved', () => {
  const published = { ...defaultsJson.categories['故事表达'].find(item => item.id === 'custom-prompt-1794463587216') };
  setBuiltInPromptDefaults(defaults([published]));
  const legacy = { ...published, content: '我的创作要求。', defaultContent: '旧默认' };
  assert.equal(migrateChapterContentTemplate(legacy).content, legacy.content);
  assert.equal(migrateChapterContentTemplate({ ...legacy, id: 'other' }).content, legacy.content);
  const merged = mergeBuiltInPromptBank([legacy], [published])[0];
  assert.equal(merged.content, legacy.content);
  assert.equal(merged.defaultContent, published.content);
});

test('published defaults become content and restore targets independently for each category', () => {
  setBuiltInPromptDefaults(defaults([prompt('chat', '新版小说对话')], [prompt('chat', '新版学习对话')]));
  const story = applyBuiltInPromptDefaults('故事表达', base);
  assert.equal(story[0].content, '新版小说对话');
  assert.equal(story[0].defaultContent, '新版小说对话');
  assert.equal(base[0].content, '原始:chat');
  const settings = initial();
  assert.equal(getCategoryPrompts(settings, '故事表达', base).promptTemplates[0].content, '新版小说对话');
  assert.equal(getCategoryPrompts(settings, '仿古创新', base).promptTemplates[0].content, '新版学习对话');
});

test('the infinite canvas category keeps its chat prompt without enabling story prompts', () => {
  const canvasPrompts = defaultsJson.categories['无限画布'];
  setBuiltInPromptDefaults({ version: 1, categories: { ...defaults().categories, 无限画布: canvasPrompts } });
  const bank = getCategoryPrompts(initial(), '无限画布', base);
  assert.equal(bank.promptTemplates.find(item => item.scopeId === 'chat').content, canvasPrompts.find(item => item.scopeId === 'chat').content);
  assert.ok(!bank.promptTemplates.find(item => item.scopeId === 'framework').content);
});

test('upgrades retain local edits, deliberate blanks, enablement and selections', () => {
  setBuiltInPromptDefaults(defaults([prompt('chat', '发布默认')]));
  for (const content of ['本机修改', '']) {
    const settings = initial();
    settings.promptTemplates[0].content = content;
    const bank = getCategoryPrompts(settings, '故事表达', base);
    assert.equal(bank.promptTemplates[0].content, content);
    assert.equal(bank.promptTemplates[0].defaultContent, '发布默认');
    assert.deepEqual(bank.activePromptTemplateIds, settings.activePromptTemplateIds);
  }
  const latest = applyBuiltInPromptDefaults('故事表达', base);
  const existing = [{ ...base[0], content: '自定义', enabled: false }];
  assert.equal(mergeBuiltInPromptBank(existing, latest)[0].enabled, false);
});

test('a new built-in template ships its output settings and never leaks to another category', () => {
  const custom = prompt('custom-prompt-new', '自定义内置', { outputStart: '开始', outputEnd: '结束', recordSeparator: '---', contentSeparator: '###' });
  setBuiltInPromptDefaults(defaults([custom]));
  const fresh = applyBuiltInPromptDefaults('故事表达', base);
  assert.equal(fresh.find(item => item.id === custom.id).outputEnd, '结束');
  assert.equal(fresh.find(item => item.id === 'chat').enabled, false);
  assert.equal(fresh.find(item => item.id === custom.id).enabled, true);
  const other = getCategoryPrompts(initial(), '仿古创新', base);
  assert.ok(!other.promptTemplates.some(item => item.id === custom.id));
  const stored = initial();
  stored.promptTemplates.push({ ...custom, builtIn: false, content: '本机继续编辑' });
  stored.activePromptTemplateIds.chat = custom.id;
  const bank = getCategoryPrompts(stored, '故事表达', base);
  assert.equal(bank.promptTemplates.filter(item => item.id === custom.id).length, 1);
  assert.equal(bank.promptTemplates.find(item => item.id === custom.id).content, '本机继续编辑');
  assert.equal(bank.promptTemplates.find(item => item.id === custom.id).builtIn, true);
  assert.equal(bank.activePromptTemplateIds.chat, custom.id);
});

test('learning upgrades preserve edited analysis and explicitly saved empty defaults', () => {
  let draft = switchPromptCategory(initial(), '故事表达', '仿古创新', base);
  draft.promptTemplates = draft.promptTemplates.map(item => item.id === 'framework' ? { ...item, content: '仅学习镜头' } : item);
  const saved = storeCategoryPrompts(draft, '仿古创新');
  setBuiltInPromptDefaults(defaults([], [{ ...base[1], content: '', defaultContent: '' }]));
  const edited = getCategoryPrompts(saved, '仿古创新', base).promptTemplates.find(item => item.id === 'framework');
  assert.equal(edited.content, '仅学习镜头');
  assert.equal(edited.defaultContent, '');
  const fresh = getCategoryPrompts(initial(), '仿古创新', base).promptTemplates.find(item => item.id === 'framework');
  assert.equal(fresh.content, '');
  assert.equal(fresh.defaultContent, '');
  const roundTrip = getCategoryPrompts({ ...initial(), categoryPromptSettings: { 仿古创新: { promptTemplates: [fresh], activePromptTemplateIds: { framework: 'framework' } } } }, '仿古创新', base);
  assert.equal(roundTrip.promptTemplates.find(item => item.id === 'framework').content, '');
});

test('saving defaults and switching categories retains the rest of an unsaved settings draft', () => {
  let draft = { ...initial(), theme: '浅色' };
  draft.promptTemplates[1].content = '未保存的小说框架';
  draft = switchPromptCategory(draft, '故事表达', '仿古创新', base);
  draft.promptTemplates[0].content = '学习对话';
  setBuiltInPromptDefaults(defaults([], [prompt('chat', '学习对话')]));
  draft = switchPromptCategory(draft, '仿古创新', '故事表达', base);
  assert.equal(draft.theme, '浅色');
  assert.equal(draft.promptTemplates[1].content, '未保存的小说框架');
  draft = switchPromptCategory(draft, '故事表达', '仿古创新', base);
  assert.equal(draft.promptTemplates[0].defaultContent, '学习对话');
});
