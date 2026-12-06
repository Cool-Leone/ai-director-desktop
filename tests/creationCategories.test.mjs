import assert from 'node:assert/strict';
import test from 'node:test';
import { creationCategories, migrateCategoryContent, projectChatMode, switchCreationCategory } from '../src/creationCategories.ts';

test('new and legacy conversations open as ordinary chat in every project category', () => {
  for (const mode of [null, 'chat', 'workflow']) {
    for (const category of [undefined, ...creationCategories]) {
      assert.equal(projectChatMode(category, mode), 'chat');
    }
  }
});

const legacy = () => ({
  creationCategory: '未知分类', theme: '五行传承',
  storyTheme: { coreIdea: '少年守护五灵石', genre: '玄幻', guide: '保留原稿' },
  framework: '故事框架', frameworkSections: { coreSeed: '核心种子' },
  frameworkAgentServiceId: 'provider-1', chapterOutline: '完整大纲',
  outline: [{ id: 'chapter-1', title: '第一章', content: '小说正文', script: '影视脚本', visualPrompt: '分镜' }],
  aiChat: { messages: [{ text: '项目对话' }] }, mediaLibrary: { assets: [{ id: 'asset-1' }] },
});

test('legacy novel is assigned to 故事表达 even if the old category label was changed', () => {
  const original = legacy();
  const migrated = migrateCategoryContent(original, '示例项目');
  assert.equal(migrated.creationCategory, '故事表达');
  assert.equal(migrated.workName, '示例项目');
  assert.deepEqual(migrated.outline, original.outline);
  assert.deepEqual(migrated.storyTheme, original.storyTheme);
  assert.equal(migrateCategoryContent(migrated, '其他名称'), migrated);
  assert.equal(original.creationCategory, '未知分类');
});

test('仿古创新 start empty and preserve the novel on a round trip', () => {
  for (const category of creationCategories.filter(item => item !== '故事表达')) {
    const original = legacy();
    const empty = switchCreationCategory(original, category, '示例项目');
    assert.equal(empty.workName, '');
    assert.equal(empty.theme, '');
    assert.equal(empty.storyTheme, undefined);
    assert.equal(empty.framework, '');
    assert.equal(empty.frameworkSections, undefined);
    assert.equal(empty.frameworkAgentServiceId, undefined);
    assert.equal(empty.chapterOutline, '');
    assert.deepEqual(empty.outline, []);
    assert.deepEqual(empty.aiChat, original.aiChat);
    assert.deepEqual(empty.mediaLibrary, original.mediaLibrary);
    const restored = switchCreationCategory(empty, '故事表达', '示例项目');
    for (const key of ['theme', 'storyTheme', 'framework', 'frameworkSections', 'chapterOutline', 'outline']) {
      assert.deepEqual(restored[key], original[key]);
    }
    assert.equal(restored.workName, '示例项目');
  }
});

test('edits in each category survive repeated switches and JSON save/reload without leaking', () => {
  let content = migrateCategoryContent(legacy(), '示例项目');
  for (const category of creationCategories) {
    content = switchCreationCategory(content, category, '示例项目');
    content = { ...content, workName: `${category}作品`, storyTheme: { coreIdea: category }, framework: `${category}框架`, outline: [{ id: category, content: `${category}正文`, script: `${category}脚本` }] };
  }
  content = migrateCategoryContent(JSON.parse(JSON.stringify(content)), '示例项目');
  for (const category of creationCategories) {
    content = switchCreationCategory(content, category, '示例项目');
    assert.equal(content.workName, `${category}作品`);
    assert.equal(content.storyTheme.coreIdea, category);
    assert.equal(content.framework, `${category}框架`);
    assert.equal(content.outline[0].content, `${category}正文`);
    assert.equal(content.outline[0].script, `${category}脚本`);
  }
});


