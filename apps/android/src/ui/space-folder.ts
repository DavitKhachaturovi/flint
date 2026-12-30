import { createContext, useContext } from 'react';

/**
 * Where the attachments of what is shown are (SPACE-11): empty for your own lists, `Spaces/Home/`
 * for a space's, written as a link has it. A note's link says only `attachments/…`.
 */
export const SpaceFolder = createContext('');

/** `workspace.folderOf(listId)` as the start of a link. */
export const linkFolder = (folder: string): string =>
  folder === '' ? '' : `${folder.split('/').map(encodeURIComponent).join('/')}/`;

/** The link as this phone finds the file: from the Flint folder. One to a file on a PC stays. */
export const placed = (folder: string, link: string): string =>
  /^(\.\/)?attachments\//.test(link) ? folder + link.replace(/^\.\//, '') : link;

export const useHere = (link: string): string => placed(useContext(SpaceFolder), link);
