import assert from 'node:assert/strict';
import test from 'node:test';
import { getEditCover, timelineCoverKey, editCoverPaths } from '../src/editCovers.ts';

test('legacy project cover and draft stay with the project when chapters are introduced', () => {
  const library = { projectCover: { url: 'old.png' }, editCoverDraft: { prompt: 'old' } };
  assert.deepEqual(getEditCover(library, 'project'), { image: library.projectCover, draft: library.editCoverDraft });
  assert.deepEqual(getEditCover(library, timelineCoverKey({ id: 't', chapterId: 'chapter' })), {});
  assert.equal(timelineCoverKey({ id: 'renamed-t', chapterId: 'chapter' }), 'chapter:chapter');
});

test('detached chapters retain their cover but unrelated project and timeline covers never leak', () => {
  const chapter = { timelineId: 'removed', image: { url: 'chapter.png' }, draft: { prompt: 'chapter' } };
  const library = { editCovers: { 'chapter:old': chapter, project: { timelineId: 't', image: { url: 'project.png' } } } };
  assert.equal(getEditCover(library, 'timeline:removed'), chapter);
  assert.deepEqual(getEditCover(library, 'timeline:t'), {});
  library.editCovers['timeline:removed'] = { image: { url: 'new-independent.png' } };
  assert.equal(getEditCover(library, 'timeline:removed').image.url, 'new-independent.png');
});

test('cover files and draft candidates remain referenced when source assets are deleted', () => {
  const paths = editCoverPaths({
    projectCover: { url: 'old.png', originalPath: 'old.png' },
    editCovers: { 'chapter:c': { image: { url: 'cover.png', originalPath: 'cover.png', thumbnailPath: 'thumb.png' },
      draft: { original: { url: 'capture.png', originalPath: 'capture.png' }, generated: { url: 'ai.png', originalPath: 'ai.png' } } } },
  });
  assert.deepEqual(paths, ['old.png', 'cover.png', 'thumb.png', 'capture.png', 'ai.png']);
});
