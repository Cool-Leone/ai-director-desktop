type ScrollViewport = { scrollTop: number; scrollHeight: number; clientHeight: number };

// Track the reader's intent separately from changes in the content height.
export class ChatScrollController {
  following = true;
  private lastScrollTop = 0;

  reset() {
    this.following = true;
    this.lastScrollTop = 0;
  }

  scrollToLatest(viewport: ScrollViewport) {
    this.following = true;
    viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    this.lastScrollTop = viewport.scrollTop;
  }

  onScroll(viewport: ScrollViewport) {
    const movedUp = viewport.scrollTop < this.lastScrollTop - 1;
    const distanceToBottom = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    if (movedUp) this.following = false;
    else if (distanceToBottom <= 48) this.following = true;
    this.lastScrollTop = viewport.scrollTop;
  }

  contentChanged(viewport: ScrollViewport, newReplyTop?: number, preservePosition = false) {
    if (!this.following || preservePosition) return;
    const bottom = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    // A complete long reply may arrive at once. Keep its beginning visible.
    viewport.scrollTop = newReplyTop === undefined ? bottom : Math.max(0, Math.min(bottom, newReplyTop));
    this.lastScrollTop = viewport.scrollTop;
    if (bottom - viewport.scrollTop > 48) this.following = false;
  }
}
