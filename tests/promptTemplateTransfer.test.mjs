import assert from 'node:assert/strict';
import test from 'node:test';
import { importPromptTemplates, parsePromptTemplates, promptScopeLabels, serializePromptTemplates } from '../src/promptTemplateTransfer.ts';

const custom = { id: 'custom-1', name: '我的故事', description: '创作说明', scopeId: 'framework', content: '中文\n提示词 {{变量}}', defaultContent: '', builtIn: false, enabled: true, contentSeparator: '\n\n', recordSeparator: '---', outputStart: '开始', outputEnd: '结束' };
const builtIn = { ...custom, id: 'framework', name: '故事框架', builtIn: true };

test('export contains selected custom templates and all output rules without local IDs or enablement', () => {
  const text = serializePromptTemplates([builtIn, custom, { ...custom, id: 'other' }], ['framework', 'custom-1']);
  const pack = JSON.parse(text);
  assert.equal(pack.templates.length, 1);
  assert.equal(pack.templates[0].content, custom.content);
  for (const field of ['contentSeparator', 'recordSeparator', 'outputStart', 'outputEnd']) assert.equal(pack.templates[0][field], custom[field]);
  for (const field of ['id', 'builtIn', 'enabled', 'defaultContent']) assert.equal(field in pack.templates[0], false);
  assert.throws(() => serializePromptTemplates([builtIn], ['framework']), /至少选择/);
});

test('import creates disabled custom templates, preserves contents and suffixes names within each scope', () => {
  const text = serializePromptTemplates([custom, { ...custom, id: 'second' }, { ...custom, id: 'third', scopeId: 'outline-single' }], ['custom-1', 'second', 'third']);
  let sequence = 0;
  const imported = importPromptTemplates(text, [builtIn, custom], () => `new-${++sequence}`);
  assert.deepEqual(imported.map(item => item.name), ['我的故事（2）', '我的故事（3）', '我的故事']);
  assert.equal(new Set(imported.map(item => item.id)).size, 3);
  assert.ok(imported.every(item => !item.enabled && !item.builtIn && item.defaultContent === item.content));
  assert.equal(imported[0].outputEnd, '结束');
  assert.equal(imported[2].scopeId, 'outline-single');
});

test('malformed files are rejected atomically; BOM and all supported categories round trip', () => {
  const valid = JSON.parse(serializePromptTemplates([custom], ['custom-1']));
  assert.throws(() => parsePromptTemplates('not json'), /有效的 JSON/);
  assert.throws(() => parsePromptTemplates(JSON.stringify({ ...valid, version: 2 })), /格式或版本/);
  assert.throws(() => parsePromptTemplates(JSON.stringify({ ...valid, templates: [...valid.templates, { name: 'bad', scopeId: '__proto__', content: 'bad' }] })), /无效/);
  assert.throws(() => parsePromptTemplates(JSON.stringify({ ...valid, templates: [{ ...valid.templates[0], outputStart: 42 }] })), /输出规则/);
  assert.throws(() => parsePromptTemplates('x'.repeat(5 * 1024 * 1024 + 1)), /5 MB/);
  assert.equal(parsePromptTemplates('\uFEFF' + JSON.stringify(valid))[0].content, custom.content);
  const scopes = ['chat', 'framework', 'outline', 'outline-single', 'chapter-content', 'chapter-script', 'visual-assets', 'storyboard', 'storyboard-h3'];
  const templates = scopes.map(scopeId => ({ ...custom, id: scopeId, scopeId }));
  assert.deepEqual(parsePromptTemplates(serializePromptTemplates(templates, scopes)).map(item => item.scopeId), scopes);
  assert.equal(promptScopeLabels.storyboard, '原分镜');
  assert.equal(promptScopeLabels['storyboard-h3'], '新分镜');
  for (const retired of ['storyboard-s3', 'storyboard-30s']) {
    assert.throws(() => serializePromptTemplates([{ ...custom, id: retired, scopeId: retired }], [retired]), /用途无效/);
  }
});
