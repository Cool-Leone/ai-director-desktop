// One write in flight, one latest pending snapshot. Flush also includes edits made
// during an in-flight write, so leaving the project never loses the last edit.
export function createProjectSaveController<T>(write: (snapshot: T) => Promise<unknown>, status: (state: "pending" | "saving" | "saved" | "error", error?: unknown) => void, delay = 1200) {
  let latest: T;
  let revision = 0;
  let savedRevision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  const cancelTimer = () => { if (timer !== undefined) clearTimeout(timer); timer = undefined; };
  const flush = (): Promise<void> => {
    cancelTimer();
    if (running) return running;
    if (revision === savedRevision) return Promise.resolve();
    running = Promise.resolve().then(async () => {
      try {
        while (savedRevision < revision) {
          const targetRevision = revision;
          const snapshot = latest;
          status("saving");
          await write(snapshot);
          savedRevision = targetRevision;
        }
        cancelTimer();
        status("saved");
      } catch (error) {
        cancelTimer();
        status("error", error);
        throw error;
      } finally { running = undefined; }
    });
    return running;
  };
  return {
    update(snapshot: T, debounce = delay) {
      latest = snapshot;
      revision++;
      status("pending");
      cancelTimer();
      timer = setTimeout(() => { timer = undefined; void flush().catch(() => undefined); }, debounce);
    },
    flush,
    get dirty() { return revision !== savedRevision; },
  };
}
