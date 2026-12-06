// Some WebViews expose pasted screenshots through items instead of files.
// Prefer files when present so the same image is not added twice.
export function chatClipboardFiles(clipboard: Pick<DataTransfer, "files" | "items">): File[] {
  const files = Array.from(clipboard.files);
  if (files.length) return files;
  return Array.from(clipboard.items)
    .filter(item => item.kind === "file")
    .map(item => item.getAsFile())
    .filter((file): file is File => file !== null);
}
