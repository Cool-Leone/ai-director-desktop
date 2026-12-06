import assert from 'node:assert/strict';
import test from 'node:test';
import { chatClipboardFiles } from '../src/chatClipboard.ts';

test('pasted image exposed in files and items is only included once', () => {
  const image = new File(['image'], 'screenshot.png', { type: 'image/png' });
  assert.deepEqual(chatClipboardFiles({ files: [image], items: [{ kind: 'file', getAsFile: () => image }] }), [image]);
});

test('screenshots exposed only in items are retained alongside mixed text', () => {
  const first = new File(['first'], 'first.png', { type: 'image/png' });
  const second = new File(['second'], 'second.webp', { type: 'image/webp' });
  const items = [{ kind: 'string', getAsFile: () => null }, { kind: 'file', getAsFile: () => first }, { kind: 'file', getAsFile: () => null }, { kind: 'file', getAsFile: () => second }];
  assert.deepEqual(chatClipboardFiles({ files: [], items }), [first, second]);
});

test('ordinary text paste produces no attachment', () => {
  assert.deepEqual(chatClipboardFiles({ files: [], items: [{ kind: 'string', getAsFile: () => null }] }), []);
});
