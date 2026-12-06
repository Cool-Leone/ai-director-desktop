import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('timeline bin combines source categories, media types and search without losing original assets', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
    const imageUrl = canvas.toDataURL();
    const asset = (id, kind, source, extra = {}) => ({ id, name: id, kind, source, prompt: '',
      url: kind === 'image' ? imageUrl : `https://fixture.test/${id}.${kind === 'video' ? 'mp4' : 'wav'}`, ...extra });
    const origin = { sessionId: 'session', title: '雨夜创作' };
    const previsSources = [{ chapterId: 'chapter', chapterTitle: '第一章', shotId: 'shot', shotNumber: '01' }];
    fixtureContent.creationCategory = '故事表达';
    fixtureContent.outline = [{ id: 'chapter', title: '雪夜归途', description: '' }];
    fixtureContent.mediaLibrary = {
      assets: [asset('角色原图', 'image', 'AI 图片生成'), asset('生成视频', 'video', 'AI 视频生成'),
        asset('预演图片', 'image', '分镜图片', { previsSources }), asset('预演视频', 'video', '站位视频', { previsSources }),
        asset('编辑图片', 'image', '图片编辑'), asset('编辑音频', 'audio', '素材编辑'),
        asset('编辑旧来源', 'video', '本地导入', { editorGenerated: true, chatOrigin: origin, previsSources }),
        asset('对话图片', 'image', 'AI 图片生成', { chatOrigin: origin }),
        asset('对话音频', 'audio', 'AI 音频生成', { chatOrigin: origin }),
        asset('导入图片', 'image', '本地导入', { libraryCategory: 'import' }), asset('导入音频', 'audio', '本地导入', { libraryCategory: 'import' }),
        asset('导入视频', 'video', '本地导入', { libraryCategory: 'import' }), asset('已删除', 'video', 'AI 视频生成')],
      visualAssets: [{ id: 'hero', name: '角色原图', category: 'character', description: '', imageAssetId: '角色原图' }],
      deletedAssetIds: ['已删除'],
      storyboards: { chapter: { shots: [{ id: 'shot', prompt: '', referenceAssetIds: ['导入图片'] }] } },
    };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => { const result = await native(command, args); return command === 'load_projects' ? result.map(project => ({ ...project, creationCategory: '故事表达' })) : result; };
  }), '主题设定');
  try {
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    const bin = page.getByRole('complementary', { name: '剪辑素材', exact: true });
    const tree = bin.getByRole('navigation', { name: '素材目录', exact: true });
    const kinds = bin.getByRole('group', { name: '按类型筛选素材', exact: true });
    const names = () => bin.locator('.edit-bin-card > strong').allTextContents();
    const selectNode = id => bin.locator(`[data-edit-asset-node="${id}"]`).click();
    const selectKind = name => kinds.getByRole('button', { name, exact: true }).click();

    // 目录把素材库分类与章节分成两组；未归属、公共素材是跨分类标记。
    assert.deepEqual((await tree.locator('.edit-asset-tree-group-title > span').allTextContents()).slice(0, 2), ['全部素材', '全部章节']);
    assert.deepEqual(await names(), ['角色原图', '生成视频', '预演图片', '预演视频', '编辑图片', '编辑音频', '编辑旧来源', '对话图片', '对话音频', '导入图片', '导入音频', '导入视频']);

    await selectNode('library:character');
    assert.deepEqual(await names(), ['角色原图']);
    await selectNode('library:video');
    assert.deepEqual(await names(), ['生成视频']);
    // 预演分类已下线：历史预演素材并入「其他」。
    // 编辑分类已下线：编辑素材与历史预演素材一起归入「其他」。
    await selectNode('library:other');
    assert.deepEqual((await names()).sort(), ['编辑图片', '编辑旧来源', '编辑音频', '预演图片', '预演视频'].sort());
    assert.equal(await bin.locator('[data-edit-asset-node="library:edit"]').count(), 0);
    await selectNode('library:chat');
    await bin.getByLabel('搜索剪辑素材').fill('雨夜');
    assert.deepEqual((await names()).sort(), ['对话图片', '对话音频'].sort());
    await selectKind('只看音频');
    assert.deepEqual(await names(), ['对话音频']);
    await selectKind('只看音频');
    assert.equal(await kinds.getByRole('button', { name: '只看音频', exact: true }).getAttribute('aria-pressed'), 'false');
    await selectNode('library:import');
    await selectNode('library:import:video');
    await bin.getByLabel('搜索剪辑素材').fill('导入视频');
    assert.deepEqual(await names(), ['导入视频']);
    await bin.getByLabel('搜索剪辑素材').fill('');

    // 类型图标是全局视角：切到章节节点后仍然生效。
    await bin.getByLabel('搜索剪辑素材').fill('');
    await selectNode('chapter:chapter');
    assert.deepEqual((await names()).sort(), ['导入图片', '编辑旧来源', '预演图片', '预演视频'].sort());
    assert.equal(await bin.locator('[data-edit-asset-node="chapter:chapter"]').getAttribute('aria-current'), 'true');
    await selectKind('只看图片');
    assert.deepEqual((await names()).sort(), ['导入图片', '预演图片'].sort());
    await selectKind('只看图片');
    // 章节下的子分类按媒体类型互斥切分：视频 / 图片 / 音频，可加总为整章。
    await selectNode('chapter:chapter:image');
    assert.deepEqual((await names()).sort(), ['导入图片', '预演图片'].sort());
    await selectNode('chapter:chapter:video');
    assert.deepEqual((await names()).sort(), ['预演视频', '编辑旧来源'].sort());
    await bin.locator('[data-edit-asset-group="library"]').click();
    await bin.locator('.edit-bin-card').first().click();
    await page.locator('.edit-library-preview img').first().waitFor();
    assert.equal(await bin.locator('.edit-bin-card').first().getAttribute('draggable'), 'true');

    await bin.getByLabel('搜索剪辑素材').fill('不存在');
    assert.equal(await bin.locator('.edit-bin-card').count(), 0);
    await page.evaluate(() => { fixtureSelected = ['C:/source/新音频.wav']; });
    await bin.getByRole('button', { name: '导入本地', exact: true }).click();
    await bin.locator('.edit-bin-card > strong').filter({ hasText: '新音频.wav' }).waitFor();
    assert.equal(await bin.getByLabel('搜索剪辑素材').inputValue(), '');
    await page.screenshot({ path: 'tmp/edit-bin-categories.png' });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
