import assert from 'node:assert/strict';
import test from 'node:test';
import { readReplyWithRecovery, retryableReplyRead, recoveryStopped } from '../src/automaticReplyRecovery.ts';

const check = () => {};
const progress = async () => {};

test('retryableReplyRead distinguishes recoverable read errors from stopping and local errors', () => {
  for (const message of ['读取异常，请重试', '读取原回复超时', '连接中断', 'network error', 'os error 5']) {
    assert.equal(retryableReplyRead(message), true, message);
  }
  for (const message of ['已停止请求', '项目已关闭', '未找到原请求', '不属于该项目', '请先登录']) {
    assert.equal(retryableReplyRead(message), false, message);
  }
});

test('recoveryStopped detects stop and shutdown markers', () => {
  assert.equal(recoveryStopped('__AUTO_DRAFT_STOPPED__'), true);
  assert.equal(recoveryStopped('项目已关闭。'), true);
  assert.equal(recoveryStopped('其他错误'), false);
});

test('readReplyWithRecovery retries once then succeeds', async () => {
  let attempts = 0;
  const result = await readReplyWithRecovery({
    read: resume => {
      attempts += 1;
      if (attempts === 1) return Promise.reject(Error('读取异常'));
      return Promise.resolve(resume ? '恢复后回复' : '首次回复');
    },
    check,
    progress,
    wait: async () => {},
  });
  assert.equal(result, '恢复后回复');
  assert.equal(attempts, 2);
});

test('readReplyWithRecovery stops after configured attempts', async () => {
  let attempts = 0;
  await assert.rejects(readReplyWithRecovery({
    read: () => { attempts += 1; return Promise.reject(Error('读取异常')); },
    check,
    progress,
    wait: async () => {},
  }), /读取异常/);
  assert.equal(attempts, 3);
});

test('readReplyWithRecovery does not retry non-retryable errors', async () => {
  let attempts = 0;
  await assert.rejects(readReplyWithRecovery({
    read: () => { attempts += 1; return Promise.reject(Error('已停止请求')); },
    check,
    progress,
    wait: async () => {},
  }), /已停止/);
  assert.equal(attempts, 1);
});
