const MAX_ACTIVE_VIDEO_TASKS = 20;
const VIDEO_START_INTERVAL_MS = 1000;

export async function runStoryboardVideoBatch<T>(items: readonly T[], generate: (item: T) => Promise<void>): Promise<void> {
  const active = new Set<Promise<void>>();
  let lastStartedAt: number | undefined;
  let failed = false;
  let firstError: unknown;

  for (const item of items) {
    if (active.size >= MAX_ACTIVE_VIDEO_TASKS) await Promise.race(active);
    // Apply the same spacing to initial submissions and replacement tasks.
    while (lastStartedAt !== undefined && Date.now() - lastStartedAt < VIDEO_START_INTERVAL_MS) {
      await new Promise<void>(resolve => setTimeout(resolve, VIDEO_START_INTERVAL_MS - (Date.now() - lastStartedAt!)));
    }
    lastStartedAt = Date.now();
    const task = Promise.resolve().then(() => generate(item)).catch(error => {
      if (!failed) firstError = error;
      failed = true;
    }).finally(() => { active.delete(task); });
    active.add(task);
  }

  await Promise.all(active);
  if (failed) throw firstError;
}
