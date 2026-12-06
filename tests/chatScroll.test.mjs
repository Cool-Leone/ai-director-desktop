import assert from 'node:assert/strict';
import test from 'node:test';
import { ChatScrollController } from '../src/chatScroll.ts';

test('sending from history returns to the latest message and follows new content', () => {
  const scroll = new ChatScrollController();
  const viewport = { scrollTop: 0, scrollHeight: 1500, clientHeight: 400 };
  scroll.scrollToLatest(viewport);
  viewport.scrollTop = 200;
  scroll.onScroll(viewport);
  assert.equal(scroll.following, false);
  scroll.scrollToLatest(viewport);
  assert.equal(viewport.scrollTop, 1100);
  viewport.scrollHeight += 80;
  scroll.contentChanged(viewport);
  assert.equal(viewport.scrollTop, 1180);
});

test('scrolling up stops following, even near the bottom, until returning to latest', () => {
  const scroll = new ChatScrollController();
  const viewport = { scrollTop: 0, scrollHeight: 1500, clientHeight: 400 };
  scroll.scrollToLatest(viewport);
  viewport.scrollTop -= 20;
  scroll.onScroll(viewport);
  assert.equal(scroll.following, false);
  viewport.scrollHeight += 300;
  scroll.contentChanged(viewport);
  assert.equal(viewport.scrollTop, 1080);
  viewport.scrollTop = 1400;
  scroll.onScroll(viewport);
  assert.equal(scroll.following, true);
});

test('a complete long reply opens at its beginning and completion does not move the reader', () => {
  const scroll = new ChatScrollController();
  const viewport = { scrollTop: 0, scrollHeight: 1500, clientHeight: 400 };
  scroll.scrollToLatest(viewport);
  viewport.scrollHeight = 4000;
  scroll.contentChanged(viewport, 1450);
  assert.equal(viewport.scrollTop, 1450);
  assert.equal(scroll.following, false);
  scroll.onScroll(viewport); // Programmatic scroll events must not re-enable following.
  scroll.contentChanged(viewport, undefined, true);
  viewport.scrollHeight += 200; // An image or Markdown block finishes laying out.
  scroll.contentChanged(viewport);
  assert.equal(viewport.scrollTop, 1450);
});

test('short replies stay at the bottom and resized media follows only while enabled', () => {
  const scroll = new ChatScrollController();
  const viewport = { scrollTop: 0, scrollHeight: 800, clientHeight: 400 };
  scroll.scrollToLatest(viewport);
  viewport.scrollHeight += 100;
  scroll.contentChanged(viewport, 750);
  assert.equal(viewport.scrollTop, 500);
  viewport.scrollHeight += 100;
  scroll.contentChanged(viewport);
  assert.equal(viewport.scrollTop, 600);
  viewport.scrollTop = 100;
  scroll.onScroll(viewport);
  viewport.clientHeight = 300;
  scroll.contentChanged(viewport);
  assert.equal(viewport.scrollTop, 100);
  scroll.reset();
  scroll.contentChanged(viewport);
  assert.equal(viewport.scrollTop, 700);
});
