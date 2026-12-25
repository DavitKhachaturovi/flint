/** SYNC-01 (D-197): everything in `cut-off.test.ts` again, with OneDrive's rules. */
import { FakeDrive } from './fake-drive.js';

FakeDrive.like = 'onedrive';
await import('./cut-off.test.js');
