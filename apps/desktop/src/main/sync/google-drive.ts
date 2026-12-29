/** Google's Drive client, shared with the phone (MOB-13): `packages/core/src/google/`. */
import { createHash } from 'node:crypto';
import { GoogleDrive as SharedGoogleDrive, type GoogleDriveOptions } from '@flint/core/google';

export * from '@flint/core/google';

/** With Node's MD5. */
export class GoogleDrive extends SharedGoogleDrive {
  constructor(options: Omit<GoogleDriveOptions, 'md5'>) {
    super({ ...options, md5: (content) => createHash('md5').update(content).digest('hex') });
  }
}
