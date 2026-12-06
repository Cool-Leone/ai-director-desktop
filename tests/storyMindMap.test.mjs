import assert from 'node:assert/strict';
import test from 'node:test';
import { addMindMapNode, createStoryMindMap, deleteMindMapBranch, moveMindMapNode, normalizeStoryMindMap, STORY_STAGES } from '../src/storyMindMapModel.ts';
import { switchCreationCategory } from '../src/creationCategories.ts';

const opening = 'stage-opening', development = 'stage-development';
test('four fixed stages support event and subtree editing without changing the headings', () => {
  const original = createStoryMindMap().nodes;
  assert.deepEqual(original.map(node => node.text), ['开端', '发展', '高潮', '结束']);
  let nodes = addMindMapNode(original, opening, 'child', 'first');
  nodes = addMindMapNode(nodes, 'first', 'sibling', 'second');
  nodes = addMindMapNode(nodes, 'first', 'child', 'detail');
  assert.equal(original.length, 4);
  assert.equal(nodes.find(node => node.id === 'second').parentId, opening);
  for (const stage of STORY_STAGES) assert.equal(deleteMindMapBranch(nodes, stage.id), nodes);
  assert.deepEqual(deleteMindMapBranch(nodes, 'first').map(node => node.id), [...original.map(node => node.id), 'second']);
  assert.equal(addMindMapNode(nodes, opening, 'sibling', 'invalid'), nodes);
});

test('adding to a collapsed legacy event retains its descendants and opens it', () => {
  let nodes = addMindMapNode(createStoryMindMap().nodes, opening, 'child', 'first');
  nodes = addMindMapNode(nodes, 'first', 'child', 'detail');
  nodes = nodes.map(node => node.id === 'first' ? { ...node, collapsed: true } : node);
  nodes = addMindMapNode(nodes, 'first', 'child', 'second-detail');
  assert.equal(nodes.find(node => node.id === 'first').collapsed, false);
  assert.deepEqual(nodes.filter(node => node.parentId === 'first').map(node => node.id), ['detail', 'second-detail']);
});

test('moving events reorders siblings and carries their descendants across stages without allowing cycles', () => {
  let nodes = addMindMapNode(createStoryMindMap().nodes, opening, 'child', 'first');
  nodes = addMindMapNode(nodes, 'first', 'child', 'detail');
  nodes = addMindMapNode(nodes, opening, 'child', 'second');
  assert.equal(moveMindMapNode(nodes, 'first', 'detail', 'inside'), nodes);
  assert.equal(moveMindMapNode(nodes, opening, development, 'inside'), nodes);
  nodes = moveMindMapNode(nodes, 'second', 'first', 'before');
  assert.deepEqual(nodes.filter(node => node.parentId === opening).map(node => node.id), ['second', 'first']);
  nodes = moveMindMapNode(nodes, 'first', development, 'inside');
  assert.equal(nodes.find(node => node.id === 'first').parentId, development);
  assert.equal(nodes.find(node => node.id === 'detail').parentId, 'first');
  nodes = moveMindMapNode(nodes, 'second', 'detail', 'after');
  assert.deepEqual(nodes.filter(node => node.parentId === 'first').map(node => node.id), ['detail', 'second']);
});

test('legacy categories migrate while authored ideas survive; malformed nodes repair into four stage trees', () => {
  const migrated = normalizeStoryMindMap({ version: 1, nodes: [
    { id: 'root', parentId: null, text: '' }, { id: 'branch-0', parentId: 'root', text: '人物' },
    { id: 'first', parentId: 'branch-0', text: '救助受伤的家人' },
    { id: 'detail', parentId: 'first', text: '采集草药' },
    { id: 'custom', parentId: 'root', text: '流放路上的第一场危机' },
  ], viewport: { x: -100, y: 200, zoom: .4 }, textPanelRatio: .45 });
  assert.equal(migrated.version, 2);
  assert.equal(migrated.nodes.length, 7);
  assert.equal(migrated.nodes.find(node => node.id === 'first').parentId, opening);
  assert.equal(migrated.nodes.find(node => node.id === 'detail').parentId, 'first');
  assert.equal(migrated.viewport, undefined);
  assert.equal(migrated.textPanelRatio, .45);
  assert.ok(!migrated.nodes.some(node => node.text === '人物'));
  assert.deepEqual(normalizeStoryMindMap(migrated), migrated);
  const normalized = normalizeStoryMindMap({ version: 2, nodes: [
    { id: opening, parentId: 'a', text: '篡改标题' },
    { id: 'a', parentId: 'b', text: '甲' }, { id: 'b', parentId: 'a', text: '乙' },
    { id: 'a', parentId: opening, text: '重复' }, { id: 'c', parentId: 'missing' },
    { id: 'd', parentId: null, text: '孤立根' },
  ], textPanelRatio: 100, viewport: { x: NaN, y: 0, zoom: 1 } });
  assert.equal(normalized.nodes.length, 8);
  assert.equal(normalized.nodes.filter(node => node.parentId === null).length, 4);
  assert.equal(normalized.nodes[0].text, '开端');
  assert.equal(normalized.textPanelRatio, .65);
  assert.equal(normalized.viewport, undefined);
});

test('JSON save and category round trips keep independent map drafts and the other writing fields', () => {
  const themeMindMap = { ...createStoryMindMap(), textPanelRatio: .45, viewport: { x: 20, y: -80, zoom: .8 } };
  let content = { creationCategory: '故事表达', categoryDrafts: {}, framework: '原框架', chapterOutline: '原大纲', outline: [{ id: 'chapter', content: '原正文', script: '原脚本' }], themeMindMap };
  const original = structuredClone(content);
  content = switchCreationCategory(content, '仿古创新', '项目');
  assert.equal(content.themeMindMap, undefined);
  content = JSON.parse(JSON.stringify(content));
  content = switchCreationCategory(content, '故事表达', '项目');
  assert.deepEqual(content.themeMindMap, themeMindMap);
  for (const field of ['framework', 'chapterOutline', 'outline']) assert.deepEqual(content[field], original[field]);
});

test('legacy work title and unused idea placeholders disappear while their authored children survive', () => {
  const migrated = normalizeStoryMindMap({ version: 1, nodes: [
    { id: 'root', parentId: null, text: '百草图录' },
    { id: 'people', parentId: 'root', text: '人物' },
    { id: 'placeholder', parentId: 'root', text: '新想法' },
    { id: 'detail', parentId: 'placeholder', text: '流放路上救助家人' },
    { id: 'empty', parentId: 'root', text: '' },
  ] }, '百草图录');
  assert.deepEqual(migrated.nodes.map(node => node.text), ['开端', '发展', '高潮', '结束', '流放路上救助家人']);
  assert.equal(migrated.nodes[4].parentId, 'stage-opening');
});
