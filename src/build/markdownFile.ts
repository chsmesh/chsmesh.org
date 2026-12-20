/**
 * The file helpers the rehype plugins share: where the markdown being
 * rendered came from, and what it is called.
 */

/** The parts of unified's VFile that the plugins read. */
export interface MarkdownFile {
  path?: string;
  history?: string[];
}

/** Path of the markdown file being rendered, or '' when there is none (a test, or a string). */
export const markdownFilePath = (file?: MarkdownFile): string => file?.path ?? file?.history?.[0] ?? '';

/** Whether a file sits in the given content collection, e.g. `isInCollection(path, 'guides')`. */
export const isInCollection = (filePath: string, collection: string): boolean =>
  filePath.replaceAll('\\', '/').includes(`/src/content/${collection}/`);

/** File name without its folder or extension. */
export function fileStem(filePath: string): string {
  const name = filePath.replaceAll('\\', '/').split('/').pop() ?? '';
  return name.replace(/\.[^.]+$/, '');
}
