type ReferenceInput = { path?: string; paths?: string[]; dataUrl?: string; referencePrepared?: boolean };
type ReferenceReader = (path: string) => Promise<{ dataUrl: string; byteSize: number }>;

// referencePrepared is only carried within one request; stored attachments are read again.
export async function prepareReferenceImages<T extends ReferenceInput>(images: readonly T[], readFile: ReferenceReader, compress: (dataUrl: string) => Promise<string>) {
  return Promise.all(images.map(async image => {
    if (image.referencePrepared && image.dataUrl) return { ...image, dataUrl: image.dataUrl, referencePrepared: true };
    const paths = [...new Set([image.path, ...(image.paths ?? [])].filter((path): path is string => Boolean(path)))];
    const local = paths.find(path => /^(?:[A-Za-z]:[\\/]|\/|\\\\|https?:\/\/asset\.localhost\/|asset:\/\/)/.test(path));
    if (local) {
      const result = await readFile(local);
      return { ...image, dataUrl: result.dataUrl, referencePrepared: true };
    }
    if (!image.dataUrl) throw new Error("参考图片未能读取，请重新添加。");
    return { ...image, dataUrl: await compress(image.dataUrl), referencePrepared: true };
  }));
}
