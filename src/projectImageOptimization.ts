export type ProjectImageJob = { source: string; references: string[] };
export type OptimizedProjectImage = { path: string; byteSize: number };

// Apply to the latest content so edits, deletions and references made during encoding survive.
export function applyOptimizedProjectImage<T>(content: T, job: ProjectImageJob, result: OptimizedProjectImage): T {
  return applyProjectImageReplacements(content, new Map(job.references.map(path => [path, result])));
}

export function applyProjectImageReplacements<T>(content: T, replacements: ReadonlyMap<string, OptimizedProjectImage>): T {
  if (replacements.size === 0) return content;
  const visit = (value: unknown): unknown => {
    if (typeof value === "string") return replacements.get(value)?.path ?? value;
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === "object") {
      const fields = value as Record<string, unknown>;
      const next = Object.fromEntries(Object.entries(fields).map(([key, item]) => [replacements.get(key)?.path ?? key, visit(item)]));
      const original = typeof fields.originalPath === "string" ? replacements.get(fields.originalPath) : undefined;
      const reference = typeof fields.referencePath === "string" ? replacements.get(fields.referencePath) : undefined;
      const attachment = typeof fields.path === "string" ? replacements.get(fields.path) : undefined;
      if (original) next.byteSize = original.byteSize;
      if (reference) next.referenceByteSize = reference.byteSize;
      if (attachment && fields.kind === "image") next.size = attachment.byteSize;
      return next;
    }
    return value;
  };
  return visit(content) as T;
}
