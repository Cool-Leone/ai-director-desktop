import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { migrateFrameworkPromptTemplates } from '../src/frameworkPromptTemplates.ts';

const defaultContent = fs.readFileSync('src/default-framework-prompt.txt', 'utf8');
const legacy = [
  { id: 'framework', name: '基础默认 · 故事框架生成', content: '基础', defaultContent: '基础', builtIn: true, enabled: false },
  { id: 'framework-expanded-default', name: '扩展默认 · 框架生成', content: '扩展\r\n格式', defaultContent: '扩展\r\n格式', builtIn: true, scopeId: 'framework', enabled: false },
  { id: 'custom-story', name: '故事框架', content: '扩展\n格式', defaultContent: '扩展\n格式', builtIn: false, scopeId: 'framework', enabled: true },
  { id: 'custom-other', name: '悬疑故事', content: '用户的悬疑规则', builtIn: false, scopeId: 'framework', enabled: false },
];

test('new settings and legacy built-in selection use the sole framework default', () => {
  for (const [templates, activeId] of [[[], undefined], [legacy.slice(0, 2), 'framework-expanded-default']]) {
    const result = migrateFrameworkPromptTemplates(templates, activeId, defaultContent);
    assert.equal(result.templates.length, 1);
    assert.equal(result.templates[0].id, 'framework');
    assert.equal(result.templates[0].content, defaultContent);
    assert.notEqual(result.activeId, 'framework-expanded-default');
  }
});

test('the existing story template becomes the default while unrelated templates are preserved', () => {
  const result = migrateFrameworkPromptTemplates(legacy, 'custom-story', defaultContent);
  assert.equal(result.activeId, 'framework');
  assert.deepEqual(result.templates.map(item => item.id), ['custom-other', 'framework']);
  assert.deepEqual(result.templates[0], legacy[3]);
  assert.equal(result.templates[1].content, defaultContent);
});

test('migration preserves a customized story prompt and the selection of other custom templates', () => {
  const templates = legacy.map(item => item.id === 'custom-story' ? { ...item, content: '经过修改的创作规则' } : item);
  const result = migrateFrameworkPromptTemplates(templates, 'custom-other', defaultContent);
  assert.equal(result.activeId, 'custom-other');
  assert.equal(result.templates.find(item => item.id === 'framework').content, '经过修改的创作规则');
});

test('edited default survives reload; restoring it and new same-name custom templates survive subsequent reloads', () => {
  const first = migrateFrameworkPromptTemplates(legacy, 'custom-story', defaultContent);
  const edited = first.templates.map(item => item.id === 'framework' ? { ...item, content: '已保存的默认模板编辑' } : item);
  edited.push({ id: 'new-custom', name: '故事框架', content: '另一份自定义模板', scopeId: 'framework', builtIn: false });
  const reloaded = migrateFrameworkPromptTemplates(edited, 'new-custom', defaultContent);
  assert.equal(reloaded.templates.find(item => item.id === 'framework').content, '已保存的默认模板编辑');
  assert.equal(reloaded.templates.find(item => item.id === 'new-custom').content, '另一份自定义模板');
  assert.equal(reloaded.activeId, 'new-custom');
  const restored = reloaded.templates.map(item => item.id === 'framework' ? { ...item, content: defaultContent } : item);
  assert.equal(migrateFrameworkPromptTemplates(restored, 'framework', defaultContent).templates.find(item => item.id === 'framework').content, defaultContent);
});

test('updating the built-in prompt adopts its full new text without promoting another same-name custom template', () => {
  const templates = [
    { id: 'framework', name: '故事框架', content: '上一版默认内容', defaultContent: '上一版默认内容', builtIn: true, scopeId: 'framework', enabled: true },
    { id: 'new-custom', name: '故事框架', content: '同名的用户模板', scopeId: 'framework', builtIn: false, enabled: false },
  ];
  const result = migrateFrameworkPromptTemplates(templates, 'framework', defaultContent);
  assert.equal(result.templates.find(item => item.id === 'framework').content, defaultContent);
  assert.equal(result.templates.find(item => item.id === 'framework').defaultContent, defaultContent);
  assert.deepEqual(result.templates.find(item => item.id === 'new-custom'), templates[1]);
  const edited = templates.map(item => item.id === 'framework' ? { ...item, content: '用户修改的默认模板' } : item);
  const editedResult = migrateFrameworkPromptTemplates(edited, 'framework', defaultContent);
  assert.equal(editedResult.templates.find(item => item.id === 'framework').content, '用户修改的默认模板');
  assert.equal(editedResult.templates.find(item => item.id === 'framework').defaultContent, defaultContent);
});
