// Turns the files of a paste or a drop into paths the engine can attach. A file that exists on disk resolves through
// the bridge; a picture that has no path (a screenshot pasted from the clipboard) is saved by the engine's own
// «images.mark» (the same road as «Capturar ventana»), so the paste is never silently ignored.
const isImage = (f) => /^image\//.test(f?.type ?? '');

// → a PNG data URL of any picture the web view can decode
export async function pictureToPng(file, doc = globalThis.document) {
  const bitmap = await globalThis.createImageBitmap(file);
  try {
    const canvas = doc.createElement('canvas');
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    return canvas.toDataURL('image/png');
  } finally { bitmap.close?.(); }
}

// → { paths, failed }: `failed` counts the pictures that could not be attached, so the caller can say so.
export async function attachPaths(dt, { mobile = false, pathForFile, mark, toPng = pictureToPng }) {
  const files = [...(dt?.files ?? [])].filter((f) => !mobile || isImage(f));
  let failed = 0;
  const found = await Promise.all(files.map(async (f) => {
    const direct = await pathForFile(f);
    if (direct || !isImage(f)) return direct;
    // a linked phone or browser uploads through the bridge itself; there is no local engine to save the picture
    if (!mobile) { try { const saved = await mark(await toPng(f)); if (saved?.path) return saved.path; } catch { /* counted below */ } }
    failed += 1;
    return null;
  }));
  return { paths: found.filter(Boolean), failed };
}
