import Constants from 'expo-constants';
import { phoneFiles, syncFiles } from '../modules/flint-files';
import { flintSystem } from '../modules/flint-system';
import { googleDrive, signInToGoogle } from './sync/google';
import { microsoft } from './sync/microsoft';
import { SyncService } from './sync/service';
import { PhoneSide } from './sync/side';
import { SyncStore } from './sync/store';
import { isTypedIn } from './sync/typing';
import { Workspace } from './workspace/workspace';

export interface OpenFlint {
  readonly workspace: Workspace;
  readonly sync: SyncService;
  /** The first sync since the start is done. */
  readonly started: Promise<void>;
}

const folderName = (Constants.expoConfig?.extra?.['driveFolder'] as string | undefined) ?? 'Flint';
const version = Constants.expoConfig?.version ?? '';
let opening: Promise<OpenFlint> | null = null;

async function open(): Promise<OpenFlint> {
  const workspace = await Workspace.open(phoneFiles, new Date());
  // As Windows names a PC: upper case, how every device's callouts and lists show it (docs/04 §7).
  const device = flintSystem.deviceName().trim().toUpperCase() || 'PHONE';
  workspace.device = device;
  const sync = new SyncService({
    store: new SyncStore(syncFiles),
    local: new PhoneSide({ workspace, device, typing: isTypedIn }),
    places: { google: { drive: googleDrive, signIn: signInToGoogle }, microsoft },
    folderName,
    app: { name: 'Flint for Android', version },
    log: (message) => console.log(message),
  });
  workspace.onOwnChange(() => sync.changed());
  // Known before the first screen: it must not take a connected phone for one that isn't.
  await sync.load();
  return { workspace, sync, started: sync.request() };
}

/** One Flint for the screens and for a sync in the background: the files have one owner. */
export function openFlint(): Promise<OpenFlint> {
  opening ??= open().catch((error: unknown) => {
    opening = null;
    throw error;
  });
  return opening;
}
