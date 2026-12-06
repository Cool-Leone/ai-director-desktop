import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('legacy workflow sessions and new chats open directly as normal conversation', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent = { creationCategory:'故事表达', storyTheme:{coreIdea:'已有主题', guide:'已有指导'}, outline:[], aiChat:{activeChatId:'old', activeMode:'workflow', messages:[{role:'user',text:'以前的对话'}, {role:'assistant',text:'以前的回复'}], chatHistory:[{id:'other',title:'历史工作流',updatedAt:'2026-11-24',mode:'workflow',messages:[{role:'user',text:'历史内容'}, {role:'assistant',text:'历史回复'}]}]} };
    const original = fixtureInvoke;
    window.fixtureInvoke = async (command,args) => {
      if (command === 'load_projects') return [{id:'project',name:'测试项目',creationCategory:'故事表达',ratio:'16:9',resolution:'1920 × 1080',path:'fixture',state:'制作中',createdAt:'2026-10-26',updatedAt:'2026-10-26',format:'',duration:'',color:'blue'}];
      if (command === 'run_logged_ai_generation' && args.command === 'chat_with_model') { fixtureCalls.push({command,args}); return '普通对话回复'; }
      return original(command,args);
    };
  }), '主题设定');
  try {
    const panel = page.locator('.workspace-ai');
    await panel.getByText('以前的回复').waitFor();
    assert.equal(await panel.getByText('开始工作流').count(), 0);
    assert.equal(await panel.locator('.ai-workflow-rail, .ai-mode-choice').count(), 0);
    const input = panel.locator('.ai-compose-box textarea');
    assert.equal(await input.isEnabled(), true);
    await input.fill('生成第 1 章正文');
    await input.press('Enter');
    await panel.getByText('普通对话回复').waitFor();
    assert.equal(await panel.getByRole('dialog', {name:'工作区操作计划'}).count(), 0);
    const request = await page.evaluate(() => fixtureCalls.find(c => c.command === 'run_logged_ai_generation').args.input);
    assert.equal(JSON.stringify(request).includes('项目线性工作流'), false);
    await panel.getByRole('button',{name:'新建对话'}).click();
    assert.equal(await input.isEnabled(), true);
    assert.equal(await panel.getByText('开始工作流').count(), 0);
    assert.equal(await page.locator('#story-core-idea').inputValue(), '已有主题');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
