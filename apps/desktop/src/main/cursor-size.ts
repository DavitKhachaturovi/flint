import { execFile } from 'node:child_process';
import { join } from 'node:path';
import type { App, WebContents } from 'electron';

/**
 * D-205: Flint's own zoom cursor has one size. Someone who made the Windows cursor larger (Settings →
 * Accessibility → Mouse pointer) keeps the system's, in their size: Windows draws only its own
 * cursors larger, never a program's. (High contrast is a media query, in the editor's styles.)
 */

/** The cursor's size from `reg query`'s answer; 32 (Windows' own) when it doesn't say. */
export function cursorSize(answer: string): number {
  const value = /CursorBaseSize\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(answer)?.[1];
  return value === undefined ? 32 : Number.parseInt(value, 16);
}

function windowsCursorSize(): Promise<number> {
  return new Promise((resolve) => {
    // By its full path: never a reg.exe from the current folder.
    execFile(
      join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'reg.exe'),
      ['query', 'HKCU\\Control Panel\\Cursors', '/v', 'CursorBaseSize'],
      (error, stdout) => resolve(error ? 32 : cursorSize(stdout)),
    );
  });
}

const SYSTEM_CURSOR =
  '.cm-fl-image img.fl-loaded, .body-view img.fl-loaded { cursor: zoom-in !important; }';

/** Asked once at the start: a size changed later counts from the next one. */
export async function keepLargeCursor(
  app: App,
  open: () => readonly WebContents[],
  size: () => Promise<number> = windowsCursorSize,
): Promise<void> {
  if ((await size()) <= 32) return;
  const apply = (contents: WebContents): void => {
    contents.on('dom-ready', () => void contents.insertCSS(SYSTEM_CURSOR).catch(() => undefined));
  };
  app.on('web-contents-created', (_event, contents) => apply(contents));
  for (const contents of open()) {
    apply(contents);
    if (!contents.isLoading()) void contents.insertCSS(SYSTEM_CURSOR).catch(() => undefined);
  }
}
