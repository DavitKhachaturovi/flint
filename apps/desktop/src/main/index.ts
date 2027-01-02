import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  nativeImage,
  Notification,
  powerMonitor,
  protocol as schemes,
  screen,
  safeStorage,
  session,
  shell,
  webContents,
} from 'electron';
import {
  Channels,
  epochNow,
  type ListAction,
  type SidebarAction,
  type ListActionOutcome as ListOutcome,
  type LockSetup,
  type UnlockResult,
  type ListChange,
  type ListView,
  type PopupNotice,
  type PopupShown,
  type PopupSubmit,
  type ToastKind,
  type SettingChange,
  type OnboardingState,
  type TourAction,
  type TourEvent,
  type MiniAlert,
  type SettingsView,
  type ClipboardItemView,
  type ClipboardView,
  type ClaudeState,
  type AccountView,
  type SpaceInviteView,
  type AddAccountOutcome,
  type SpaceJoinedView,
  type SpaceJoiningView,
  type SpaceView,
} from '../shared/ipc.js';
import { isOpenableLink } from '../shared/inline-markdown.js';
import { runBench } from './bench.js';
import { IDENTITIES, type BuildKind } from './identity.js';
import {
  closeReminderToast,
  showFocusToast,
  showMissedSummary,
  showReminderToast,
} from './notifications.js';
import { FocusTimer } from './focus-timer.js';
import {
  ALARM_SOUNDS,
  readFocusSettings,
  type AlarmSound,
  type FocusTimerView,
} from '../shared/focus.js';
import { createMini } from './mini.js';
import { NoteEditors, type EditorWindow } from './note-editors.js';
import { NoteGate } from './note-gate.js';
import { TipsFile } from './tips.js';
import { UPDATE_VIEW_OFF, type UpdateView } from '../shared/updates.js';
import { keepingUpdater } from './kept-installer.js';
import { UpdateService, isUpdateRequest, testUpdater, type UpdaterLike } from './updates.js';
import { DraftFile } from './capture/drafts.js';
import {
  captureSelection,
  restoreClipboard,
  saveClipboard,
  type Selection,
} from './capture/selection.js';
import { keepLargeCursor } from './cursor-size.js';
import { UnwrittenFile } from './storage/unwritten.js';
import { beforeLosing, named, UnsavedNotice, type QuitAnswer } from './unsaved.js';
import type {
  FolderChangeOutcome,
  PictureView,
  RestartState,
  UnsavedState,
} from '../shared/ipc.js';
import { SnapshotStore } from './storage/snapshots.js';
import { zipFolder } from './storage/zip.js';
import { displayAccelerator } from '../shared/accelerator.js';
import { HotkeyRegistry } from './hotkey-registry.js';
import { acceleratorKeys } from './hotkeys.js';
import { Workspace, type CreatedList } from './capture/workspace.js';
import { createCapturePopup, type CapturePopup, type FocusSample } from './popup.js';
import { isAbsoluteFolder, SettingsFile } from './settings.js';
import { claudeState, giveToClaude, readGiveRequest, withFolder } from './claude.js';
import { isPreset, LIMIT_PRESETS } from '@flint/core/agents';
import type { AgentsAction, AgentsActionOutcome, AgentsSettingsView } from '../shared/agents.js';
import type { AgentSpace } from './agents/api.js';
import { AgentService } from './agents/service.js';
import { ChangeFeed, type FeedSource } from './sync/change-feed.js';
import { fetchWithoutPassingAuth } from './sync/download.js';
import { bothFeeds, noFeed, oneDriveFeed, oneDriveFolderFeed } from './sync/onedrive-feed.js';
import { oneDriveFiles } from './sync/onedrive-files.js';
import type { GoogleDrive } from './sync/google-drive.js';
import { agentSpacesOf } from './agents/spaces.js';
import {
  claudeCodeCommand,
  cliPath,
  cursorLink,
  installedSkill,
  installSkill,
  saveSkillZip,
  setupJson,
  skillVersion,
  updateInstalledSkill,
  vscodeLink,
  writeMcpb,
  type SetupPaths,
} from './agents/setup.js';
import {
  displayKey,
  isZoomRequest,
  PanelFile,
  stepZoom,
  zoomKey,
  ZoomFile,
  type ZoomRequest,
} from './zoom.js';
import { upNext } from './up-next.js';
import {
  APP_SCHEME,
  contentType,
  MAIN_WINDOW_HOST,
  MINI_HOST,
  rendererPageUrl,
  type RendererHost,
  isVideoFile,
  resolveLinkedFile,
  resolveMediaFile,
  resolveRendererFile,
} from './renderer-url.js';
import {
  attachFile,
  copyIntoFlint,
  fileKind,
  linkedPath,
  openRule,
  type AttachOutcome,
} from './attachments.js';
import { prepareFlintFolder } from './storage/flint-folder.js';
import { checkFolder, clashes, isWithin } from './storage/folder-change.js';
import { copyForMove, finishMove, moveMessage } from './storage/folder-move.js';
import { searchLists, searchTrash } from './search.js';
import {
  compileLinkPatterns,
  findShortForms,
  readLinkPatterns,
  setBuiltInLinksOff,
  setLinkPatterns,
} from '../shared/link-patterns.js';
import { pdfName, pdfPage, printNote } from './note-pdf.js';
import { ReminderService } from './reminder-service.js';
import type { ToastPlan } from './reminders.js';
import { watchListFolder, watchSpaces } from './storage/watcher.js';
import { SPACES_FOLDER } from './storage/spaces.js';
import { TourFile } from './onboarding.js';
import { ClipboardGuard } from './clipboard-guard.js';
import {
  clearHistory,
  clipboardHistoryPolicyOff,
  deleteHistoryItem,
  makeHistoryItemCurrent,
  readClipboardHistory,
  readHistoryImage,
} from './clipboard-history.js';
import { decodeBmp, shrink } from '../shared/bmp.js';
import { isTipId, TIP_GAP_MS, tipAllowed, TIPS } from '../shared/tips.js';
import {
  appIcon,
  applyStartWithWindows,
  configureAppPaths,
  createTray,
  e2eHooks,
  fixClockForTests,
  guardNodeNetworkForTests,
  recoverFromCrashes,
  rememberWindowState,
  STARTED_AT_LOGIN,
  testDataDirectory,
  testWindowArguments,
} from './shell.js';
import {
  findActivation,
  findFocusActivation,
  MISSED_SUMMARY_ID,
  type FocusToast,
  type ReminderActivation,
  type ToastOptions,
} from './toast.js';
import { announceEnvironmentChange, clipboardSequence, handleValue, VirtualKey } from './win32.js';
import { askHello, helloAvailability, type HelloAvailability } from './windows-hello.js';
import { classifyPaste } from '@flint/core/shorthand';
import { DriveError, FakeDrive } from '@flint/core/sync';
import {
  googleAvailable,
  googleConnection,
  googleDriveFor,
  testConnection,
} from './sync/connection.js';
import {
  FILES_MIME_TYPE,
  FakeSpaceStore,
  SPACE_MIME_TYPE,
  findJoinAppLink,
  joinPageLink,
  listIdOf,
  parseJoinPageLink,
  readSpaceArchive,
  withUnshared,
  writeFilesArchive,
  writeSpaceArchive,
  writeMineFile,
  writeSpaceFile,
  type GoogleJoin,
  type MicrosoftJoin,
  type SpaceProvider,
} from '@flint/core/spaces';
import { AccountStore } from './spaces/accounts.js';
import { googleSpaceStore } from './spaces/google-store.js';
import { oneDriveSpaceStore } from './spaces/onedrive-store.js';
import { accountKey, readAccountKey } from './spaces/accounts.js';
import { OneDrive } from './sync/onedrive.js';
import {
  NeedsAdmin,
  adminLink,
  isMicrosoftRequest,
  refreshMicrosoft,
  signInMicrosoft,
  type MicrosoftAccess,
  type MicrosoftTokens,
} from './sync/microsoft.js';
import {
  AuthExpired,
  SignInCancelled,
  signInProblem,
  type SignIn,
  type Tokens,
} from './sync/oauth.js';
import { joinOneDrive, type OneDriveJoinAnswer } from './spaces/onedrive-join.js';
import { linkedSpaces } from './spaces/space-data.js';
import {
  SpaceHub,
  isNewSpaceRequest,
  type CreateOutcome,
  type InviteOutcome,
  type SpaceDetails,
  type SpaceOffer,
} from './spaces/hub.js';
import { spaceCodec, spaceHash } from './spaces/platform.js';
import {
  accessCheck,
  createAndInvite,
  parseAccessCheck,
  parseInviteCheck,
  type SpacesCheckDeps,
} from './spaces/google-check.js';
import { isSyncRequest, SYNC_SESSION } from './sync/google.js';
import { deviceName, WorkspaceSide } from './sync/local.js';
import { signInCipher } from './sync/cipher.js';
import { SyncService } from './sync/service.js';
import { SyncStore, type Account } from './sync/store.js';
import { isSyncAction, type SyncStatusView } from '../shared/sync.js';

/**
 * Who this build is (D-33). The installed AppUserModelID must match the installer's Start Menu
 * shortcut, or Windows hides the toasts (05 §5).
 */
const BUILD: BuildKind = __FLINT_BENCH_BUILD__
  ? 'bench'
  : app.isPackaged
    ? 'installed'
    : 'development';
const IDENTITY = IDENTITIES[BUILD];
/** APP-06, D-136: only the installed build updates (never development, tests or the benchmark). */
const UPDATES = BUILD === 'installed';
/** electron-updater's own session (its `NET_SESSION_NAME`): the only one that may reach GitHub. */
const UPDATER_SESSION = 'electron-updater';
/**
 * R-1 test hotkey; the default is decided with Q-03 and made rebindable with APP-08 (M3). No Alt:
 * Alt is a common push-to-talk key (Discord), so an Alt hotkey would key the user's microphone.
 */
const CAPTURE_HOTKEY = {
  accelerator: 'Control+Shift+Space',
  modifiers: [VirtualKey.control, VirtualKey.shift],
  key: 0x20,
} as const;

/**
 * Development builds get their own Start Menu shortcut carrying their AppUserModelID, as the
 * installer does for the real app (05 §5): Windows silently drops toasts from an app identity
 * without a shortcut.
 */
function ensureDevShortcut(): void {
  const link = join(
    app.getPath('appData'),
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'Flint (development).lnk',
  );
  const details = {
    target: process.execPath,
    args: `"${app.getAppPath()}"`,
    appUserModelId: IDENTITY.appId,
    description: 'Flint development build (Windows needs this shortcut to show its toasts)',
  };
  if (!shell.writeShortcutLink(link, 'replace', details))
    shell.writeShortcutLink(link, 'create', details);
}

const devServerUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;

/** NOTE-02, D-82: the picture types Insert ▸ Image takes (MEDIA-02), by file extension. */
const PICKED_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
/** Where a page loads from: the dev server while developing, otherwise `app://flint` (D-34). */
const pageUrl = (page: string, host?: RendererHost): string =>
  devServerUrl ? `${devServerUrl}/${page}/index.html` : rendererPageUrl(page, host);

configureAppPaths(IDENTITY.name);
guardNodeNetworkForTests();
fixClockForTests();
// Before the app is ready: a standard, secure origin for the renderers, inside Flint only.
schemes.registerSchemesAsPrivileged([
  // D-84: `stream` lets videos seek (range requests).
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, stream: true } },
]);

/**
 * D-138: an error nothing caught in the main process. Logged always. While Flint quits it changes
 * nothing (the quit goes on: an error box then would keep Flint from exiting); in a test run it is
 * recorded, never shown as a box on the screen (the tests fail on it); otherwise the box Electron
 * would show, as before.
 */
/** D-205: pictures a page asks to see large: only Flint's own addresses. */
function pictureView(value: unknown): PictureView | null {
  const { images, index } = (value ?? {}) as { images?: unknown; index?: unknown };
  if (!Array.isArray(images) || images.length > 5000 || typeof index !== 'number') return null;
  const own = images.filter(
    (each): each is string => typeof each === 'string' && each.startsWith(`${APP_SCHEME}://`),
  );
  return own.length === images.length && Number.isInteger(index) && index in own
    ? { images: own, index }
    : null;
}

let quittingApp = false;
app.on('before-quit', () => {
  quittingApp = true;
});
process.on('uncaughtException', (error) => {
  const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
  log(`main process error${quittingApp ? ' while quitting' : ''}: ${text}`);
  const hooks = e2eHooks();
  if (hooks) {
    (hooks.mainErrors ??= []).push(text);
    return;
  }
  if (quittingApp) return;
  dialog.showErrorBox(
    'A JavaScript error occurred in the main process',
    `Uncaught Exception:\n${text}`,
  );
});

// CAP-01, D-111, D-198: Chromium fades a window in by itself when it is shown (200 ms from nothing),
// but only after the window's last picture has been on the screen for a frame or two: the capture
// popup seemed to appear, vanish and appear again. Flint's windows have their own way in and out.
app.commandLine.appendSwitch('wm-window-animations-disabled');

// D-156: in end-to-end tests the windows sit off-screen, never focused. Chromium can then take a
// window for occluded or in the background and stop drawing frames and slow its timers to one a
// second, now and then, on a busy runner: a click waiting for a frame hung, short timers took
// seconds. Test runs only (development builds, FLINT_E2E=1): the windows behave as visible ones.
if (!app.isPackaged && process.env.FLINT_E2E === '1') {
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
}

// APP-04: one Flint. A second launch, including a toast button's `flint://` activation, is routed here.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void start();
}

function log(message: string): void {
  console.log(`[flint] ${message}`);
  // Local log only, never uploaded (APP-09, docs/05 §6).
  try {
    mkdirSync(app.getPath('logs'), { recursive: true });
    appendFileSync(
      join(app.getPath('logs'), 'flint.log'),
      `${new Date().toISOString()} ${message}\n`,
    );
  } catch {
    // Logging must never break the app.
  }
}

/**
 * The folders `app://media/…` serves images from (task bodies, D-49): the Flint folder, then each
 * space's (SPACE-01); a relative `attachments/…` link is looked for in that order. Flint's own
 * attachment names carry a time and a random part, so two spaces never hold different files of
 * one name in practice.
 */
let mediaRoots: () => readonly string[] = () => [];

/** The image or video an `app://media/…` request names, in the first folder that has it. */
function mediaFile(url: string): string | null {
  let first: string | null = null;
  for (const root of mediaRoots()) {
    const file = resolveMediaFile(url, root);
    if (!file) return null;
    first ??= file;
    if (existsSync(file)) return file;
  }
  return first;
}

/**
 * Serves `app://flint/…` from the built renderer folder and nothing else (D-34), and
 * `app://media/…` from the images in the Flint folder. Read directly, not fetched as `file://`, so
 * the network guard needs no exception for `file:`.
 */
function serveRenderer(): void {
  const root = join(import.meta.dirname, '../renderer');
  schemes.handle(APP_SCHEME, async (request) => {
    // DATA-05, D-198: a note being printed to a PDF.
    const page = pdfPage(request.url);
    if (page) return new Response(page, { headers: { 'Content-Type': contentType('page.html') } });
    const file =
      resolveRendererFile(request.url, root) ??
      mediaFile(request.url) ??
      resolveLinkedFile(request.url);
    if (!file) return new Response('Not found', { status: 404 });
    // D-84: videos (also large linked ones) are streamed, with range requests for seeking.
    if (isVideoFile(file)) return streamFile(file, request.headers.get('range'));
    try {
      return new Response(await readFile(file), {
        headers: { 'Content-Type': contentType(file) },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

/**
 * The only network use is the updater's (APP-09, D-136); everything else is blocked, as a defense in
 * depth: only local content loads. `updates`: this build updates (installed builds only), so its
 * updater's own session (electron-updater's) may reach GitHub's release hosts over HTTPS, and only
 * that session.
 */
/** S5: whether sync's session may reach Microsoft now (set once spaces are set up). */
let microsoftAllowed = (): boolean => false;
/** SYNC-01: whether sync's session may reach Google now (set once sync is set up). */
let syncNetworkAllowed: () => boolean = () => false;
let syncSessionRef: Electron.Session | null = null;

function blockNetwork(updates: boolean): void {
  const devServer = devServerUrl ? new URL(devServerUrl).origin : null;
  let updaterSession: Electron.Session | null = null;
  const guard = (target: Electron.Session): void => {
    target.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, respond) => {
      const url = new URL(details.url);
      const local = [`${APP_SCHEME}:`, 'devtools:', 'data:', 'blob:'].includes(url.protocol);
      const dev =
        devServer !== null &&
        (url.origin === devServer || url.origin === devServer.replace(/^http/, 'ws'));
      if (local || dev) return respond({});
      // SYNC-01, D-161: Google's token and Drive hosts, only from sync's own session, only while
      // Drive is connected or a sign-in is under way (05 §5).
      // S5: Microsoft's only while a Microsoft account is connected or signing in.
      if (
        (isSyncRequest(details.url) && syncNetworkAllowed()) ||
        (isMicrosoftRequest(details.url) && microsoftAllowed())
      ) {
        syncSessionRef ??= session.fromPartition(SYNC_SESSION, { cache: false });
        if (target === syncSessionRef) return respond({});
      }
      if (updates && isUpdateRequest(details.url)) {
        updaterSession ??= session.fromPartition(UPDATER_SESSION, { cache: false });
        if (target === updaterSession) return respond({});
      }
      // Its host only: the rest of an address can hold a key, or someone's name.
      log(`blocked network request: ${url.protocol}//${url.host}`);
      e2eHooks()?.blockedRequests.push(details.url);
      respond({ cancel: true });
    });
  };
  guard(session.defaultSession);
  // Any other session (a partition, a future webview) gets the same guard.
  app.on('session-created', guard);
}

function registerProtocol(protocol: string): void {
  // Registered on every start (the uninstaller removes it); in development, point at this app folder.
  if (app.isPackaged) app.setAsDefaultProtocolClient(protocol);
  else app.setAsDefaultProtocolClient(protocol, process.execPath, [app.getAppPath()]);
}

async function start(): Promise<void> {
  const protocol = IDENTITY.protocol;
  app.setAppUserModelId(IDENTITY.appId);
  // End-to-end runs leave the machine alone: no Start Menu shortcut, no taking over flint://.
  if (!testDataDirectory()) {
    if (BUILD === 'development') ensureDevShortcut();
    if (protocol) registerProtocol(protocol);
  }
  await app.whenReady();
  // Set up notifications now (REM-05). Electron creates its toast machinery on first use; when that
  // came later, from a toast-button launch of the hidden app, it reported notifications unsupported
  // for the whole session (29 Oct 2026). Logged so a machine that refuses toasts is diagnosable.
  // Not in test runs or the benchmark: they show no toasts, and setting up notifications can make
  // Electron write a Start Menu shortcut for the app identity.
  if (!testDataDirectory()) {
    log(`notifications supported: ${String(Notification.isSupported())} (${IDENTITY.appId})`);
  }
  blockNetwork(UPDATES);
  serveRenderer();
  // No window ever navigates away from Flint's own pages or opens another window: links in titles
  // go to the browser through mainOpenLink (LIST-02), never into a Flint window.
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
  const settingsFile = new SettingsFile(
    join(app.getPath('userData'), 'settings.json'),
    !app.isPackaged,
  );
  const settings = await settingsFile.load();
  // APP-10, APP-15, D-117, D-119: a fresh install (no settings yet) gets the walkthrough once the
  // window shows; an update gets What's new. End-to-end runs start fresh every time, so only a test
  // that asks for it (FLINT_E2E_ONBOARDING, development builds only) sees either.
  const onboardingOn =
    !e2eHooks() || (BUILD === 'development' && process.env.FLINT_E2E_ONBOARDING === '1');
  const tour = new TourFile(join(app.getPath('userData'), 'tour.json'));
  await tour.load();
  const fresh = !settingsFile.existed;
  if (onboardingOn && fresh) {
    await tour.due();
    // Its own What's new is not for a fresh install.
    await settingsFile.update({ lastSeenVersion: app.getVersion() });
  }
  const tourAtStart = onboardingOn
    ? await tour.atStart()
    : { from: null as number | null, interrupted: false };
  let tourInterrupted = tourAtStart.interrupted;
  /** Where the page runs the tour from (it follows the tour, for a page reloaded mid-way). */
  let tourFrom = tourAtStart.from;
  /** D-118: a session the walkthrough ran in shows no tips. */
  let tourThisSession = tourAtStart.from !== null;
  const whatsNewDue =
    onboardingOn && !fresh && settingsFile.current.lastSeenVersion !== app.getVersion()
      ? { since: settingsFile.current.lastSeenVersion }
      : null;
  if (tourAtStart.from !== null) log(`walkthrough from step ${tourAtStart.from + 1}`);
  if (tourInterrupted) log('walkthrough: the last one was cut short');
  const testData = testDataDirectory();
  // A test run's folder is always inside its own data, also after a move.
  let flintFolder =
    testData && !isWithin(settings.flintFolder, testData)
      ? join(testData, 'Flint')
      : settings.flintFolder;
  /** The setting; refused, it is as it was in memory too, or the next change would write it. */
  const useFolder = async (path: string): Promise<void> => {
    const before = settingsFile.current.flintFolder;
    try {
      await settingsFile.update({ flintFolder: path });
    } catch (error) {
      await settingsFile.update({ flintFolder: before }).catch(() => undefined);
      throw error;
    }
  };
  // DATA-07, D-209: a move is finished here, before anything of Flint can write to either folder.
  const moveRecord = join(app.getPath('userData'), 'folder-move.json');
  const move = await finishMove(
    flintFolder,
    async (path) => {
      await useFolder(path);
      // Forward, or back to the old one after a power cut: what this start opens.
      flintFolder = path;
    },
    { record: moveRecord, log },
  ).catch((error: unknown) => {
    log(`Flint folder: the move wasn't finished: ${String(error)}`);
    return null;
  });
  if (move) log(`Flint folder ${move.moved ? 'moved' : `not moved (${move.problem})`}: ${move.to}`);
  /** Said once in the main window. */
  let moveProblem = move && moveMessage(move, flintFolder);
  const folder = await prepareFlintFolder(flintFolder);
  log(
    `Flint folder ${folder.folder}: ${folder.lists.length} lists, Inbox ${folder.inbox}${folder.inboxCreated ? ' (created)' : ''}`,
  );
  mediaRoots = () => [folder.folder];
  // Shown in onboarding and settings in M8 (D-23, D-24); logged until then.
  if (folder.insideOneDrive) {
    log('warning: the Flint folder is inside OneDrive, which v1 does not support (D-24)');
  }
  if (folder.obsidianVaultRoot) {
    log('note: the Flint folder is an Obsidian vault root; a Flint subfolder is suggested (D-23)');
  }
  if (BUILD === 'installed') applyStartWithWindows(settings.startWithWindows);
  // Windows are hidden, never closed (APP-02); closing the last one must not quit Flint.
  app.on('window-all-closed', () => undefined);

  const mainWindow = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: '#0D0E10',
    title: 'Flint',
    icon: appIcon(),
    // Frameless like mockup 01; Windows still draws its own caption buttons (snap layouts work).
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0D0E10', symbolColor: '#7C7F84', height: 40 },
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/main.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: testWindowArguments(),
    },
  });
  // D-116: the page's calls wait for this (preload/main-bridge.ts); true once all is set up.
  let setUp = false;
  ipcMain.handle(Channels.mainStarted, () => setUp);
  // D-81: its own origin, so its zoom (UI-12) never reaches the capture popup.
  void mainWindow.loadURL(pageUrl('main-window', MAIN_WINDOW_HOST));
  // APP-02/03: closing hides; quitting is explicit (tray, M2).
  let quitting = false;
  mainWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  app.on('before-quit', () => {
    quitting = true;
    // D-138: each stage of a quit, so one that stops says where.
    log('quitting');
  });
  app.on('will-quit', () => log('quitting: windows closed'));
  recoverFromCrashes(mainWindow, 'main window', log);
  // APP-10, APP-15, D-117: the tour and What's new wait for the window to be on screen.
  mainWindow.on('show', () => mainWindow.webContents.send(Channels.mainShown));
  mainWindow.on('hide', () => mainWindow.webContents.send(Channels.mainHidden));
  /** D-116: what a walkthrough step waits for, to the main window while a tour runs. */
  const tourEvent = (event: TourEvent): void => {
    if (tour.running && !mainWindow.isDestroyed())
      mainWindow.webContents.send(Channels.mainTourEvent, event);
  };
  const mainState = rememberWindowState(mainWindow, 'main', {
    x: 0,
    y: 0,
    width: 900,
    height: 640,
  });
  setUpZoom(mainWindow);
  /** APP-05, D-96: from every entry point, as it was left (maximized, or its remembered bounds). */
  const showMain = (): void => mainState.show();

  // D-116: an end-to-end test holds the start here, before the folder is read (slow on the first
  // start after an update), so the page asks main for its settings before main can answer.
  // Development builds only.
  const slowStart = BUILD === 'development' ? Number(process.env.FLINT_E2E_SLOW_START ?? 0) : 0;
  if (slowStart > 0) await new Promise((resolve) => setTimeout(resolve, slowStart));
  // Captures (CAP-01, CAP-02, CAP-05, D-27): every list loaded, drafts kept in app data.
  const workspace = await Workspace.open(
    folder.folder,
    join(app.getPath('userData'), 'ui-state.json'),
  );
  // D-201: what a file couldn't take is kept in app data too, tried again by the workspace, on
  // waking up and at the next start.
  const unwrittenFile = new UnwrittenFile(join(app.getPath('userData'), 'unwritten.json'), log);
  // D-209: what waited for the old folder's files waits for the new one's.
  const unwrittenBefore = (await unwrittenFile.load()).map((entry) =>
    move?.moved && isWithin(entry.path, move.from)
      ? { ...entry, path: join(move.to, relative(move.from, entry.path)) }
      : entry,
  );
  /** The ways out of Flint (D-201: each asks first when text would be lost); set below. */
  let quitFlint = (): void => app.quit();
  let restartToUpdate = (): void => undefined;
  let leaveForAnotherFolder = (): Promise<boolean> => Promise.resolve(true);
  /** Told to the windows once they exist. */
  let tellUnsaved: (state: UnsavedState) => void = () => undefined;
  const unsaved = new UnsavedNotice((state) => tellUnsaved(state));
  let unwrittenCount = 0;
  workspace.onUnwritten((entries) => {
    // Never what is in it: only how many.
    if (entries.length !== unwrittenCount)
      log(`lists and notes not written yet: ${entries.length}`);
    unwrittenCount = entries.length;
    unwrittenFile.set(entries);
    unsaved.update(workspace.unwrittenLists());
  });
  workspace.onOtherVersion((made) => unsaved.other(made));
  if (unwrittenBefore.length > 0)
    void workspace
      .restoreUnwritten(unwrittenBefore)
      .catch((error: unknown) => log(`unwritten changes not restored: ${String(error)}`));
  powerMonitor.on('resume', () => void workspace.retryUnwritten());
  watchListFolder(folder.folder, (path) => {
    workspace.fileChanged(path).catch((error: unknown) => log(`reload failed: ${String(error)}`));
  });
  // SPACE-01 (D-190 Q20): each space's folder and Spaces/ itself, kept in step with the workspace.
  const spacesWatcher = watchSpaces(
    join(folder.folder, SPACES_FOLDER),
    () =>
      workspace
        .spaces()
        .slice(1)
        .map((space) => space.folder),
    (path) => {
      workspace.fileChanged(path).catch((error: unknown) => log(`reload failed: ${String(error)}`));
    },
  );
  spacesWatcher.sync();
  workspace.onChange(() => spacesWatcher.sync());
  // SPACE-01: pictures in a space's notes load from its own attachments/ too.
  mediaRoots = () => workspace.spaceFolders();
  /**
   * SPACE-01: the file an attachment link names: a `file:///` link as it is; a relative one in the
   * first space's folder that has it (Personal's first), else Personal's path (missing).
   */
  const attachmentPath = (link: string): string | null => {
    const roots = workspace.spaceFolders();
    let first: string | null = null;
    for (const root of roots) {
      const path = linkedPath(link, root);
      if (!path) return null;
      if (/^file:\/\//i.test(link)) return path;
      first ??= path;
      if (existsSync(path)) return path;
    }
    return first;
  };
  /** SPACE-01: the folder an attachment for a list goes into (its space's), from a window's list ID. */
  const attachFolder = (listId: unknown): string =>
    workspace.folderOfList(typeof listId === 'string' ? listId : null);
  // MINI-01, D-109: mini mode, beside the main window and in sync with it (made on first use).
  const mini = createMini({
    url: pageUrl('mini', MINI_HOST),
    onTop: () => settingsFile.current.miniOnTop,
    hideFromSharing: () => settingsFile.current.miniHideFromSharing,
    hoverOpens: () => settingsFile.current.miniHoverOpens,
    alertWaiting: () => alerts.length > 0,
    onShown: () => tourEvent('mini-open'),
    onPeek: () => tourEvent('mini-peek'),
    onHidden: () => noteEditors.leaveAll('mini'),
    log,
  });
  /** D-109: which of Flint's two list windows sent something (null: neither). */
  const windowOf = (sender: Electron.WebContents): EditorWindow | null =>
    sender === mainWindow.webContents ? 'main' : mini.owns(sender) ? 'mini' : null;
  // M4: the main window's lists, read from and changed through the workspace; D-109: mini mode
  // reaches the same handlers (its preload exposes only the part it needs).
  const owns = (sender: Electron.WebContents): boolean => windowOf(sender) !== null;
  /** D-109: to both list windows. */
  const toWindows = (channel: string, ...args: unknown[]): void => {
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
    mini.send(channel, ...args);
  };
  const toWindow = (which: EditorWindow, channel: string, ...args: unknown[]): void => {
    if (which === 'mini') mini.send(channel, ...args);
    else if (!mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
  };
  // NOTE-11 (D-216): a locked note's text leaves main only through this gate.
  const helloState = async (): Promise<HelloAvailability> => {
    const hooks = e2eHooks();
    // Tests never ask the real Windows Hello.
    return hooks
      ? hooks.hello && hooks.hello !== 'none'
        ? 'available'
        : 'none'
      : helloAvailability();
  };
  const gate = new NoteGate({
    isLocked: (id) => workspace.isLocked(id),
    ask: async (name) => {
      const hooks = e2eHooks();
      if (hooks) {
        (hooks.helloAsked ??= []).push(name);
        return hooks.hello ?? 'none';
      }
      if ((await helloAvailability()) === 'none') return 'none';
      const window = handleValue(mainWindow.getNativeWindowHandle());
      const result = await askHello(window, `Unlock “${name}”`);
      if (result === 'failed') log('Windows Hello could not be asked');
      return result;
    },
    changed: () => workspace.shownAgain(),
  });
  const noteName = (id: string): string => {
    const now = new Date();
    const list = workspace.summaries(now).find((each) => each.id === id);
    return list?.quick?.label ?? list?.name ?? 'this note';
  };
  /** For what would show or copy a locked note's text: Windows Hello first, unless it is open. */
  const lockAllows = async (id: string): Promise<boolean> =>
    (await gate.allow(id, noteName(id))) === 'verified';
  mainWindow.on('hide', () => gate.leave());
  mainWindow.on('minimize', () => gate.leave());
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) gate.leave();
  });
  powerMonitor.on('lock-screen', () => gate.leave());
  powerMonitor.on('suspend', () => gate.leave());
  ipcMain.handle(Channels.mainLockSetup, async (event): Promise<LockSetup | null> =>
    owns(event.sender)
      ? { hello: await helloState(), explained: settingsFile.current.locksExplained }
      : null,
  );
  ipcMain.handle(
    Channels.mainLockNote,
    async (event, id: unknown, lock: unknown, onScreen: unknown): Promise<ListOutcome | null> => {
      if (event.sender !== mainWindow.webContents || typeof id !== 'string') return null;
      if (typeof lock !== 'boolean' || lock === workspace.isLocked(id))
        return { ok: true, listId: id, label: '' };
      const { leaves } = gate;
      if (lock) {
        if ((await helloState()) === 'none')
          return { ok: false, problem: 'Set up Windows Hello to lock notes on this PC' };
        if (!settingsFile.current.locksExplained)
          await settingsFile.update({ locksExplained: true });
        // On screen now: it stays open until it is left.
        // (Not when it was left meanwhile.)
        if (onScreen === true && gate.leaves === leaves) gate.keepOpen(id);
      } else if (!(await lockAllows(id))) return { ok: false, problem: '' };
      const known = await workspace.lockNote(id, lock, new Date());
      if (known === null)
        return {
          ok: false,
          problem: 'Flint can’t read which notes are locked (.flint/locks.json)',
        };
      log(lock ? 'a note locked' : 'a note’s lock taken off');
      if (known !== id && onScreen === true && lock && gate.leaves === leaves) gate.keepOpen(known);
      return { ok: true, listId: known, label: lock ? 'Locked' : 'Lock removed' };
    },
  );
  ipcMain.handle(Channels.mainUnlockNote, async (event, id: unknown): Promise<UnlockResult> => {
    if (event.sender !== mainWindow.webContents || typeof id !== 'string') return 'failed';
    return gate.unlock(id, noteName(id));
  });
  ipcMain.on(Channels.mainLeaveLocked, (event, id: unknown) => {
    if (event.sender === mainWindow.webContents && typeof id === 'string') gate.leave(id);
  });
  ipcMain.on(Channels.mainTouchLocked, (event) => {
    if (event.sender === mainWindow.webContents) gate.touch();
  });
  ipcMain.on(Channels.mainHelloSettings, (event) => {
    if (event.sender !== mainWindow.webContents) return;
    const hooks = e2eHooks();
    if (hooks) hooks.opened.push('ms-settings:signinoptions');
    else void shell.openExternal('ms-settings:signinoptions');
  });
  // D-109: one window edits a note at a time.
  const noteEditors = new NoteEditors({
    release: (to, noteId) => toWindow(to, Channels.noteRelease, noteId),
    // (NOTE-11: what is typed in a locked note stays in the main window.)
    live: (to, noteId, text) => {
      if (to === 'main' || !workspace.isLocked(noteId))
        toWindow(to, Channels.noteLive, noteId, text);
    },
    editor: (noteId, editor) => toWindows(Channels.noteEditor, { noteId, editor }),
  });
  ipcMain.handle(Channels.noteClaim, (event, noteId: unknown) => {
    const which = windowOf(event.sender);
    if (!which || typeof noteId !== 'string') return false;
    if (which === 'mini' && workspace.isLocked(noteId)) return false;
    return noteEditors.claim(noteId, which);
  });
  ipcMain.on(Channels.noteReleased, (event, noteId: unknown, text: unknown) => {
    const which = windowOf(event.sender);
    if (which && typeof noteId === 'string' && typeof text === 'string')
      noteEditors.released(noteId, which, text);
  });
  ipcMain.on(Channels.noteLive, (event, noteId: unknown, text: unknown) => {
    const which = windowOf(event.sender);
    if (which && typeof noteId === 'string' && typeof text === 'string')
      noteEditors.live(noteId, which, text);
  });
  ipcMain.handle(Channels.noteEditorOf, (event, noteId: unknown) =>
    owns(event.sender) && typeof noteId === 'string' ? noteEditors.owner(noteId) : null,
  );
  ipcMain.on(Channels.noteLeave, (event, noteId: unknown) => {
    const which = windowOf(event.sender);
    if (which && typeof noteId === 'string') noteEditors.leave(noteId, which);
  });
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) noteEditors.leaveAll('main');
  });
  // D-107, D-109: the first-few-times tips, counted in app data for both windows.
  const tips = new TipsFile(join(app.getPath('userData'), 'tips.json'));
  await tips.load();
  ipcMain.handle(Channels.tipDue, (event, name: unknown, times: unknown) =>
    owns(event.sender) && typeof name === 'string' && typeof times === 'number'
      ? tips.due(name, times)
      : false,
  );
  // APP-14, D-118, D-125: the tips: each once, at most two a session and ten minutes apart, none
  // in a session the walkthrough ran (or started in), none with Don't show tips.
  let tipsThisSession: number[] = [];
  ipcMain.handle(Channels.mainTipEvent, (event, tip: unknown) => {
    // End-to-end runs see tips only when they ask for onboarding (each starts as a fresh install).
    if (!owns(event.sender) || !isTipId(tip) || !onboardingOn) return false;
    const count = tips.bump(tip);
    return (
      count >= TIPS[tip].after &&
      !settingsFile.current.tipsOff &&
      tipAllowed(tipsThisSession, Date.now()) &&
      !tourThisSession
    );
  });
  ipcMain.handle(Channels.mainTipShown, (event, tip: unknown) => {
    if (!owns(event.sender) || !isTipId(tip)) return;
    tips.markShown(tip);
    tipsThisSession = [...tipsThisSession, Date.now()];
    log(`tip shown: ${tip}`);
  });
  // D-125: tests skip the ten minutes between two tips.
  const tipHooks = e2eHooks();
  if (tipHooks)
    tipHooks.tipGapPassed = () => {
      tipsThisSession = tipsThisSession.map((at) => at - TIP_GAP_MS);
    };
  // NAV-08, D-127, D-128: Windows' clipboard history, read-only, behind the crash marker. End-to-end
  // runs never read the real history: they set what it holds (D-93).
  const clipboardGuard = new ClipboardGuard(
    join(app.getPath('userData'), 'clipboard-reading'),
    (limit) => {
      const fake = e2eHooks();
      return fake
        ? Promise.resolve(fake.clipboardHistory ?? { kind: 'off' })
        : readClipboardHistory(limit);
    },
  );
  if (clipboardGuard.crashed)
    log('clipboard history: the last read never finished; reads are off until retried');
  app.on('before-quit', () => clipboardGuard.quitting());
  // D-129: a picture's bytes (a BMP as Windows hands it over; tests set them), read behind the
  // crash marker.
  const clipboardBmp = async (id: string): Promise<Uint8Array | null> => {
    const fake = e2eHooks();
    if (fake) {
      const base64 = fake.clipboardImages?.[id];
      return base64 ? Buffer.from(base64, 'base64') : null;
    }
    return clipboardGuard.act(() => readHistoryImage(id));
  };
  /** D-129: thumbnails by item id, made once and kept while the item is in the history. */
  const clipboardThumbs = new Map<string, string>();
  const clipboardThumb = async (id: string): Promise<string | null> => {
    const known = clipboardThumbs.get(id);
    if (known) return known;
    const bytes = await clipboardBmp(id);
    const picture = bytes ? decodeBmp(bytes) : null;
    if (!picture) return null;
    // Twice the 56 px it shows at (crisp at 200 %), at most 400 px wide.
    const small = shrink(picture, 400, 112);
    const thumb = nativeImage
      .createFromBitmap(Buffer.from(small.data), { width: small.width, height: small.height })
      .toDataURL();
    clipboardThumbs.set(id, thumb);
    return thumb;
  };
  const clipboardPng = async (id: string): Promise<Buffer | null> => {
    const bytes = await clipboardBmp(id);
    const picture = bytes ? decodeBmp(bytes) : null;
    return picture
      ? nativeImage
          .createFromBitmap(Buffer.from(picture.data), {
            width: picture.width,
            height: picture.height,
          })
          .toPNG()
      : null;
  };
  // D-128: what the section shows. The last items stay while a read runs; Windows' clipboard
  // sequence number says when something new was copied (only then is it read again); a state other
  // than the items (off, policy, an error) is looked at again at most every 5 s or on a new copy.
  // Windows answers only while Flint is in front, so a read waits for the main window's focus.
  let clipboardItems: { readonly sequence: number; readonly items: ClipboardItemView[] } | null =
    null;
  let clipboardOther: {
    readonly state: ClipboardView['state'];
    readonly sequence: number;
    readonly at: number;
  } | null = null;
  let clipboardReading: Promise<ClipboardView> | null = null;
  let clipboardLogged = '';
  const clipboardKind = (text: string): ClipboardItemView['kind'] =>
    /^\s*https?:\/\/\S+\s*$/i.test(text)
      ? 'link'
      : classifyPaste(text) === 'text'
        ? 'text'
        : 'code';
  const clipboardView = (retry: boolean): Promise<ClipboardView> => {
    const settings = settingsFile.current;
    const view = (
      state: ClipboardView['state'],
      items: readonly ClipboardItemView[] = clipboardItems?.items ?? [],
    ): ClipboardView => ({ state, items, showContents: settings.clipboardShowContents });
    if (!settings.clipboardHistory) return Promise.resolve(view('disabled', []));
    if (clipboardGuard.crashed && !retry) return Promise.resolve(view('paused'));
    const fake = e2eHooks();
    const sequence = fake ? (fake.clipboardSequence ?? 0) : clipboardSequence();
    if (!retry && clipboardOther?.sequence === sequence && Date.now() - clipboardOther.at < 5000)
      return Promise.resolve(view(clipboardOther.state));
    if (!retry && !clipboardOther && clipboardItems?.sequence === sequence)
      return Promise.resolve(view('ok'));
    // Tests: the window is never focused.
    if (!fake && !mainWindow.isFocused())
      return Promise.resolve(view(clipboardOther?.state ?? (clipboardItems ? 'ok' : 'loading')));
    clipboardReading ??= (async (): Promise<ClipboardView> => {
      const started = performance.now();
      const read = await clipboardGuard.read(25, retry);
      const ms = Math.round(performance.now() - started);
      let result: ClipboardView;
      if (read.kind === 'ok') {
        const items: ClipboardItemView[] = [];
        for (const item of read.items) {
          if (item.text !== null && item.text.trim() !== '')
            items.push({
              id: item.id,
              at: item.at,
              text: item.text,
              kind: clipboardKind(item.text),
            });
          else if (item.image) {
            // D-129: pictures as thumbnails (made once per item, kept while it is in the history).
            const thumb = await clipboardThumb(item.id);
            if (thumb) items.push({ id: item.id, at: item.at, text: '', kind: 'image', thumb });
          }
        }
        for (const id of clipboardThumbs.keys())
          if (!read.items.some((item) => item.id === id)) clipboardThumbs.delete(id);
        clipboardItems = { sequence, items };
        clipboardOther = null;
        result = view('ok', items);
      } else if (read.kind === 'denied') {
        // Not in front after all: the last items stay; read again next time.
        result = view(clipboardOther?.state ?? (clipboardItems ? 'ok' : 'loading'));
      } else {
        const state =
          read.kind === 'crashed'
            ? 'paused'
            : read.kind === 'off'
              ? (fake ? fake.clipboardPolicyOff === true : clipboardHistoryPolicyOff())
                ? 'policy'
                : 'off'
              : 'error';
        if (state === 'off' || state === 'policy') clipboardItems = null;
        clipboardOther = { state, sequence, at: Date.now() };
        result = view(state, state === 'error' ? (clipboardItems?.items ?? []) : []);
      }
      // The log says when the state changes (and every error), not every read.
      const said = read.kind === 'ok' ? `ok, ${result.items.length} items` : `${read.kind}`;
      if (said !== clipboardLogged || read.kind === 'unavailable') {
        clipboardLogged = said;
        log(
          `clipboard history: ${said}` +
            (read.kind === 'unavailable' ? ` (${read.reason})` : '') +
            `, ${ms} ms`,
        );
      }
      return result;
    })().finally(() => {
      clipboardReading = null;
    });
    return clipboardReading;
  };
  ipcMain.handle(Channels.mainClipboard, (event, retry: unknown): Promise<ClipboardView> | null =>
    owns(event.sender) ? clipboardView(retry === true) : null,
  );
  /** D-129: after a write the history is read again at the next ask (a delete keeps the number). */
  const clipboardStale = (): void => {
    clipboardItems = null;
    clipboardOther = null;
  };
  const clipboardItem = (id: unknown): ClipboardItemView | null =>
    typeof id === 'string' ? (clipboardItems?.items.find((item) => item.id === id) ?? null) : null;
  // D-129: a picture whole, as PNG (inserted as a pasted picture, captured, kept for Undo).
  ipcMain.handle(Channels.mainClipboardImage, async (event, id: unknown) => {
    if (!owns(event.sender) || clipboardItem(id)?.kind !== 'image') return null;
    const png = await clipboardPng(id as string);
    return png ? new Uint8Array(png) : null;
  });
  // D-129: Copy: the item becomes the clipboard's content again as Win+V's pick does (no new
  // entry); the only clipboard writes are on the user's explicit actions. Tests see the call.
  ipcMain.handle(Channels.mainClipboardCopy, async (event, id: unknown) => {
    if (!owns(event.sender) || !clipboardItem(id)) return 'gone';
    const hooks = e2eHooks();
    let done: 'ok' | 'gone' | 'failed' | null;
    if (hooks) {
      hooks.madeCurrent = [...(hooks.madeCurrent ?? []), id as string];
      done = 'ok';
    } else done = await clipboardGuard.act(() => makeHistoryItemCurrent(id as string));
    log(`clipboard: an item made current (${done ?? 'paused'})`);
    clipboardStale();
    return done ?? 'failed';
  });
  // D-129: Delete, also from Win+V (pinned or not); Undo adds it back as the newest item. What
  // Undo needs is kept in memory only, and only while it is offered.
  const clipboardUndo = new Map<
    string,
    { readonly text?: string; readonly png?: Buffer; readonly timer: NodeJS.Timeout }
  >();
  const UNDO_KEPT_MS = 10_000;
  ipcMain.handle(Channels.mainClipboardDelete, async (event, id: unknown) => {
    const item = owns(event.sender) ? clipboardItem(id) : null;
    if (!item) return null;
    const png = item.kind === 'image' ? await clipboardPng(item.id) : null;
    if (item.kind === 'image' && !png) return null;
    const hooks = e2eHooks();
    let deleted: boolean | null;
    if (hooks) {
      const held = hooks.clipboardHistory;
      deleted = held?.kind === 'ok' && held.items.some((each) => each.id === item.id);
      if (held?.kind === 'ok' && deleted) {
        hooks.clipboardHistory = {
          kind: 'ok',
          items: held.items.filter((each) => each.id !== item.id),
        };
        hooks.clipboardSequence = (hooks.clipboardSequence ?? 0) + 1;
      }
    } else deleted = await clipboardGuard.act(() => deleteHistoryItem(item.id));
    log(`clipboard: an item deleted (${deleted === true ? 'done' : 'not there'})`);
    clipboardStale();
    if (deleted !== true) return null;
    const token = randomUUID();
    const timer = setTimeout(() => clipboardUndo.delete(token), UNDO_KEPT_MS);
    clipboardUndo.set(token, png ? { png, timer } : { text: item.text, timer });
    return token;
  });
  ipcMain.handle(Channels.mainClipboardRestore, async (event, token: unknown) => {
    const kept = owns(event.sender) && typeof token === 'string' ? clipboardUndo.get(token) : null;
    if (!kept) return false;
    clipboardUndo.delete(token as string);
    clearTimeout(kept.timer);
    const hooks = e2eHooks();
    if (hooks) hooks.restored = [...(hooks.restored ?? []), kept.text ?? 'picture'];
    else if (kept.png)
      await clipboard.write([
        new ClipboardItem({
          'image/png': new Blob([new Uint8Array(kept.png)], { type: 'image/png' }),
        }),
      ]);
    else if (kept.text !== undefined) await clipboard.writeText(kept.text);
    log('clipboard: a deleted item added back');
    clipboardStale();
    return true;
  });
  // D-129: Clear all, as Win+V's (pinned items are kept); no undo, confirmed in the section.
  ipcMain.handle(Channels.mainClipboardClear, async (event) => {
    if (!owns(event.sender)) return false;
    const hooks = e2eHooks();
    let cleared: boolean | null;
    if (hooks) {
      hooks.clipboardHistory = { kind: 'ok', items: [] };
      hooks.clipboardSequence = (hooks.clipboardSequence ?? 0) + 1;
      cleared = true;
    } else cleared = await clipboardGuard.act(() => clearHistory());
    log(`clipboard: history cleared (${cleared === true ? 'done' : 'not done'})`);
    clipboardStale();
    return cleared === true;
  });
  ipcMain.handle(Channels.mainClipboardSettings, (event) => {
    if (!owns(event.sender)) return;
    const hooks = e2eHooks();
    if (hooks) hooks.opened.push('ms-settings:clipboard');
    else void shell.openExternal('ms-settings:clipboard');
  });
  ipcMain.handle(Channels.mainResetTips, async (event) => {
    if (!owns(event.sender)) return;
    tips.reset();
    tipsThisSession = [];
    await settingsFile.update({ tipsOff: false });
    log('tips reset');
  });
  ipcMain.handle(Channels.mainLists, (event) =>
    owns(event.sender) ? workspace.summaries(new Date()) : [],
  );
  ipcMain.handle(Channels.mainView, (event, id: unknown) =>
    owns(event.sender) && typeof id === 'string'
      ? gate.seal(workspace.view(id, new Date()), windowOf(event.sender) ?? 'mini')
      : null,
  );
  ipcMain.handle(Channels.mainToggle, (event, id: unknown, key: unknown) =>
    owns(event.sender) && typeof id === 'string' && typeof key === 'string'
      ? workspace.toggleDone(id, key, new Date()).catch((error: unknown) => {
          log(`could not change the task: ${String(error)}`);
          return null;
        })
      : null,
  );
  /** D-116: the walkthrough's steps 3 and 4: shorthand typed, a reminder set. */
  const tourChange = (change: ListChange, now: Date): void => {
    if (!tour.running) return;
    if (change.kind === 'many') for (const each of change.changes) tourChange(each, now);
    else if (change.kind === 'add') {
      const parsed = workspace.parse(
        {
          text: change.text,
          chooseNewList: change.chooseNewList ?? false,
          ...(change.picked && { picked: change.picked }),
        },
        now,
      );
      if (parsed.counts.priority + parsed.counts.reminder + parsed.counts.list > 0)
        tourEvent('shorthand');
      // (A time typed in step 3 is that step's; step 4 is still to be seen.)
      if (parsed.reminder && tour.currentStep !== 2) tourEvent('reminder');
    } else if (change.kind === 'reminder') tourEvent('reminder');
  };
  ipcMain.handle(Channels.mainChange, async (event, id: unknown, change: unknown) => {
    if (!owns(event.sender) || typeof id !== 'string' || typeof change !== 'object' || !change)
      return null;
    const now = new Date();
    const outcome = await workspace
      .change(id, change as ListChange, now)
      .catch((error: unknown) => {
        log(`could not change the list: ${String(error)}`);
        return null;
      });
    if (outcome) tourChange(change as ListChange, now);
    return outcome;
  });
  // UI-08: a text field's menu in any Flint window; the command runs on that window.
  ipcMain.on(Channels.editCommand, (event, command: unknown) => {
    const contents = event.sender;
    if (command === 'cut') contents.cut();
    else if (command === 'copy') contents.copy();
    else if (command === 'paste') contents.paste();
    else if (command === 'pasteAndMatchStyle') contents.pasteAndMatchStyle();
    else if (command === 'selectAll') contents.selectAll();
  });
  ipcMain.on(Channels.mainOpenLink, (event, href: unknown) => {
    if (!owns(event.sender) || typeof href !== 'string' || !isOpenableLink(href)) return;
    // Tests never open a browser on the machine running them.
    const hooks = e2eHooks();
    if (hooks) hooks.opened.push(href);
    else void shell.openExternal(href);
  });
  /**
   * SPACE-07 (D-190): a list leaving Personal for a space leaves personal Google Drive sync as
   * "Stop syncing on this PC" (SYNC-01): its file in Drive and the other devices' copies stay. A
   * synced list that simply disappeared from Personal would read as deleted, and go to Drive's
   * trash and every other device's Trash. Back in Personal it syncs again if it did before (D-224 Q5).
   */
  /** SPACE-07: how long a moved list's toast offers Undo (the main window's 5 s), and a margin. */
  const MOVE_UNDO_MS = 6_000;
  const moveToSpaceKeepingSync = async (
    id: string,
    target: string,
    now: Date,
  ): Promise<ListOutcome> => {
    // Only a move that will happen stops syncing (a refused one leaves it as it was, review of
    // preview 3). Stopped and saved first, waiting only for a round already running (never
    // starting one: preview 3 found the move waiting for a whole Drive round); the round that tells
    // Drive runs after the move, unawaited.
    const leaving =
      sync &&
      target !== 'personal' &&
      workspace.spaceOfList(id) === 'personal' &&
      workspace.moveToSpaceProblem(id, target) === null;
    // SPACE-07: a synced space's upload waits until the move's toast (and its Undo) is gone.
    if (target !== 'personal') spaceHub?.service.hold(target, MOVE_UNDO_MS);
    if (!leaving) return workspace.moveToSpace(id, target, now);
    // (Your other devices get it from the space, when that syncs: D-224 Q5.)
    const wasSynced = await sync.stopHereBeforeMove(
      id,
      (await spaceHub?.syncs(target)) === true ? target : null,
    );
    let as = id;
    try {
      const moved = await workspace.moveToSpace(id, target, now);
      if (moved.ok) as = moved.listId;
      return moved;
    } finally {
      // Refused or failed after the stop: it syncs again as before (the review of preview 3).
      sync.afterMove(id, wasSynced, workspace.syncPath(id) !== null, as);
    }
  };
  ipcMain.handle(Channels.mainListAction, async (event, action: unknown) => {
    if (!owns(event.sender) || typeof action !== 'object' || action === null) return null;
    const request = action as ListAction;
    const now = new Date();
    // NOTE-11: a task list or a shared space would show a locked note's text (a copy is locked too).
    if (
      (request.kind === 'convert' || request.kind === 'moveToSpace') &&
      !(await lockAllows(request.id))
    )
      return { ok: false, problem: '' };
    const run =
      request.kind === 'new'
        ? request.group
          ? workspace.newListInGroup(
              request.name,
              request.mode,
              request.group,
              now,
              typeof request.space === 'string' ? request.space : undefined,
            )
          : workspace.newList(
              request.name,
              request.mode,
              now,
              typeof request.space === 'string' ? request.space : undefined,
            )
        : request.kind === 'rename'
          ? // NOTE-08, D-99: renaming a quick note gives it its title (a normal note).
            workspace.summaries(now).some((list) => list.id === request.id && list.quick)
            ? workspace.titleQuickNote(request.id, request.name, now)
            : workspace.renameList(request.id, request.name, now)
          : request.kind === 'duplicate'
            ? workspace.duplicateList(request.id, now)
            : request.kind === 'convert'
              ? workspace.convertList(request.id, request.mode, now)
              : request.kind === 'deleteMany'
                ? workspace.deleteLists(request.ids, now)
                : request.kind === 'moveToSpace'
                  ? moveToSpaceKeepingSync(request.id, String(request.space), now)
                  : workspace.deleteList(request.id, now);
    return run
      .then((outcome) => {
        // D-122: the walkthrough's step 4: a named list or note, or a quick note given a title.
        return outcome;
      })
      .catch((error: unknown) => {
        log(`list action failed: ${String(error)}`);
        return { ok: false, problem: 'Flint could not change the file' } as const;
      });
  });
  // SPACE-01: each attach call may name the list it is for; the file goes to its space's attachments/.
  ipcMain.handle(Channels.mainAttach, (event, bytes: unknown, type: unknown, listId: unknown) =>
    owns(event.sender) && bytes instanceof Uint8Array && typeof type === 'string'
      ? workspace
          .saveImage(bytes, type, new Date(), typeof listId === 'string' ? listId : null)
          .catch((error: unknown) => {
            log(`could not save the image: ${String(error)}`);
            return null;
          })
      : null,
  );
  // MEDIA-01, MEDIA-03, D-84: a dragged or pasted file: copied in, or linked when it's large.
  ipcMain.handle(
    Channels.mainAttachFile,
    (event, path: unknown, listId: unknown): Promise<AttachOutcome | null> =>
      owns(event.sender) && typeof path === 'string'
        ? attachFile(path, attachFolder(listId), new Date())
        : Promise.resolve(null),
  );
  ipcMain.handle(
    Channels.mainCopyIntoFlint,
    (event, link: unknown, listId: unknown): Promise<AttachOutcome | null> =>
      owns(event.sender) && typeof link === 'string'
        ? copyIntoFlint(link, attachFolder(listId), new Date())
        : Promise.resolve(null),
  );
  ipcMain.handle(Channels.mainAttachmentExists, async (event, link: unknown) => {
    if (!owns(event.sender) || typeof link !== 'string') return false;
    const path = attachmentPath(link);
    return path
      ? stat(path).then(
          (info) => info.isFile(),
          () => false,
        )
      : false;
  });
  // D-84: opens an attachment in its default app: media and documents only; programs and scripts
  // never; anything else after asking.
  // MEDIA-02, D-87: a picture's menu. Only pictures: never a program (D-84).
  ipcMain.handle(Channels.mainImageAction, async (event, source: unknown, action: unknown) => {
    if (!owns(event.sender) || typeof source !== 'string') return false;
    if (action !== 'copy' && action !== 'show' && action !== 'open') return false;
    const path = /^app:\/\//i.test(source)
      ? (mediaFile(source) ?? resolveLinkedFile(source))
      : attachmentPath(source);
    // D-89: Show in folder works for any attachment; copying and opening here, for pictures.
    if (!path || (action !== 'show' && fileKind(path) !== 'image')) return false;
    const exists = await stat(path).then(
      (info) => info.isFile(),
      () => false,
    );
    if (!exists) return false;
    if (action === 'copy') {
      const image = nativeImage.createFromPath(path);
      if (image.isEmpty()) return false;
      // Electron 45's clipboard: W3C-style items (as a PNG, which every app pastes).
      await clipboard.write([
        new ClipboardItem({
          'image/png': new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' }),
        }),
      ]);
      return true;
    }
    // Tests never open Explorer or an app on the machine running them.
    const hooks = e2eHooks();
    if (hooks) {
      hooks.opened.push(`${action}:${path}`);
      return true;
    }
    if (action === 'show') shell.showItemInFolder(path);
    else return (await shell.openPath(path)) === '';
    return true;
  });
  ipcMain.handle(Channels.mainOpenAttachment, async (event, link: unknown) => {
    if (!owns(event.sender) || typeof link !== 'string') return 'refused';
    const path = attachmentPath(link);
    if (!path) return 'refused';
    const exists = await stat(path).then(
      (info) => info.isFile(),
      () => false,
    );
    if (!exists) return 'missing';
    const rule = openRule(path);
    if (rule === 'never') return 'refused';
    if (rule === 'ask') {
      const answer = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        buttons: ['Open', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'Open file',
        message: `Open “${path.split(/[\\/]/).pop() ?? path}”?`,
        detail:
          'Flint opens pictures, videos and documents by itself. This is another kind of file.',
      });
      if (answer.response !== 0) return 'cancelled';
    }
    // Tests never open a file's app on the machine running them.
    const hooks = e2eHooks();
    if (hooks) {
      hooks.opened.push(path);
      return 'opened';
    }
    const problem = await shell.openPath(path);
    return problem === '' ? 'opened' : 'refused';
  });
  // NAV-07, D-83, D-85: the context panel's "Up next": pins, reminders, recent captures.
  ipcMain.handle(Channels.mainUpNext, (event) =>
    owns(event.sender)
      ? upNext({ reminders: workspace.reminderTasks(), ...workspace.panelTasks() }, new Date())
      : [],
  );
  // NOTE-06, D-84: a note in monospace, on this machine.
  ipcMain.handle(Channels.mainNoteMono, async (event, id: unknown, on: unknown) => {
    if (!owns(event.sender) || typeof id !== 'string' || typeof on !== 'boolean') return;
    await workspace.setMono(id, on);
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send(Channels.mainChanged);
  });
  // NOTE-09, D-141: a note in Source mode, on this machine; from the main window or mini.
  ipcMain.handle(Channels.mainNoteSource, async (event, id: unknown, on: unknown) => {
    if (!owns(event.sender) || typeof id !== 'string' || typeof on !== 'boolean') return;
    await workspace.setSource(id, on);
    toWindows(Channels.mainChanged);
  });
  // NOTE-07, D-84: the user's link patterns, for titles, bodies and notes.
  ipcMain.handle(Channels.mainLinkPatterns, (event) =>
    owns(event.sender) ? settingsFile.current.linkPatterns : [],
  );
  // NOTE-07, D-104: saved from Settings → Links (the tolerant reader keeps only usable ones).
  ipcMain.handle(Channels.mainSaveLinkPatterns, async (event, patterns: unknown) => {
    if (!owns(event.sender)) return null;
    const kept = readLinkPatterns(patterns);
    await settingsFile.update({ linkPatterns: kept });
    return kept;
  });
  // D-105: the built-ins turned off; and how much a pattern would link in the lists and notes.
  ipcMain.handle(Channels.mainBuiltInLinksOff, (event) =>
    owns(event.sender) ? settingsFile.current.builtInLinksOff : [],
  );
  ipcMain.handle(Channels.mainSetBuiltInLinksOff, async (event, off: unknown) => {
    if (!owns(event.sender) || !Array.isArray(off)) return null;
    const kept = off.filter((id): id is string => typeof id === 'string');
    await settingsFile.update({ builtInLinksOff: kept });
    return kept;
  });
  // APP-03, D-106: Quit Flint from the palette (explicit, as the tray's).
  ipcMain.on(Channels.mainQuit, (event) => {
    if (owns(event.sender)) quitFlint();
  });
  // NAV-01, D-106: the Ctrl+K palette's search.
  ipcMain.handle(Channels.mainSearch, async (event, query: unknown, scope: unknown) => {
    if (!owns(event.sender) || typeof query !== 'string' || query.trim() === '') return [];
    if (scope === 'trash') return searchTrash(await workspace.trashView(), query);
    const now = new Date();
    const views = workspace
      .summaries(now)
      // (NOTE-11: a locked note is found by its title only, also while it is open.)
      .map((list) => gate.seal(workspace.view(list.id, now), 'mini'))
      .filter((view): view is ListView => view !== null);
    return searchLists(views, query);
  });
  ipcMain.handle(Channels.mainCountLinkMatches, (event, pattern: unknown) => {
    if (!owns(event.sender)) return 0;
    const compiled = compileLinkPatterns(readLinkPatterns([pattern]));
    if (compiled.length === 0) return 0;
    let count = 0;
    for (const text of workspace.texts()) count += findShortForms(text, compiled).length;
    return count;
  });
  // NOTE-02, D-82: Insert ▸ Image: a picture from the file picker, copied into attachments/.
  ipcMain.handle(Channels.mainPickImage, async (event, listId: unknown) => {
    if (!owns(event.sender)) return null;
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Insert image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
    });
    const file = picked.filePaths[0];
    if (picked.canceled || !file) return null;
    const type = PICKED_TYPES[extname(file).toLowerCase()];
    if (!type) return null;
    try {
      return await workspace.saveImage(
        new Uint8Array(await readFile(file)),
        type,
        new Date(),
        typeof listId === 'string' ? listId : null,
      );
    } catch (error) {
      log(`could not insert the image: ${String(error)}`);
      return null;
    }
  });
  /** SPACE-02: a space's ID from a window (Personal for anything else). */
  const spaceArg = (space: unknown): string | undefined =>
    typeof space === 'string' && space !== 'personal' ? space : undefined;
  ipcMain.handle(Channels.mainSidebar, (event, space: unknown) =>
    owns(event.sender) ? workspace.sidebar(spaceArg(space)) : null,
  );
  ipcMain.handle(Channels.mainSidebars, (event) =>
    owns(event.sender) ? workspace.sidebars() : null,
  );
  // S3a: the spaces hub and the accounts it uses are made with sync, below.
  let spaceHub: SpaceHub | null = null;
  /**
   * D-190 Q12, Q26 (S3c): which spaces agents may change. A space someone else is or was ever in
   * is read-only for them unless Space settings allows changes (a forged "left" mark in
   * people.json can't open it: the S3 review); one Flint doesn't know yet (a synced space before
   * the hub has read it, or a read that failed) is read-only too: never open by default.
   */
  let sharedSpaces = new Set<string>();
  let knownSpaces = new Set<string>();
  const refreshSharedSpaces = async (): Promise<void> => {
    try {
      const linked = new Set(
        (await linkedSpaces(app.getPath('userData'))).map((link) => link.space),
      );
      const known = new Set(
        workspace
          .spaces()
          .filter((space) => space.id !== 'personal' && !linked.has(space.id))
          .map((space) => space.id),
      );
      const shared = new Set<string>();
      if (spaceHub) {
        for (const space of await spaceHub.details()) known.add(space.id);
        for (const space of await spaceHub.everShared()) shared.add(space);
      }
      knownSpaces = known;
      sharedSpaces = shared;
    } catch (error) {
      log(`spaces: agents' view of the spaces wasn't read: ${String(error)}`);
    }
  };
  void refreshSharedSpaces();
  const agentSpaces = (): ReadonlyMap<string, AgentSpace> =>
    agentSpacesOf({
      spaces: workspace.spaces(),
      choices: settingsFile.current.agentsSpaces,
      known: knownSpaces,
      shared: sharedSpaces,
    });
  let spaceAccounts: AccountStore | null = null;
  /** The last invite made per space: what the share sheet sends (main keeps the URLs). */
  const lastInvite = new Map<string, Extract<InviteOutcome, { ok: true }>>();
  let lastOffers: SpaceOffer[] = [];
  /** D-195: your other devices' own spaces come here by themselves, and the window says so. */
  const lookForOwn = async (): Promise<void> => {
    const added = (await spaceWork(() => spaceHub?.bringOwn()).catch(() => [])) ?? [];
    if (added.length > 0 && !mainWindow.isDestroyed())
      mainWindow.webContents.send(Channels.mainSpacesArrived, added);
  };
  let ownTimer: ReturnType<typeof setTimeout> | null = null;
  /** Soon, once for what happens together (a new space's files come one after another). */
  const lookForOwnSoon = (): void => {
    ownTimer ??= setTimeout(
      () => {
        ownTimer = null;
        void lookForOwn();
      },
      syncHooks ? 200 : 2_000,
    );
  };
  // SPACE-01, SPACE-05, SPACE-10 (D-190 Q14, Q18, Q19, Q23; S3a): the spaces with their kind,
  // people and sync; New space of each kind; invites; spaces from your other devices; accounts.
  ipcMain.handle(Channels.mainSpaces, async (event) => (owns(event.sender) ? spaceViews() : null));
  ipcMain.handle(Channels.mainNewSpace, async (event, request: unknown) => {
    if (!owns(event.sender) || !isNewSpaceRequest(request)) return null;
    if (!spaceHub) return { ok: false, problem: 'Spaces aren’t available in this build' };
    const made = await spaceWork(() => spaceHub?.createSpace(request)).catch((error: unknown) => {
      log(`new space failed: ${String(error)}`);
      return { ok: false, problem: 'Flint could not make the space' } as const;
    });
    if (!made || !made.ok) return made ?? null;
    if (made.invite?.ok) lastInvite.set(made.space, made.invite);
    if (made.invite?.ok && made.invite.shared.length > 0) sharedSpaces.add(made.space);
    const space = (await spaceViews()).find((each) => each.id === made.space);
    return space
      ? { ok: true, space, ...(made.invite && { invite: inviteView(made.invite) }) }
      : null;
  });
  ipcMain.handle(
    Channels.mainSpaceInvite,
    async (event, space: unknown, people: unknown, note: unknown) => {
      if (!owns(event.sender) || !spaceHub || typeof space !== 'string' || typeof note !== 'string')
        return null;
      if (!Array.isArray(people) || !people.every((each) => typeof each === 'string')) return null;
      const outcome = await spaceWork(() => spaceHub?.invite(space, people, note));
      if (!outcome) return null;
      if (outcome.ok) lastInvite.set(space, outcome);
      // D-190 Q12, Q26: agents only read it from the invite on, unless Space settings says else.
      if (outcome.ok && outcome.shared.length > 0) sharedSpaces.add(space);
      return inviteView(outcome);
    },
  );
  ipcMain.handle(Channels.mainSpaceShareOut, async (event, space: unknown, how: unknown) => {
    if (!owns(event.sender) || typeof space !== 'string') return false;
    const invite = lastInvite.get(space);
    if (!invite) return false;
    // Only what main made: Gmail's compose page, or the invite's own text (D-190 Q19).
    if (how === 'gmail') {
      if (syncHooks) syncHooks.opened.push(invite.gmail);
      else void shell.openExternal(invite.gmail);
      return true;
    }
    if (how === 'copy') {
      const text = invite.email.body;
      if (testHooks) (testHooks.copied ??= []).push(text);
      else await clipboard.writeText(text);
      return true;
    }
    return false;
  });
  ipcMain.handle(Channels.mainSpaceSync, async (event, space: unknown, account: unknown) => {
    if (
      !owns(event.sender) ||
      !spaceHub ||
      typeof space !== 'string' ||
      typeof account !== 'string'
    )
      return null;
    return spaceWork(() => spaceHub?.syncSpace(space, account));
  });
  ipcMain.handle(Channels.mainSpaceOffers, async (event) => {
    if (!owns(event.sender) || !spaceHub) return [];
    await lookForOwn();
    const offers = await spaceWork(() => spaceHub?.offers());
    lastOffers = offers ?? [];
    return lastOffers.map(({ space, name, account, removed }) => {
      const { provider, address } = readAccountKey(account);
      return { space, name, account: address, provider, removed };
    });
  });
  ipcMain.handle(Channels.mainSpaceAddOffer, async (event, space: unknown) => {
    if (!owns(event.sender) || !spaceHub || typeof space !== 'string') return null;
    const offer = lastOffers.find((each) => each.space === space);
    if (!offer) return { ok: false, problem: 'That space isn’t offered any more' };
    return spaceWork(() => spaceHub?.addOffer(offer));
  });
  // S3c (SPACE-08, D-190 Q13, Q14): Leave or remove a space, Remove from space, Share again.
  ipcMain.handle(Channels.mainSpaceLeave, async (event, space: unknown, keep: unknown) => {
    if (!owns(event.sender) || !spaceHub || typeof space !== 'string') return null;
    const how = (['space', 'personal', 'remove', 'here', 'here-anyway'] as const).find(
      (each) => each === keep,
    );
    if (how === undefined) return null;
    return spaceWork(() => spaceHub?.leave(space, how));
  });
  ipcMain.handle(Channels.mainSpaceRename, async (event, space: unknown, name: unknown) => {
    if (!owns(event.sender) || !spaceHub || typeof space !== 'string') return null;
    if (typeof name !== 'string' || name.length > 200) return null;
    return spaceWork(() => spaceHub?.rename(space, name));
  });
  ipcMain.handle(
    Channels.mainSpaceRemovePerson,
    async (event, space: unknown, address: unknown) => {
      if (!owns(event.sender) || !spaceHub || typeof space !== 'string') return null;
      if (typeof address !== 'string') return null;
      return spaceWork(() => spaceHub?.removePerson(space, address));
    },
  );
  ipcMain.handle(Channels.mainSpaceShareAgain, async (event, space: unknown, account: unknown) => {
    if (!owns(event.sender) || !spaceHub || typeof space !== 'string') return null;
    if (typeof account !== 'string') return null;
    return spaceWork(() => spaceHub?.shareAgain(space, account));
  });
  ipcMain.handle(Channels.mainSpaceAgents, async (event, space: unknown, canChange: unknown) => {
    if (!owns(event.sender) || typeof space !== 'string' || typeof canChange !== 'boolean')
      return false;
    if (!workspace.spaces().some((each) => each.id === space && each.id !== 'personal'))
      return false;
    await settingsFile.update({
      agentsSpaces: { ...settingsFile.current.agentsSpaces, [space]: canChange },
    });
    mainWindowSend(Channels.mainSpacesChanged);
    return true;
  });
  ipcMain.handle(Channels.mainAccounts, async (event) =>
    owns(event.sender) ? accountViews() : [],
  );
  // One sign-in at a time: another one asked for ends the one still waiting in the browser.
  let addingAccount: { cancel: () => void } | null = null;
  ipcMain.handle(
    Channels.mainAddAccount,
    async (event, provider: unknown, address: unknown): Promise<AddAccountOutcome | null> => {
      if (!owns(event.sender) || !spaceAccounts) return null;
      const hint = typeof address === 'string' ? address : undefined;
      addingAccount?.cancel();
      let mine: { cancel: () => void } | null = null;
      try {
        if (provider === 'microsoft') {
          const pending = microsoftSignIn(hint);
          mine = addingAccount = pending;
          const tokens = await pending.result;
          await connectMicrosoft(tokens);
          return { ok: true, email: tokens.address };
        }
        // The first Google account: nothing else lets the sign-in's requests through yet.
        spacesBusy++;
        const pending = syncConnection.signIn(hint);
        mine = addingAccount = pending;
        const signed = await pending.result.finally(() => spacesBusy--);
        await connectGoogle(signed);
        return { ok: true, email: signed.email };
      } catch (error) {
        if (error instanceof SignInCancelled) return { ok: false, problem: null };
        if (error instanceof NeedsAdmin) return { ok: false, problem: null, approval: error.link };
        log(`spaces: adding an account failed: ${String(error)}`);
        return { ok: false, problem: signInProblem(error) };
      } finally {
        if (addingAccount === mine) addingAccount = null;
      }
    },
  );
  ipcMain.handle(Channels.mainAddAccountCancel, (event) => {
    if (owns(event.sender)) addingAccount?.cancel();
  });
  ipcMain.handle(Channels.mainRemoveAccount, async (event, key: unknown) => {
    if (!owns(event.sender) || !spaceAccounts || typeof key !== 'string') return null;
    try {
      // The account your own lists sync with too: they stop here, and it goes with them.
      if (!(await sync?.disconnect(key))) await spaceAccounts.remove(key);
      oneDrives.delete(key);
      return true;
    } catch (error) {
      log(`disconnecting failed: ${String(error)}`);
      return false;
    } finally {
      await refreshAccounts();
    }
  });
  ipcMain.handle(Channels.mainSidebarAction, (event, action: unknown, space: unknown) => {
    if (!owns(event.sender) || typeof action !== 'object' || action === null) return null;
    return workspace
      .sidebarAction(action as SidebarAction, new Date(), false, spaceArg(space))
      .then((outcome) => {
        // D-122: step 4: a new group.
        return outcome;
      })
      .catch((error: unknown) => {
        log(`sidebar change failed: ${String(error)}`);
        return { ok: false, problem: 'Flint could not change the sidebar' } as const;
      });
  });
  ipcMain.handle(
    Channels.mainSaveNote,
    async (event, id: unknown, text: unknown, base: unknown) => {
      if (!owns(event.sender) || typeof id !== 'string' || typeof text !== 'string') return null;
      const now = new Date();
      const shown = typeof base === 'string' ? base : undefined;
      const outcome = await workspace.saveNote(id, text, now, shown).catch((error: unknown) => {
        log(`could not save the note: ${String(error)}`);
        return { ok: false, problem: 'Flint could not save the note' } as const;
      });
      return outcome;
    },
  );
  // D-201: what couldn't be saved: said to both windows; tried now, its text copied.
  tellUnsaved = (state) => toWindows(Channels.mainUnsavedChanged, state);
  const copyText = async (text: string): Promise<void> => {
    // D-93: tests never touch the real clipboard.
    const testing = e2eHooks();
    if (testing) (testing.copied ??= []).push(text);
    else await clipboard.writeText(text);
  };
  ipcMain.handle(Channels.mainUnsaved, (event) => (owns(event.sender) ? unsaved.state : null));
  ipcMain.handle(Channels.mainUnsavedAct, async (event, action: unknown) => {
    if (!owns(event.sender) || typeof action !== 'object' || action === null) return null;
    const { kind, id } = action as { kind?: unknown; id?: unknown };
    if (kind === 'retry') return workspace.retryUnwritten();
    if (typeof id !== 'string') return null;
    if (kind === 'seen') unsaved.seen(id);
    if (kind !== 'copy') return null;
    // (NOTE-11: a locked note's text only for its user.)
    if (!(await lockAllows(id))) return false;
    const text = unsaved.text(id);
    if (text !== null) await copyText(text);
    return text !== null;
  });
  // AGENT-01, D-198: Copy ID: only an ID (a short word), never text from a page.
  ipcMain.handle(Channels.mainCopyId, async (event, id: unknown) => {
    if (!owns(event.sender) || typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) return false;
    // D-93: tests never touch the real clipboard.
    const testing = e2eHooks();
    if (testing) (testing.copied ??= []).push(id);
    else await clipboard.writeText(id);
    return true;
  });
  ipcMain.handle(Channels.mainReserveId, (event) =>
    owns(event.sender) ? workspace.reserveId() : null,
  );
  /**
   * SPACE-07 (D-190): an Undo or Redo of Move to space that takes a list out of Personal stops
   * personal sync for it first, as the move itself does (outside the workspace's queue: a sync
   * round already running may need it).
   */
  const undoOrRedo = async (which: 'undo' | 'redo'): Promise<string | null> => {
    const leaving = sync ? workspace.leavesPersonal(which) : undefined;
    const now = new Date();
    const run = (): Promise<string | null> =>
      which === 'undo' ? workspace.undoLast(now) : workspace.redoLast(now);
    if (!leaving || !sync) return run();
    const wasSynced = await sync.stopHereBeforeMove(leaving);
    try {
      return await run();
    } finally {
      // Something else was undone meanwhile, or the step was refused: the list is still in
      // Personal and syncs again as before (the review of preview 3).
      sync.afterMove(leaving, wasSynced, workspace.syncPath(leaving) !== null);
    }
  };
  ipcMain.handle(Channels.mainUndo, (event) =>
    owns(event.sender)
      ? undoOrRedo('undo').catch((error: unknown) => {
          log(`undo failed: ${String(error)}`);
          return null;
        })
      : null,
  );

  ipcMain.handle(Channels.mainRedo, (event) =>
    owns(event.sender)
      ? undoOrRedo('redo').catch((error: unknown) => {
          log(`redo failed: ${String(error)}`);
          return null;
        })
      : null,
  );
  workspace.onChange(() => toWindows(Channels.mainChanged));
  // TODAY-01, D-85: completed pinned tasks lose their pin once their day is over. TASK-06, D-88:
  // with auto-archive on, old completed tasks go to the archive at the same moments.
  let archiveDays = settings.autoArchiveDays;
  const archive = (): Promise<number> =>
    archiveDays === null
      ? Promise.resolve(0)
      : workspace.archiveDone(new Date(), archiveDays).catch((error: unknown) => {
          log(`archive failed: ${String(error)}`);
          return 0;
        });
  // DATA-02, MEDIA-04, D-97: the trash's 30 days, and (at start-up only) orphaned attachments.
  let started = false;
  const unpin = (): Promise<unknown> => {
    const unpinned = workspace
      .unpinDone(new Date())
      .catch((error: unknown) => log(`unpin failed: ${String(error)}`));
    void archive();
    // NOTE-08, D-102: quick notes titled before today become normal notes.
    workspace
      .settleQuickNotes(new Date())
      .then((count) => {
        if (count > 0) log(`${count} titled quick note(s) became notes`);
      })
      .catch((error: unknown) => log(`quick notes not settled: ${String(error)}`));
    const orphans = !started;
    started = true;
    workspace
      .expireTrash(new Date(), orphans)
      .then(({ expired, orphans: removed }) => {
        if (expired > 0) log(`removed ${expired} item(s) older than 30 days from the trash`);
        if (removed.length > 0) log(`removed unused attachments: ${removed.join(', ')}`);
      })
      .catch((error: unknown) => log(`trash expiry failed: ${String(error)}`));
    return unpinned;
  };
  ipcMain.handle(Channels.mainAutoArchive, (event) => (owns(event.sender) ? archiveDays : null));
  // DATA-04, D-97: snapshots of the Flint folder in app data, taken every hour when something
  // changed (and a minute after start-up), kept as Q-05 says; restored from the Snapshots view.
  const snapshotStore = new SnapshotStore(
    folder.folder,
    join(dirname(app.getPath('logs')), 'snapshots'),
  );
  const snapshot = (): void => {
    snapshotStore
      .take(new Date())
      .then((taken) => {
        if (taken) log(`snapshot ${taken.id}`);
        return snapshotStore.prune(new Date(), {
          hourlyHours: settingsFile.current.keepHourlyHours,
          dailyDays: settingsFile.current.keepDailyDays,
        });
      })
      .catch((error: unknown) => log(`snapshot failed: ${String(error)}`));
  };
  const testHooks = e2eHooks();
  setTimeout(snapshot, testHooks ? 1000 : 60_000);
  // D-100: as often as Settings says (an hour by default).
  let snapshotTimer = setInterval(snapshot, settingsFile.current.snapshotEveryMinutes * 60_000);
  const reschedule = (): void => {
    clearInterval(snapshotTimer);
    snapshotTimer = setInterval(snapshot, settingsFile.current.snapshotEveryMinutes * 60_000);
  };
  if (testHooks)
    testHooks.snapshot = () => snapshotStore.take(new Date()).then((taken) => taken?.id ?? null);
  ipcMain.handle(Channels.mainSnapshots, (event) =>
    owns(event.sender) ? workspace.snapshots(snapshotStore) : [],
  );
  ipcMain.handle(Channels.mainSnapshotFiles, (event, id: unknown) =>
    owns(event.sender) && typeof id === 'string' ? workspace.snapshotFiles(snapshotStore, id) : [],
  );
  ipcMain.handle(Channels.mainSnapshotRestore, (event, id: unknown, path: unknown) =>
    owns(event.sender) && typeof id === 'string' && (typeof path === 'string' || path === null)
      ? workspace.restoreSnapshot(snapshotStore, id, path, new Date()).catch((error: unknown) => {
          log(`snapshot restore failed: ${String(error)}`);
          return null;
        })
      : null,
  );
  ipcMain.handle(Channels.mainSnapshotDiff, (event, id: unknown, path: unknown) =>
    owns(event.sender) && typeof id === 'string' && typeof path === 'string'
      ? workspace.snapshotDiff(snapshotStore, id, path)
      : null,
  );
  ipcMain.handle(
    Channels.mainSnapshotRestoreTasks,
    (event, id: unknown, path: unknown, keys: unknown) =>
      owns(event.sender) &&
      typeof id === 'string' &&
      typeof path === 'string' &&
      Array.isArray(keys) &&
      keys.every((key) => typeof key === 'string')
        ? workspace
            .restoreSnapshotTasks(snapshotStore, id, path, keys, new Date())
            .catch((error: unknown) => {
              log(`restoring tasks from a snapshot failed: ${String(error)}`);
              return null;
            })
        : null,
  );
  // APP-11, D-100: Settings: what it shows, and each change applied at once.
  const settingsView = (): SettingsView => {
    const current = settingsFile.current;
    return {
      startWithWindows: current.startWithWindows,
      notifications: current.notifications,
      reminderSound: current.reminderSound,
      hideNotificationText: current.hideNotificationText,
      rolloverPrompt: current.rolloverPrompt,
      autoArchiveDays: archiveDays,
      snapshotEveryMinutes: current.snapshotEveryMinutes,
      keepHourlyHours: current.keepHourlyHours,
      keepDailyDays: current.keepDailyDays,
      animationSpeed: current.animationSpeed,
      flintFolder: folder.folder,
      captureHotkey: current.captureHotkey,
      captureSelectionHotkey: current.captureSelectionHotkey,
      miniSelectionHotkey: current.miniSelectionHotkey,
      miniHotkey: current.miniHotkey,
      miniHideFromSharing: current.miniHideFromSharing,
      popupHideFromSharing: current.popupHideFromSharing,
      miniReminders: current.miniReminders,
      miniHoverOpens: current.miniHoverOpens,
      miniStartCollapsed: current.miniStartCollapsed,
      version: app.getVersion(),
      tipsOff: current.tipsOff,
      clipboardHistory: current.clipboardHistory,
      clipboardShowContents: current.clipboardShowContents,
      checkForUpdates: current.checkForUpdates,
    };
  };
  // APP-10, APP-15, D-117, D-119: what onboarding shows on this start, and the tour's progress.
  ipcMain.handle(Channels.mainOnboarding, (event): OnboardingState | null => {
    if (!owns(event.sender)) return null;
    const state: OnboardingState = {
      visible: mainWindow.isVisible(),
      tourFrom,
      interrupted: tourInterrupted,
      whatsNew:
        whatsNewDue && settingsFile.current.lastSeenVersion !== app.getVersion()
          ? whatsNewDue
          : null,
      version: app.getVersion(),
    };
    // Said once (a reloaded page doesn't say it again).
    tourInterrupted = false;
    return state;
  });
  /** D-233: the walkthrough's mini step brought the tab out (mini was hidden). */
  let tourTab = false;
  const endMiniStep = (over: boolean): void => {
    mini.setHint(false);
    // Hidden before the tour, and not opened in it: hidden again.
    const { mode, view } = mini.edge();
    if (over && tourTab && mode === 'tab' && view === 'collapsed') mini.hide();
    if (over) tourTab = false;
  };
  ipcMain.handle(Channels.mainTour, async (event, action: unknown): Promise<string | null> => {
    if (!owns(event.sender) || typeof action !== 'object' || action === null) return null;
    const { kind } = action as TourAction;
    if (kind === 'capture') {
      popup.show(epochNow());
      return null;
    }
    if (kind === 'mini') {
      if (!mini.visible()) {
        tourTab = true;
        mini.startCollapsed();
      }
      mini.setHint(true);
      return settingsFile.current.miniHoverOpens ? (mini.edge().tab?.side ?? 'right') : null;
    }
    endMiniStep(kind === 'end' || kind === 'remove');
    if (kind === 'start') {
      await tour.start(workspace.tourBaseline());
      tourFrom = 0;
      tourThisSession = true;
      log('walkthrough started');
    } else if (kind === 'step') {
      const { step } = action as Extract<TourAction, { kind: 'step' }>;
      if (typeof step === 'number' && Number.isInteger(step) && step >= 0) {
        await tour.step(step);
        tourFrom = step;
      }
    } else if (kind === 'end') {
      await tour.end();
      tourFrom = null;
      log('walkthrough ended');
    } else if (kind === 'remove') {
      const baseline = tour.baseline;
      const label = baseline ? await workspace.removeMadeSince(baseline, new Date()) : null;
      await tour.end();
      tourFrom = null;
      log(`walkthrough ended: ${label ?? 'nothing to remove'}`);
      return label;
    }
    return null;
  });
  ipcMain.handle(Channels.mainWhatsNewSeen, async (event) => {
    if (!owns(event.sender)) return;
    await settingsFile.update({ lastSeenVersion: app.getVersion() });
  });
  workspace.rolloverPrompt = settingsFile.current.rolloverPrompt;
  ipcMain.handle(Channels.mainSettings, (event) => (owns(event.sender) ? settingsView() : null));
  ipcMain.handle(Channels.mainSetSetting, async (event, change: unknown) => {
    if (!owns(event.sender) || typeof change !== 'object' || change === null) return null;
    const { key, value } = change as SettingChange;
    if (key === 'autoArchiveDays') {
      if (value !== null && (typeof value !== 'number' || !Number.isInteger(value) || value < 1))
        return settingsView();
      archiveDays = value;
      await settingsFile.update({ autoArchiveDays: value });
      void archive();
      return settingsView();
    }
    const before = settingsFile.current;
    await settingsFile.update({ [key]: value });
    const after = settingsFile.current;
    if (before[key] === after[key] && after[key] !== value) return settingsView();
    if (key === 'startWithWindows' && BUILD === 'installed')
      applyStartWithWindows(after.startWithWindows);
    if (key === 'rolloverPrompt') {
      workspace.rolloverPrompt = after.rolloverPrompt;
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send(Channels.mainChanged);
    }
    if (key === 'snapshotEveryMinutes') reschedule();
    // D-136: the automatic checks stop, or start again from the last check.
    if (key === 'checkForUpdates') updates?.automaticChanged();
    // D-109: left out of screen shares, or not, at once.
    if (key === 'miniHideFromSharing') mini.setHideFromSharing(after.miniHideFromSharing);
    if (key === 'popupHideFromSharing') hideFromSharing(after.popupHideFromSharing);
    if (key === 'keepHourlyHours' || key === 'keepDailyDays') snapshot();
    // D-110: both windows' motion follows it.
    if (key === 'animationSpeed')
      toWindows(Channels.mainAppearance, { animationSpeed: after.animationSpeed });
    log(`setting ${key} is now ${JSON.stringify(after[key])}`);
    return settingsView();
  });
  ipcMain.handle(Channels.mainSnapshotSpace, (event) =>
    owns(event.sender) ? snapshotStore.size() : 0,
  );
  ipcMain.handle(Channels.mainClearSnapshots, async (event) => {
    if (!owns(event.sender)) return 0;
    const removed = await snapshotStore.clearOld();
    log(`cleared ${removed} old snapshot(s)`);
    return removed;
  });
  ipcMain.handle(Channels.mainOpenFolder, async (event, which: unknown) => {
    if (!owns(event.sender)) return;
    const path = which === 'logs' ? app.getPath('logs') : which === 'flint' ? folder.folder : null;
    if (path) await shell.openPath(path);
  });
  /** D-97: the tray's Restore from a snapshot…: the main window, on the Snapshots view. */
  const showSnapshots = (): void => {
    showMain();
    const send = (): void => mainWindow.webContents.send(Channels.mainShowSnapshots);
    if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send);
    else send();
  };
  // DATA-07, D-104: changing the Flint folder: a folder chosen, then moved to, started fresh in,
  // or opened; Flint restarts on it (every watcher, reminder and timer starts clean).
  ipcMain.handle(Channels.mainChooseFolder, async (event) => {
    if (!owns(event.sender)) return null;
    let path = testHooks?.pickFolder || null;
    if (path === null) {
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: 'Choose a folder for Flint',
        defaultPath: dirname(folder.folder),
        properties: ['openDirectory', 'createDirectory'],
      });
      path = picked.canceled ? null : (picked.filePaths[0] ?? null);
    }
    if (path === null) return null;
    return { ...(await checkFolder(path, folder.folder)), current: folder.folder };
  });
  // TASK-18, D-151: Give to Claude. Flint hands Windows a claude:// link it builds itself from the
  // prompt and the folder; tests record it (and what would be copied) instead, and never ask
  // Windows whether Claude is installed.
  const claudeInstalled = (): boolean =>
    testHooks
      ? testHooks.claudeMissing !== true
      : app.getApplicationNameForProtocol('claude://') !== '';
  const currentClaudeState = (): Promise<ClaudeState> =>
    claudeState(settingsFile.current, folder.folder, claudeInstalled());
  ipcMain.handle(Channels.mainClaudeState, (event) =>
    owns(event.sender) ? currentClaudeState() : null,
  );
  ipcMain.handle(Channels.mainClaudeChooseFolder, async (event, near: unknown) => {
    if (!owns(event.sender)) return null;
    if (testHooks && 'pickClaudeFolder' in testHooks) return testHooks.pickClaudeFolder ?? null;
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose a folder for Claude',
      ...(isAbsoluteFolder(near) ? { defaultPath: near } : {}),
      properties: ['openDirectory'],
    });
    const path = picked.canceled ? null : (picked.filePaths[0] ?? null);
    return isAbsoluteFolder(path) ? path : null;
  });
  ipcMain.handle(Channels.mainClaudeSetFolder, async (event, list: unknown, path: unknown) => {
    if (!owns(event.sender) || typeof list !== 'string' || list === '') return null;
    if (path !== null && !isAbsoluteFolder(path)) return null;
    await settingsFile.update({
      claudeFolders: withFolder(settingsFile.current.claudeFolders, list, path),
    });
    return currentClaudeState();
  });
  ipcMain.handle(Channels.mainClaudeClearRecent, async (event) => {
    if (!owns(event.sender)) return null;
    await settingsFile.update({ claudeRecentFolders: [] });
    return currentClaudeState();
  });
  ipcMain.handle(Channels.mainGiveToClaude, async (event, value: unknown) => {
    if (!owns(event.sender)) return null;
    const request = readGiveRequest(value);
    if (!request) return null;
    const { outcome, changes } = await giveToClaude(request, () => settingsFile.current, {
      installed: claudeInstalled,
      open: async (url) => {
        // Only the link `planHandoff` built: claude://code/new, nothing else (D-151).
        if (!url.startsWith('claude://code/new?')) throw new Error('not a Claude link');
        if (testHooks) testHooks.opened.push(url);
        else await shell.openExternal(url);
      },
      copy: async (text) => {
        // D-93: tests never touch the real clipboard.
        if (testHooks) (testHooks.copied ??= []).push(text);
        else await clipboard.writeText(text);
      },
    });
    if (changes) await settingsFile.update(changes);
    log(`give to Claude: ${outcome}`);
    return outcome;
  });
  ipcMain.handle(Channels.mainFolderMoveProblem, (event) => {
    if (!owns(event.sender)) return null;
    const problem = moveProblem;
    moveProblem = null;
    return problem;
  });
  /** One change of the folder at a time; once it has worked, Flint restarts. */
  let changingFolder = false;
  ipcMain.handle(Channels.mainChangeFolder, async (event, path: unknown, how: unknown) => {
    if (changingFolder) return { ok: false, problem: 'Flint is changing its folder already.' };
    changingFolder = true;
    const outcome = await changeFolder(event, path, how).finally(() => {
      changingFolder = false;
    });
    changingFolder = outcome?.ok === true && !testHooks;
    return outcome;
  });
  const changeFolder = async (
    event: Electron.IpcMainInvokeEvent,
    path: unknown,
    how: unknown,
  ): Promise<FolderChangeOutcome | null> => {
    if (
      !owns(event.sender) ||
      typeof path !== 'string' ||
      !isAbsolute(path) ||
      (how !== 'move' && how !== 'fresh' && how !== 'open')
    )
      return null;
    const check = await checkFolder(path, folder.folder);
    if (check.refused) return { ok: false, problem: check.refused };
    if (how === 'open' && check.state !== 'flint')
      return { ok: false, problem: 'That folder has no Flint lists.' };
    if (how !== 'open' && check.state === 'flint')
      return { ok: false, problem: 'That folder already has Flint lists: open them instead.' };
    // D-201: a move copies the files as they are: what one of them hasn't got would stay behind.
    const leftBehind = async (): Promise<string | null> => {
      if (how !== 'move' || (await workspace.retryUnwritten())) return null;
      const names = workspace.unwrittenLists().map((each) => each.name);
      return `${named(names)} ${names.length > 1 ? 'aren’t' : 'isn’t'} saved yet, so the folder wasn’t moved. Try again in a moment.`;
    };
    const waiting = await leftBehind();
    if (waiting) return { ok: false, problem: waiting };
    // D-201: Flint restarts on the other folder: not with text that is nowhere on disk.
    if (!(await leaveForAnotherFolder()))
      return { ok: false, problem: 'Something isn’t saved yet, so the folder wasn’t changed.' };
    // A save still under way before is over now, and may have been refused.
    const refused = await leftBehind();
    if (refused) return { ok: false, problem: refused };
    if (how === 'move') {
      const clash = await clashes(folder.folder, path);
      if (clash)
        return {
          ok: false,
          problem: `“${clash}” is already there. Use a Flint subfolder instead.`,
        };
      // D-209: Flint goes on on this folder until it has restarted; the next start brings along
      // what was saved meanwhile, and only then uses the new one.
      const copied = await copyForMove(folder.folder, path, { record: moveRecord });
      if (!copied.ok) {
        log(`Flint folder not moved: ${copied.problem}`);
        return { ok: false, problem: `The folder wasn’t moved: ${copied.problem}.` };
      }
      log(`Flint folder copied to ${path}: ${copied.files} files, checked`);
    } else {
      if (how === 'fresh') await mkdir(path, { recursive: true });
      await useFolder(path);
    }
    // D-119: a walkthrough goes on after the restart (step 1's Change…: at step 2).
    if (tour.running) await tour.restartAt(Math.max(1, tour.currentStep));
    log(`Flint folder: ${path} (${how}); restarting`);
    if (testHooks) {
      testHooks.relaunched = path;
      return { ok: true };
    }
    // A moment for Settings to say so, then a new Flint on the new folder, back on Settings.
    setTimeout(() => {
      app.relaunch({
        args: [
          ...process.argv
            .slice(1)
            .filter((argument) => argument !== '--hidden' && argument !== '--show-settings'),
          '--show-settings',
        ],
      });
      app.quit();
    }, 900);
    return { ok: true };
  };
  // D-104: back from that restart: on Settings.
  if (process.argv.includes('--show-settings') && tourAtStart.from === null) {
    showMain();
    const send = (): void => mainWindow.webContents.send(Channels.mainShowSettings, 'general');
    if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send);
    else send();
  }
  if (testHooks) {
    testHooks.showSnapshots = () => showSnapshots();
    testHooks.exportTo = (path) => zipFolder(folder.folder, path);
  }
  // NOTE-08, D-99: quick notes: a new one, and an empty one left behind.
  ipcMain.handle(Channels.mainQuickNote, (event) =>
    owns(event.sender) ? workspace.newQuickNote(new Date()) : null,
  );
  ipcMain.handle(Channels.mainKeepQuickNote, (event, id: unknown) =>
    owns(event.sender) && typeof id === 'string'
      ? workspace.keepQuickNote(id, null, new Date())
      : null,
  );
  ipcMain.on(Channels.mainQuickNoteOpened, (event, id: unknown) => {
    if (owns(event.sender) && typeof id === 'string') workspace.quickNoteOpened(id);
  });
  ipcMain.handle(Channels.mainDiscardQuickNote, (event, id: unknown) =>
    // D-131: kept when a window has it open again by then (the main window went back, or mini).
    owns(event.sender) && typeof id === 'string'
      ? workspace.discardQuickNote(id, () => noteEditors.owner(id) === null)
      : false,
  );
  // D-99: Export, from Trash's header until Settings → Data (M8).
  ipcMain.handle(Channels.mainExport, (event) => (owns(event.sender) ? exportFolder() : undefined));
  /** DATA-05, D-97, D-99: Export Flint folder…: a zip where the user chooses. */
  const exportFolder = async (): Promise<void> => {
    const two = (value: number): string => String(value).padStart(2, '0');
    const now = new Date();
    const name = `Flint ${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}.zip`;
    const chosen = await dialog.showSaveDialog({
      title: workspace.summaries(now).some((list) => list.locked)
        ? 'Export Flint folder (locked notes are in it as plain files)'
        : 'Export Flint folder',
      defaultPath: join(app.getPath('documents'), name),
      filters: [{ name: 'Zip archive', extensions: ['zip'] }],
    });
    if (chosen.canceled || !chosen.filePath) return;
    try {
      const count = await zipFolder(folder.folder, chosen.filePath);
      log(`exported ${count} files to ${chosen.filePath}`);
      shell.showItemInFolder(chosen.filePath);
    } catch (error) {
      log(`export failed: ${String(error)}`);
      dialog.showErrorBox('Flint', `The Flint folder couldn't be exported: ${String(error)}`);
    }
  };
  /** DATA-05, D-198: Export as PDF…: one note, as it is saved now, where the user chooses. */
  ipcMain.handle(Channels.mainExportPdf, async (event, id: unknown) => {
    if (!owns(event.sender) || typeof id !== 'string') return null;
    await workspace.settled();
    const note = workspace.view(id, new Date());
    if (!note || note.mode !== 'note' || !(await lockAllows(id))) return null;
    const picked = testHooks
      ? { canceled: false, filePath: testHooks.savePdfTo }
      : await dialog.showSaveDialog(mainWindow, {
          title: 'Export as PDF',
          defaultPath: join(app.getPath('documents'), pdfName(note.name)),
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        });
    if (picked.canceled || !picked.filePath) return null;
    try {
      setLinkPatterns(settingsFile.current.linkPatterns);
      setBuiltInLinksOff(settingsFile.current.builtInLinksOff);
      await writeFile(picked.filePath, await printNote(note.name, note.noteText ?? ''));
      log('a note exported as a PDF');
      if (!testHooks) shell.showItemInFolder(picked.filePath);
      return { ok: true, message: `Saved ${basename(picked.filePath)}` };
    } catch (error) {
      log(`PDF export failed: ${String(error)}`);
      const busy = ['EBUSY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '');
      return {
        ok: false,
        message: busy
          ? 'That PDF is open in another app: close it there, or choose another name'
          : 'The PDF couldn’t be saved; see Flint’s log',
      };
    }
  });
  // DATA-02, TASK-06, D-97: the Trash view and what it does.
  ipcMain.handle(Channels.mainTrash, (event) =>
    owns(event.sender) ? workspace.trashView() : { deleted: [], archived: [] },
  );
  ipcMain.handle(Channels.mainTrashRestore, (event, id: unknown) =>
    owns(event.sender) && typeof id === 'string'
      ? workspace.restoreFromTrash(id, new Date()).catch((error: unknown) => {
          log(`restore from the trash failed: ${String(error)}`);
          return null;
        })
      : null,
  );
  ipcMain.handle(Channels.mainTrashPreview, (event, id: unknown) =>
    owns(event.sender) && typeof id === 'string' ? workspace.trashPreview(id) : null,
  );
  ipcMain.handle(Channels.mainTrashDelete, (event, id: unknown) =>
    owns(event.sender) && typeof id === 'string' ? workspace.deleteFromTrash(id) : false,
  );
  ipcMain.handle(Channels.mainTrashEmpty, (event) =>
    owns(event.sender) ? workspace.emptyTrash() : 0,
  );
  ipcMain.handle(Channels.mainArchiveRestore, (event, listId: unknown, key: unknown) =>
    owns(event.sender) && typeof listId === 'string' && typeof key === 'string'
      ? workspace.restoreArchived(listId, key, new Date()).catch((error: unknown) => {
          log(`restore from the archive failed: ${String(error)}`);
          return null;
        })
      : null,
  );
  // TODAY-02 (M6): the rollover prompt's answer; Clear's label for the toast.
  ipcMain.handle(Channels.mainTodayAnswer, (event, clear: unknown) =>
    owns(event.sender) ? workspace.todayAnswer(clear === true, new Date()) : null,
  );
  ipcMain.handle(Channels.mainSetAutoArchive, async (event, days: unknown) => {
    if (!owns(event.sender)) return 0;
    if (days !== null && (typeof days !== 'number' || !Number.isInteger(days) || days < 1))
      return 0;
    archiveDays = days;
    await settingsFile.update({ autoArchiveDays: days });
    return archive();
  });
  /**
   * D-107: the day change, at midnight itself (and checked every minute and on waking from sleep,
   * should the clock jump): done pins lose their pin, then the window reads every view again, so
   * Today shows the new day's rollover card and reminders at once, not up to two minutes later.
   */
  let pinDay = new Date().toDateString();
  void unpin();
  const newDay = (): void => {
    const day = new Date().toDateString();
    if (day === pinDay) return;
    pinDay = day;
    void unpin().finally(() => toWindows(Channels.mainChanged));
  };
  setInterval(newDay, 60_000).unref();
  const atMidnight = (): void => {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 200);
    setTimeout(() => {
      newDay();
      atMidnight();
    }, next.getTime() - now.getTime()).unref();
  };
  atMidnight();
  powerMonitor.on('resume', newDay);

  const drafts = new DraftFile(join(app.getPath('userData'), 'drafts.json'));
  await drafts.load();
  /** The follow-up message for the next popup open (D-26), and what its Undo reverts. */
  let notice: { readonly popup: PopupNotice; readonly undo: CreatedList | null } | null = null;
  /** D-198: set once the reminders run; called when your own lists start syncing on this PC. */
  let remindersJoined = (): void => undefined;
  let syncWasOn: boolean | null = null;
  /** What the popup's renderer last reported: does it hold anything (D-41)? */
  let popupHasContent = drafts.hasContent;

  /** What the popup shows when it opens (CAP-08, D-26, D-38, D-39). */
  /** CAP-12, D-198: the notes Note mode can add to, newest first, and today's latest quick one. */
  const popupNotes = (): Pick<PopupShown, 'notes' | 'latestNote'> => {
    const now = new Date();
    const all = workspace.summaries(now);
    return {
      notes: all
        // (NOTE-11: nothing is written into a note you can't see.)
        .filter((list) => list.mode === 'note' && !list.locked)
        .sort((a, b) => (b.made ?? 0) - (a.made ?? 0))
        .map((list) => ({
          id: list.id,
          label: list.quick?.label ?? list.name,
          quick: list.quick !== undefined,
          ...(list.made !== undefined && { made: list.made }),
        })),
      latestNote: workspace.latestQuickNote(now, all),
    };
  };
  const popupState = (): Omit<PopupShown, 'hotkeyAt'> => ({
    draft: drafts.draft,
    previousDraft: drafts.hasPrevious,
    attachments: drafts.attachments.map((attachment) => ({
      id: attachment.id,
      name: attachment.name,
      thumbnail: thumbnail(nativeImage.createFromPath(attachment.file)),
    })),
    notice: notice?.popup ?? null,
    lists: workspace.listInfos(),
    ...popupNotes(),
    linkPatterns: settingsFile.current.linkPatterns,
    builtInLinksOff: settingsFile.current.builtInLinksOff,
  });

  // AGENT-01 to AGENT-07 (D-185): AI agents reach Flint through its own operations, over a pipe
  // that exists only while they are turned on (Settings → AI agents).
  const agentPaths: SetupPaths = {
    resources: app.isPackaged ? process.resourcesPath : null,
    appPath: app.getAppPath(),
    userData: app.getPath('userData'),
    skillSource: app.isPackaged
      ? join(process.resourcesPath, 'skill', 'flint')
      : join(app.getAppPath(), 'resources', 'skill', 'flint'),
    version: app.getVersion(),
  };
  const agents = new AgentService({
    spaces: agentSpaces,
    userData: app.getPath('userData'),
    version: app.getVersion(),
    workspace: () => workspace,
    settings: () => settingsFile.current,
    saveSettings: async (patch) => {
      await settingsFile.update(patch);
      if (patch.linkPatterns) toWindows(Channels.mainChanged);
    },
    now: () => new Date(),
    changed: (keys, lists) => toWindows(Channels.mainAgentChanged, { keys, lists }),
    paused: (agent, limit) => {
      if (!mainWindow.isDestroyed())
        mainWindow.webContents.send(Channels.mainAgentsPaused, { agent, limit });
    },
    stateChanged: () => {
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send(Channels.mainAgentsChanged);
    },
    log,
  });
  // D-205: a larger Windows cursor stays as its user set it.
  void keepLargeCursor(app, () => webContents.getAllWebContents());
  void agents.start().catch((error: unknown) => log(`agents: start failed: ${String(error)}`));
  // AGENT-04: where Claude Code's skills are; a test run has its own home, never the user's.
  const testHome = testDataDirectory();
  const skillHome = testHome ? join(testHome, 'home') : homedir();
  // AGENT-04: a skill Flint installed for Claude Code follows Flint's version.
  if (!testDataDirectory())
    void updateInstalledSkill(agentPaths.skillSource).catch(() => undefined);
  // Q14: whether flint.exe's folder made it onto the user's PATH (the installer may skip it).
  // The 1.8.0 preview: the reason is said as it is (the note blamed length for a missing entry).
  let cliPathState: AgentsSettingsView['cli']['pathProblem'] = null;
  let cliOnPath: boolean | null = null;
  const checkCliPath = (): Promise<void> =>
    new Promise((resolve) => {
      if (!agentPaths.resources) {
        resolve();
        return;
      }
      // By its full path (D-185 security review M5): never a reg.exe from the current folder.
      execFile(
        join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'reg.exe'),
        ['query', 'HKCU\\Environment', '/v', 'Path'],
        (error, stdout) => {
          const line = error
            ? ''
            : (stdout.split(/\r?\n/).find((each) => /^\s+path\s+REG_/i.test(each)) ?? '');
          const value = line.replace(/^\s+\S+\s+REG_\w+\s{4}/, '');
          cliOnPath = value
            .toLowerCase()
            .split(';')
            .some(
              (item) =>
                item.trim().replace(/[\\/]+$/, '') ===
                join(agentPaths.resources ?? '', 'bin').toLowerCase(),
            );
          cliPathState = cliOnPath ? null : value.length >= 8000 ? 'too-long' : 'missing';
          resolve();
        },
      );
    });
  void checkCliPath();
  const agentsView = async (): Promise<AgentsSettingsView> => {
    const view = agents.view();
    const summaries = workspace.summaries(new Date());
    const groups = workspace.sidebarManual().filter((item) => item.kind === 'group');
    const skill = await installedSkill(skillHome).catch(() => null);
    return {
      ...view,
      presets: LIMIT_PRESETS,
      hidden: view.hidden.flatMap((id): AgentsSettingsView['hidden'][number][] => {
        const list = summaries.find((each) => each.id === id);
        if (list)
          return [{ id, name: list.name, kind: list.mode === 'note' ? 'note' : 'list' } as const];
        const group = groups.find((each) => each.id === id);
        return group?.kind === 'group' ? [{ id, name: group.name, kind: 'group' } as const] : [];
      }),
      cli: { path: cliPath(agentPaths), onPath: cliOnPath, pathProblem: cliPathState },
      claudeCodeCommand: claudeCodeCommand(agentPaths),
      skill: {
        installed: skill?.version ?? null,
        ours: skill?.ours ?? false,
        bundled: await skillVersion(agentPaths.skillSource),
      },
    };
  };
  ipcMain.handle(Channels.mainAgents, (event) =>
    event.sender === mainWindow.webContents ? agentsView() : null,
  );
  ipcMain.handle(Channels.mainAgentsAct, async (event, action: AgentsAction) => {
    if (event.sender !== mainWindow.webContents || typeof action !== 'object' || action === null)
      return null;
    const hooks = e2eHooks();
    const open = async (link: string): Promise<boolean> => {
      if (hooks) {
        hooks.opened.push(link);
        return true;
      }
      return shell.openExternal(link).then(
        () => true,
        () => false,
      );
    };
    const outcome = async (): Promise<AgentsActionOutcome> => {
      switch (action.kind) {
        case 'on':
          await agents.setOn(action.on === true);
          return { ok: true };
        case 'readOnly':
          await agents.setReadOnly(action.readOnly === true);
          return { ok: true };
        case 'limits':
          if (!isPreset(action.preset)) return { ok: false };
          await agents.setLimits(action.preset);
          return { ok: true };
        case 'pause':
          await agents.pause();
          return { ok: true };
        case 'resume':
          await agents.resume();
          return { ok: true };
        case 'undo': {
          const undone = await agents.undo(typeof action.id === 'string' ? action.id : undefined);
          if (!undone) return { ok: false, message: 'Nothing to undo' };
          toWindows(Channels.mainChanged);
          return {
            ok: true,
            message:
              undone.skipped > 0
                ? `Undone, except ${undone.skipped} ${undone.skipped === 1 ? 'item' : 'items'} changed since`
                : 'Undone',
          };
        }
        case 'hide':
          if (typeof action.id !== 'string') return { ok: false };
          await agents.hide(action.id, action.hide === true);
          toWindows(Channels.mainChanged);
          return { ok: true };
        case 'connect': {
          if (action.app === 'claude-desktop') {
            const icon = app.isPackaged
              ? join(process.resourcesPath, 'flint-icon-120.png')
              : join(app.getAppPath(), '..', '..', 'assets', 'icon', 'flint-icon-120.png');
            const bundle = await writeMcpb(agentPaths, icon);
            if (hooks) {
              hooks.opened.push(bundle);
              return { ok: true, message: 'Claude Desktop asks to install it' };
            }
            const problem = await shell.openPath(bundle);
            return problem === ''
              ? { ok: true, message: 'Claude Desktop asks to install it' }
              : { ok: false, message: 'Claude Desktop isn’t installed. Copy setup instead.' };
          }
          if (action.app === 'cursor')
            return (await open(cursorLink(agentPaths)))
              ? { ok: true, message: 'Cursor asks to install it' }
              : { ok: false, message: 'Cursor isn’t installed. Copy setup instead.' };
          if (action.app === 'vscode')
            return (await open(vscodeLink(agentPaths)))
              ? { ok: true, message: 'VS Code asks to install it' }
              : { ok: false, message: 'VS Code isn’t installed. Copy setup instead.' };
          return { ok: false };
        }
        case 'copy': {
          const text =
            action.app === 'claude-code'
              ? claudeCodeCommand(agentPaths)
              : setupJson(
                  agentPaths,
                  action.app === 'vscode'
                    ? 'vscode'
                    : action.app === 'cursor'
                      ? 'cursor'
                      : 'claude-desktop',
                );
          await clipboard.writeText(text);
          return { ok: true, message: 'Copied' };
        }
        case 'addToPath': {
          // D-185 Q14: the installer's own step, run on the user's click (installed build only),
          // then announced to Windows so new terminals see it.
          if (!agentPaths.resources || hooks) return { ok: false };
          const added = await new Promise<number>((resolve) => {
            execFile(
              join(agentPaths.resources ?? '', 'bin', 'flint.exe'),
              ['path', 'add'],
              { windowsHide: true, cwd: join(agentPaths.resources ?? '', 'bin') },
              (error) => resolve(error ? ((error as { code?: number }).code ?? 1) : 0),
            );
          });
          await checkCliPath();
          if (cliOnPath) announceEnvironmentChange();
          if (!mainWindow.isDestroyed()) mainWindow.webContents.send(Channels.mainAgentsChanged);
          return cliOnPath
            ? { ok: true, message: 'Added. Terminals you open from now on find flint.' }
            : {
                ok: false,
                message:
                  added === 4
                    ? 'Your PATH is too long to change safely; the apps above still work.'
                    : 'Your PATH couldn’t be changed; the apps above still work.',
              };
        }
        case 'installSkill': {
          const done = await installSkill(agentPaths.skillSource, skillHome);
          if (done === 'not-ours')
            return {
              ok: false,
              message: 'A Flint skill you added yourself is there; Flint leaves it.',
            };
          if (!mainWindow.isDestroyed()) mainWindow.webContents.send(Channels.mainAgentsChanged);
          return { ok: true, message: 'Installed for Claude Code' };
        }
        case 'saveSkill': {
          const picked = hooks?.saveSkillTo
            ? { canceled: false, filePath: hooks.saveSkillTo }
            : await dialog.showSaveDialog(mainWindow, {
                title: 'Save the Flint skill for claude.ai',
                defaultPath: join(app.getPath('downloads'), 'flint-skill.zip'),
                filters: [{ name: 'Zip', extensions: ['zip'] }],
              });
          if (picked.canceled || !picked.filePath) return { ok: false };
          await saveSkillZip(agentPaths.skillSource, picked.filePath);
          return { ok: true, message: 'Saved. Upload it in claude.ai → Customize → Skills.' };
        }
        default:
          return { ok: false };
      }
    };
    return outcome().catch((error: unknown) => {
      log(`agents: ${action.kind} failed: ${String(error)}`);
      return { ok: false, message: 'That didn’t work; see Flint’s log.' };
    });
  });

  /** D-201: the question before text that is nowhere on disk is lost; `staying`: still possible. */
  let asking = false;
  const askBeforeLosing = async (
    names: string,
    copyFailed: boolean,
    staying: boolean,
  ): Promise<QuitAnswer> => {
    const message = `${names} ${names.includes(' and ') ? 'aren’t' : 'isn’t'} saved`;
    const answers: readonly QuitAnswer[] = [staying ? 'stay' : 'again', 'copy', 'quit'];
    const testing = e2eHooks();
    let answer: QuitAnswer | 'open';
    if (testing) {
      // Tests never show a dialog.
      (testing.quitQuestions ??= []).push(message);
      answer = testing.quitAnswers?.shift() ?? 'quit';
    } else {
      const box: Electron.MessageBoxOptions = {
        type: 'warning',
        message,
        detail:
          (copyFailed
            ? 'The text couldn’t be copied: another program is using the clipboard.\n\n'
            : '') +
          (staying
            ? 'Flint couldn’t write the changes, nor keep a copy of them: the disk may be full. If you quit now, they are lost. Flint keeps trying while it is open.'
            : 'Flint couldn’t write the changes, nor keep a copy of them: the disk may be full. Make some room and try again, or copy the text first. If you quit now, they are lost.'),
        buttons: [staying ? 'Keep Flint open' : 'Try again', 'Copy text', 'Quit without saving'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      };
      // In front of the main window: on its own it could open behind other programs.
      asking = true;
      if (!mainWindow.isDestroyed()) showMain();
      const { response } = await (
        mainWindow.isDestroyed()
          ? dialog.showMessageBox(box)
          : dialog.showMessageBox(mainWindow, box)
      ).finally(() => {
        asking = false;
      });
      answer = answers[response] ?? answers[0] ?? 'stay';
    }
    log(`asked before quitting: something isn’t saved anywhere; answer: ${answer}`);
    if (answer === 'open') return new Promise(() => undefined);
    return answer;
  };
  /** The changes that may be lost, by list: said to the question; newer ones are asked about. */
  let givenUp: ReadonlyMap<string, string> = new Map();
  const stillWanted = (): ReturnType<typeof workspace.unwrittenLists> =>
    workspace.unwrittenLists().filter((each) => givenUp.get(each.path) !== each.result);
  const askIfLost = (staying: boolean): Promise<boolean> =>
    beforeLosing({
      lost: async () => {
        // None, or all of them given up already.
        if (stillWanted().length === 0) return [];
        await unwrittenFile.settled();
        if (unwrittenFile.safe) return [];
        await workspace.retryUnwritten();
        unwrittenFile.set(workspace.unwrittenAll());
        await unwrittenFile.settled();
        if (unwrittenFile.safe) return [];
        return stillWanted().map((each) => each.name);
      },
      ask: async (names, copyFailed) => {
        const answer = await askBeforeLosing(names, copyFailed, staying);
        if (answer === 'quit')
          givenUp = new Map(workspace.unwrittenLists().map((each) => [each.path, each.result]));
        return answer;
      },
      copy: () =>
        copyText(
          workspace
            .unwrittenLists()
            .map((each) => unsaved.text(each.listId) ?? '')
            .join('\n\n'),
        ),
    });
  /** Until when a way out that may go counts as going (its quit comes a moment later). */
  let goingUntil = 0;
  /** The question, once for all who want to leave at the same time. */
  let question: Promise<boolean> | null = null;
  /**
   * D-201: every way out of Flint asks this first, while all of it still runs: `go`, `stay` (the
   * answer), `quitting` (already, by another way), or `busy`. What is being written is waited for, as
   * text just typed may be refused only now: at most 3 s for a quit, which waits and asks once more;
   * `last`: the only chance to ask (an update's installer starts, another folder is used), so
   * `busy` rather than going without knowing. Each waits for itself: a Quit never for an update.
   */
  const mayLeave = async (last = false): Promise<'go' | 'stay' | 'busy' | 'quitting'> => {
    const under = (): boolean => quitSaves !== 'no' || Date.now() < goingUntil;
    // The question is open: to it.
    if (asking && !mainWindow.isDestroyed()) showMain();
    // Quitting already: it goes on by itself, and what was answered isn't asked again.
    if (under()) return 'quitting';
    const settled = await Promise.race([
      workspace.settled().then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), last ? 20_000 : 3000)),
    ]);
    if (under()) return 'quitting';
    if (!settled && last) {
      log('not leaving: what is being written takes too long');
      return 'busy';
    }
    if (!question) {
      // An earlier "Quit without saving" that came to nothing (the folder wasn't changed) is over.
      givenUp = new Map();
      question = askIfLost(true)
        .catch((error: unknown) => {
          log(`before quitting: ${String(error)}`);
          return true;
        })
        .finally(() => {
          question = null;
        });
    }
    if (!(await question)) return 'stay';
    // Until it goes; never for good, or an installer that didn't start would leave no way to quit.
    goingUntil = Date.now() + 10_000;
    return 'go';
  };
  quitFlint = () => void mayLeave().then((may) => may === 'go' && app.quit());
  /** Restart to update is waiting (one press or several). */
  let restarting = false;
  restartToUpdate = () => {
    if (restarting) {
      // To the question it waits for.
      if (asking && !mainWindow.isDestroyed()) showMain();
      return;
    }
    restarting = true;
    const say = (state: RestartState): void => {
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send(Channels.mainRestartState, state);
    };
    // Said only when it takes a while.
    let waiting = false;
    const timer = setTimeout(() => {
      // Not beside the question: that isn't waiting for a save.
      if (question) return;
      waiting = true;
      say('waiting');
    }, 1000);
    void mayLeave(true)
      .then((may) => {
        if (may === 'busy') {
          // Also from the tray, with the window hidden: what was asked for didn't happen.
          if (!mainWindow.isVisible()) showMain();
          say('busy');
        } else if (waiting) say('over');
        if (may === 'go') updates?.restart();
      })
      .finally(() => {
        clearTimeout(timer);
        restarting = false;
      });
  };
  leaveForAnotherFolder = async () => {
    const may = (await mayLeave(true)) === 'go';
    // Copying a folder may take minutes: a Quit meanwhile quits (the old folder is still the one).
    goingUntil = 0;
    return may;
  };
  const quitHooks = e2eHooks();
  if (quitHooks) quitHooks.quit = quitFlint;

  // D-138: a quit waits (at most 3 s) for what is still being written: a capture handed over a
  // moment ago, the draft Esc just sent, a list change, the pins and Today's order.
  const capturesInFlight = new Set<Promise<void>>();
  /** FOCUS-01: the Focus timer's last change written (set once the timer has started). */
  let focusSaved = (): Promise<void> => Promise.resolve();
  let quitSaves: 'no' | 'saving' | 'saved' = 'no';
  app.on('before-quit', (event) => {
    if (quitSaves === 'saved') return;
    event.preventDefault();
    // D-201: another Quit doesn't cut short what is being saved, or asked.
    if (quitSaves === 'saving') return;
    quitSaves = 'saving';
    log('quitting: saving what is still being written');
    const saved = Promise.allSettled([
      drafts.settled(),
      // AGENT-01: the pipe closes and no token is left behind.
      agents.stop(),
      // D-201: its last try to write what couldn't be, then that is kept for the next start.
      workspace.settled().then(() => unwrittenFile.settled()),
      focusSaved(),
      // SPACE-10: an account being disconnected is gone before Flint is.
      sync?.accountsSettled(),
      // And one being stored is (Microsoft replaces its sign-in at each renewal).
      spaceAccounts?.settled(),
      ...capturesInFlight,
    ]);
    const cap = new Promise((resolve) => setTimeout(resolve, 3000));
    void Promise.race([saved, cap])
      // D-201: a full disk may have refused both the file and Flint's own copy.
      .then(() =>
        // Nearly always asked already (`mayLeave`); some of Flint has stopped: no way back from here.
        askIfLost(false),
      )
      .catch((error: unknown) => log(`quitting: ${String(error)}`))
      .then(() => {
        quitSaves = 'saved';
        app.quit();
      });
  });

  const saveCapture = async (capture: PopupSubmit): Promise<void> => {
    // The images on the draft when Enter was pressed go with this capture (CAP-06).
    const attachments = [...drafts.attachments];
    // What was submitted is the latest draft (the saved copy trails typing by a moment), so it is
    // exactly this that is cleared once saved.
    await drafts.set(capture.draft).catch(() => undefined);
    try {
      // CAP-12, D-198: Note mode: into a note instead.
      if (capture.draft.note !== undefined) {
        const { note } = capture.draft;
        const saved = await workspace.captureToNote(
          { text: capture.text, note, attachments },
          new Date(),
        );
        if (saved.kind === 'saved') {
          log(
            `capture saved to a note; Enter → durably on disk ${(epochNow() - capture.keyAt).toFixed(1)} ms`,
          );
          notice = null;
          tourEvent('captured');
        }
        await drafts.clearIf(capture.draft, attachments);
        e2eHooks()?.captured.push(capture.text);
        return;
      }
      const outcome = await workspace.capture({ ...capture, attachments }, new Date());
      if (outcome.kind === 'saved') {
        const diskMs = epochNow() - capture.keyAt;
        log(
          `capture saved to ${outcome.listName}; Enter → durably on disk ${diskMs.toFixed(1)} ms`,
        );
        // D-137: the performance check reads it (05 §4: < 100 ms at p95).
        e2eHooks()?.captureDiskMs?.push(diskMs);
        notice = outcome.createdList
          ? {
              popup: { kind: 'created-list', name: outcome.createdList.name },
              undo: outcome.createdList,
            }
          : null;
      }
      await drafts.clearIf(capture.draft, attachments);
      e2eHooks()?.captured.push(capture.text);
      if (outcome.kind === 'saved') tourEvent('captured');
    } catch (error) {
      // D-27: the text comes back as the draft, with `Couldn't save your last capture · Retry`.
      log(`capture could not be saved: ${String(error)}`);
      notice = { popup: { kind: 'save-failed' }, undo: null };
      await drafts.set(capture.draft).catch(() => undefined);
    }
  };

  const focusedWaiters: ((sample: FocusSample) => void)[] = [];
  const capturedWaiters: ((
    capture: PopupSubmit & { hiddenAt: number; returnedAt: number },
  ) => void)[] = [];
  const popup: CapturePopup = createCapturePopup(pageUrl('capture-popup'), {
    onFocused: (sample) => {
      log(
        `R-1 hotkey → focused frame ${(sample.frameAt - sample.hotkeyAt).toFixed(1)} ms (in front: ${String(sample.inFront)}, fallback: ${String(sample.forced)})`,
      );
      focusedWaiters.splice(0).forEach((resolve) => resolve(sample));
    },
    onCaptured: (capture) => {
      log(
        `capture handed over; Enter → hidden and focus returned ${(capture.returnedAt - capture.keyAt).toFixed(1)} ms`,
      );
      // D-137: the performance check's strict half of D-27 (< 50 ms).
      e2eHooks()?.captureHiddenMs?.push(capture.returnedAt - capture.keyAt);
      capturedWaiters.splice(0).forEach((resolve) => resolve(capture));
      const saving = saveCapture(capture);
      capturesInFlight.add(saving);
      void saving.finally(() => capturesInFlight.delete(saving));
    },
    state: popupState,
    onDraft: (draft) => {
      drafts.set(draft).catch((error: unknown) => log(`draft not saved: ${String(error)}`));
    },
    onContent: (hasContent) => {
      popupHasContent = hasContent;
    },
    keepOpen: () => popupHasContent || drafts.attachments.length > 0,
    onDiscard: () => {
      popupHasContent = false;
      drafts.discard().catch((error: unknown) => log(`draft not discarded: ${String(error)}`));
    },
    onPrevious: async (action) => {
      if (action === 'restore') await drafts.restorePrevious();
      else await drafts.dismissPrevious();
      return popupState();
    },
    onAttach: async (bytes, type) => {
      const attachment = await drafts.attach(bytes, type);
      return attachment
        ? {
            id: attachment.id,
            name: attachment.name,
            thumbnail: thumbnail(nativeImage.createFromBuffer(Buffer.from(bytes))),
          }
        : null;
    },
    onDetach: (id) => {
      drafts.detach(id).catch((error: unknown) => log(`attachment not removed: ${String(error)}`));
    },
    onNoticeAction: (action) => {
      const undo = action === 'undo' ? notice?.undo : null;
      notice = null;
      if (undo) {
        workspace
          .undoCreatedList(undo, new Date())
          .then(() => log(`undid the new list ${undo.name}`))
          .catch((error: unknown) => log(`undo failed: ${String(error)}`));
      }
    },
  });
  const hooks = e2eHooks();
  // D-156: resolves once the popup has taken in being shown (its "shown" handled, a frame drawn with
  // the field focused, as it reports for R-1): a test acts on it from then on, not before.
  if (hooks)
    hooks.showPopup = () =>
      new Promise<void>((resolve) => {
        focusedWaiters.push(() => resolve());
        popup.show(epochNow());
      });
  if (hooks) {
    let kept: Awaited<ReturnType<typeof saveClipboard>> = null;
    hooks.saveClipboard = async () => {
      kept = await saveClipboard();
    };
    hooks.restoreClipboard = async () => {
      await restoreClipboard(kept);
      kept = null;
    };
  }

  recoverFromCrashes(popup.window, 'capture popup', log);
  // D-109: the capture popup is left out of screen shares too (on by default).
  const hideFromSharing = (hidden: boolean): void => popup.window.setContentProtection(hidden);
  hideFromSharing(settingsFile.current.popupHideFromSharing);

  // D-41: the capture hotkey opens the popup, brings the cursor back to one that stayed open, and
  // closes one that has it (the draft is kept, like Esc).
  const onCaptureHotkey = (): void => {
    if (popup.isFocused()) popup.hide();
    else popup.show(epochNow());
  };

  // D-39: the popup with text to capture: a closed popup starts fresh (its draft is set aside as
  // the previous draft); an open one collects the text below what it already has.
  const capturePrefilled = (text: string | null, at: number, png?: Buffer): Promise<void> => {
    const fresh = !popup.window.isVisible();
    const ready = fresh ? drafts.setAside() : Promise.resolve();
    return ready.then(async () => {
      if (fresh) popupHasContent = false;
      // D-129: a picture goes in as a pasted one would: an attachment chip.
      if (png) await drafts.attach(new Uint8Array(png), 'image/png');
      popup.show(at, { ...(text !== null && { prefill: text }), replaceDraft: fresh });
    });
  };
  // NAV-08, D-128: a clipboard history item captured as a task: as Ctrl+Shift+X would (D-45).
  ipcMain.handle(Channels.mainClipboardCapture, async (event, id: unknown) => {
    const item = owns(event.sender) ? clipboardItem(id) : null;
    if (!item) return;
    log('clipboard: an item captured');
    if (item.kind !== 'image') {
      await capturePrefilled(item.text, epochNow());
      return;
    }
    const png = await clipboardPng(item.id);
    if (png) await capturePrefilled(null, epochNow(), png);
  });

  // CAP-07, R-2: copy what is selected in the app in front, then open the popup with it.
  // D-157: the same copy step serves the hotkey into mini mode's note; one copy runs at a time.
  let selecting = false;
  const readSelection = (
    name: 'selection' | 'miniSelection',
    then: (selection: Selection | 'failed', hotkeyAt: number) => void,
  ): void => {
    const keys = acceleratorKeys(hotkeys.get(name).accelerator);
    if (selecting || !keys) return;
    selecting = true;
    const hotkeyAt = epochNow();
    captureSelection(keys)
      .then((selection) => {
        log(`capture-selection (${name}): ${selection.kind}`);
        then(selection, hotkeyAt);
      })
      .catch((error: unknown) => {
        log(`capture-selection (${name}) failed: ${String(error)}`);
        then('failed', hotkeyAt);
      })
      .finally(() => {
        selecting = false;
      });
  };
  const onSelectionHotkey = (): void =>
    readSelection('selection', (selection, hotkeyAt) => {
      if (selection === 'failed') {
        popup.show(hotkeyAt, { hint: "Couldn't read the selection; paste with Ctrl+V" });
      } else if (selection.kind === 'text') {
        void capturePrefilled(selection.text, hotkeyAt);
      } else if (selection.kind === 'elevated') {
        popup.show(hotkeyAt, {
          hint: "Couldn't read selection from an admin window; paste with Ctrl+V",
        });
        // D-68: nothing selected just opens the popup, without a message.
      } else popup.show(hotkeyAt);
    });
  /**
   * MINI-02, D-157: the selection into mini mode's note. A hidden mini opens on the Note tab and
   * takes the keyboard (the caret after the text); one already on screen gets the text, and the
   * focus stays where it was. Nothing selected: the Note tab, no message (D-68); an admin window:
   * the popup's hint, as a toast.
   */
  const captureIntoMini = (selection: Selection | 'failed'): void => {
    const wasHidden = !mini.visible();
    if (wasHidden) mini.show(true);
    mini.setState({ tab: 'note' });
    mini.capture({
      text: selection !== 'failed' && selection.kind === 'text' ? selection.text : null,
      hint:
        selection === 'failed'
          ? "Couldn't read the selection; paste with Ctrl+V"
          : selection.kind === 'elevated'
            ? "Couldn't read selection from an admin window; paste with Ctrl+V"
            : null,
      focus: wasHidden,
    });
  };
  const onMiniSelectionHotkey = (): void =>
    readSelection('miniSelection', (selection) => captureIntoMini(selection));

  // APP-08: the hotkeys, rebindable with conflict detection; D-109: mini mode's third.
  const hotkeys = new HotkeyRegistry(
    {
      capture: settings.captureHotkey,
      selection: settings.captureSelectionHotkey,
      mini: settings.miniHotkey,
      miniSelection: settings.miniSelectionHotkey,
    },
    {
      capture: onCaptureHotkey,
      selection: onSelectionHotkey,
      mini: () => mini.toggle(),
      miniSelection: onMiniSelectionHotkey,
    },
  );
  /** A hotkey another app owns must never fail silently: the tray says so (APP-08). */
  const hotkeyWarning = (): string | null => {
    const capture = hotkeys.get('capture');
    const selection = hotkeys.get('selection');
    if (!capture.registered)
      return `${displayAccelerator(capture.accelerator)} is taken: change the capture hotkey…`;
    if (!selection.registered)
      return `${displayAccelerator(selection.accelerator)} is taken: change the selection hotkey…`;
    const miniKey = hotkeys.get('mini');
    if (!miniKey.registered)
      return `${displayAccelerator(miniKey.accelerator)} is taken: change the mini mode hotkey…`;
    const miniSelection = hotkeys.get('miniSelection');
    if (!miniSelection.registered)
      return `${displayAccelerator(miniSelection.accelerator)} is taken: change the mini note hotkey…`;
    return null;
  };
  for (const name of ['capture', 'selection', 'mini', 'miniSelection'] as const) {
    const state = hotkeys.get(name);
    log(
      state.registered
        ? `${name} hotkey ${state.accelerator} registered`
        : `${name} hotkey ${state.accelerator} is already used by another app`,
    );
  }

  const tray = createTray({
    open: showMain,
    capture: () => popup.show(epochNow()),
    mini: () => mini.toggle(),
    settings: (section) => {
      showMain();
      const send = (): void => mainWindow.webContents.send(Channels.mainShowSettings, section);
      if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send);
      else send();
    },
    quit: () => quitFlint(),
    restartToUpdate: () => restartToUpdate(),
  });
  // APP-06, D-136: updates from GitHub Releases. Installed builds only; test runs get a fake that
  // contacts nothing; development and benchmark builds have none (Settings says so).
  let updates: UpdateService | null = null;
  const updateHooks = e2eHooks();
  const sendUpdates = (view: UpdateView): void => {
    tray.setUpdateReady(view.ready);
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send(Channels.mainUpdatesChanged, view);
  };
  const updaterForBuild = async (): Promise<UpdaterLike | null> => {
    if (updateHooks) {
      const fake = testUpdater(() => app.quit());
      updateHooks.updater = fake.record;
      updateHooks.trayLabels = () => tray.labels();
      return fake.updater;
    }
    if (!UPDATES) return null;
    const { NsisUpdater } = (await import('electron-updater')).default;
    // D-225: electron-updater's own for Windows, keeping a ready update while a newer one downloads.
    const updater = keepingUpdater(NsisUpdater, log);
    updater.logger = {
      info: (message: unknown) => log(`updater: ${String(message)}`),
      warn: (message: unknown) => log(`updater warning: ${String(message)}`),
      error: (message: unknown) => log(`updater error: ${String(message)}`),
      debug: () => {},
    };
    return updater;
  };
  void updaterForBuild()
    .then((updater) => {
      updates = new UpdateService({
        updater,
        automatic: () => settingsFile.current.checkForUpdates,
        now: () => Date.now(),
        log,
        changed: sendUpdates,
        beforeInstall: (version) => {
          quitting = true;
          // D-140: nothing frozen on screen: the windows go at once, and Windows' first check of
          // the new installer and Flint (half a minute each, unsigned) happens out of sight.
          if (!mainWindow.isDestroyed()) mainWindow.hide();
          if (mini.visible()) mini.hide();
          if (!popup.window.isDestroyed()) popup.window.hide();
          const body = `Flint reopens by itself in about a minute (Windows checks the new version the first time it runs).`;
          if (updateHooks) updateHooks.toasts.push(`Updating Flint to ${version} | ${body}`);
          else if (Notification.isSupported())
            new Notification({ title: `Updating Flint to ${version}`, body, silent: true }).show();
          log(`update notice shown: Updating Flint to ${version}, the windows hidden`);
        },
      });
      sendUpdates(updates.view());
      // Test runs check only when a test asks.
      if (!updateHooks) updates.start();
    })
    .catch((error: unknown) => log(`updater not set up: ${String(error)}`));
  powerMonitor.on('resume', () => updates?.resumed());

  // SYNC-01, D-161: Google Drive sync. The installed build uses "My Drive › Flint", development
  // builds "Flint (development)"; test runs a fake Drive in this process (no network); the
  // benchmark build none.
  const syncHooks = e2eHooks();
  const syncFake = syncHooks ? new FakeDrive() : null;
  const syncSession = session.fromPartition(SYNC_SESSION, { cache: false });
  syncSessionRef = syncSession;
  /** The last page opened in the browser (Joining's Show the browser opens it again). */
  let lastOpened: string | null = null;
  const openExternal = (url: string): void => {
    lastOpened = url;
    if (syncHooks) syncHooks.opened.push(url);
    else void shell.openExternal(url);
  };
  /** Test runs: the OneDrive your own lists can go to (D-197). */
  const syncFakeOneDrive = syncFake ? FakeDrive.oneDrive() : null;
  const syncConnection = syncFake
    ? testConnection(syncFake, openExternal, () => syncNetworkAllowed())
    : googleConnection((url, init) => syncSession.fetch(url, init), openExternal);
  /** Every stored sign-in's encryption (test runs: plain text). */
  const cipher = signInCipher(syncHooks ? null : safeStorage);
  const syncStore = new SyncStore(join(app.getPath('userData'), 'sync'), cipher);
  /** Asks the change feeds now (set once they run). */
  let askFeeds: () => void = () => undefined;
  /** SPACE-06 (R-S1, R-S2): spaces steps under way; sync's session may reach Google meanwhile. */
  let spacesBusy = 0;
  const sync =
    BUILD === 'bench'
      ? null
      : new SyncService({
          store: syncStore,
          connection: syncConnection,
          // OneDrive, the other place your own lists can be in (D-197).
          microsoft: {
            available: true,
            signIn: (hint) => {
              const pending = microsoftSignIn(hint, 'own');
              return {
                result: pending.result.then(microsoftAccount),
                cancel: () => pending.cancel(),
              };
            },
            drive: (account) =>
              syncFakeOneDrive
                ? syncFakeOneDrive.as()
                : oneDriveFiles(
                    oneDriveOf(accountKey('microsoft', account.email), account.refreshToken),
                  ),
            open: openExternal,
            folderUrl: (id, account) => oneDrivePage(id, account),
            fileUrl: (id, account) => oneDrivePage(id, account),
            trashUrl: 'https://onedrive.live.com/',
          },
          local: new WorkspaceSide({
            workspace: () => workspace,
            busy: (listId) => noteEditors.busy(listId),
            // AGENT-06 (D-185 Q15): Hidden from agents syncs with the items it's on.
            hidden: () => agents.hidden(),
            delivered: async (space, id, since) =>
              (await spaceHub?.delivered(space, id, since)) === true,
          }),
          folderName: BUILD === 'installed' ? 'Flint' : 'Flint (development)',
          // SYNC-02 (D-166): this app in Drive's device list; Update Flint checks for an update.
          app: { name: 'Flint', version: app.getVersion() },
          checkForUpdates: () => void updates?.check(),
          items: () =>
            Promise.resolve(
              workspace.syncEntries().map((entry) => ({
                id: entry.id,
                name: entry.name,
                mode: entry.mode,
                group: entry.group,
              })),
            ),
          groups: () => Promise.resolve(workspace.syncGroups()),
          log,
          onStatus: (view) => {
            // D-198: connected just now (not at a start): the reminders already passed in the lists
            // about to arrive don't all ring here.
            // Signing in again, or to switch, is no new start: a task that arrives after it rings.
            const off =
              view.phase === 'disconnected' ||
              (view.phase === 'signing-in' && view.signing?.why === 'start');
            if (off) syncWasOn = false;
            else if (view.phase !== 'unavailable' && view.phase !== 'signing-in') {
              if (syncWasOn === false) remindersJoined();
              syncWasOn = true;
            }
            if (!mainWindow.isDestroyed())
              mainWindow.webContents.send(Channels.mainSyncChanged, view);
          },
          accounts: {
            get: async (key) => (await spaceAccounts?.get(key)) ?? null,
            keep: async (account) => {
              await spaceAccounts?.keep(account);
            },
            remove: async (key) => {
              await spaceAccounts?.remove(key);
            },
          },
          onAccount: async () => {
            await refreshAccounts().catch((error: unknown) =>
              log(`accounts not read again: ${String(error)}`),
            );
          },
          // Back from the browser: Flint in front again, on Settings → Sync (not in test runs,
          // which never take the focus).
          onSignInEnded: () => {
            if (syncHooks || mainWindow.isDestroyed()) return;
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
          },
        });
  if (sync) {
    // Spaces with an account sync through the same session (S3a).
    const connected = (provider: 'google' | 'microsoft'): boolean =>
      [...accountTokens.keys()].some((key) => readAccountKey(key).provider === provider);
    syncNetworkAllowed = () => sync.networkAllowed() || spacesBusy > 0 || connected('google');
    microsoftAllowed = () => connected('microsoft') || microsoftSigning > 0;
    workspace.onChange(() => sync.changed());
    powerMonitor.on('resume', () => sync.wake());
    app.on('before-quit', () => void sync.close());
    if (syncHooks && syncFake) {
      syncHooks.syncDrive = syncFake;
      if (syncFakeOneDrive) {
        syncHooks.syncOneDrive = syncFakeOneDrive;
        const places = { google: syncFake, microsoft: syncFakeOneDrive };
        syncHooks.moveListsAway = async (to, account) =>
          (await import('./sync/other-device.js')).moveListsAway(places, to, account);
      }
      // Twice: a run already under way may have started before what the test just did; the one
      // queued behind it (or a new one) has it.
      syncHooks.syncNow = async () => {
        await sync.request();
        await sync.request();
      };
    }
    void sync.start().catch((error: unknown) => log(`sync not started: ${String(error)}`));
  }
  // S3a (SPACE-05, SPACE-10, D-190): spaces with people or your devices, through each account's
  // Drive (the fake one in test runs). Their sync runs as personal sync's does: 5 s after a change,
  // every 3 minutes, on waking.
  const spaceCloud = syncHooks ? new FakeSpaceStore() : null;
  spaceAccounts = new AccountStore(join(app.getPath('userData'), 'accounts'), cipher, () =>
    syncStore.readAccount(),
  );
  /** Each connected account's sign-in, by address (the hub asks for a provider synchronously). */
  let accountTokens = new Map<string, string>();
  /** One Drive client per account and token: a new one each round refreshed its token each time. */
  const accountDrives = new Map<string, { token: string; drive: GoogleDrive }>();
  const driveOf = (account: string, token: string): GoogleDrive => {
    const known = accountDrives.get(account);
    if (known?.token === token) return known.drive;
    const drive = googleDriveFor((url, init) => syncSession.fetch(url, init), token);
    accountDrives.set(account, { token, drive });
    return drive;
  };
  /** S5: one OneDrive client per Microsoft account, renewing its sign-in. */
  const oneDrives = new Map<string, { token: string; drive: OneDrive }>();
  const oneDrivePage = async (id: string, account: Account): Promise<string> => {
    if (syncFakeOneDrive) return `https://onedrive.live.com/?id=${id}`;
    const drive = oneDriveOf(accountKey('microsoft', account.email), account.refreshToken);
    return drive.webUrl(await drive.ownFile(id));
  };
  const oneDriveOf = (key: string, refreshToken: string): OneDrive => {
    const known = oneDrives.get(key);
    if (known?.token === refreshToken) return known.drive;
    const entry: { token: string; drive: OneDrive } = { token: refreshToken, drive: null as never };
    let current: Tokens | null = null;
    let renewing: Promise<Tokens> | null = null;
    const renew = async (): Promise<Tokens> => {
      const stored = await spaceAccounts?.get(key);
      // Asked for no more than the account gave, or Microsoft refuses (D-197).
      const tokens = await refreshMicrosoft(
        entry.token,
        (url, init) => syncSession.fetch(url, init),
        stored?.access ?? 'all',
      );
      // Microsoft replaces the refresh token each time: kept at once, or the next start signs out.
      if (tokens.refreshToken !== entry.token || (stored?.access ?? 'all') !== tokens.access) {
        const { refreshToken, access } = tokens;
        const account = microsoftAccount({
          address: stored?.email ?? readAccountKey(key).address,
          refreshToken,
          access,
        });
        entry.token = refreshToken;
        // Not for an account disconnected meanwhile: it would come back.
        const kept = (await sync?.renewed(account)) || (await spaceAccounts?.renew(account));
        if (kept && accountTokens.has(key)) accountTokens.set(key, refreshToken);
        // It gave Flint all its files on another device: spaces can use it here too.
        if (kept && access === 'all' && stored?.access === 'own') void refreshAccounts();
      }
      return tokens;
    };
    entry.drive = new OneDrive({
      fetch: (url, init) => syncSession.fetch(url, init),
      download: (url, headers) => fetchWithoutPassingAuth(syncSession, url, headers),
      token: async (fresh) => {
        if (!current || fresh || current.expires - Date.now() < 60_000) {
          // One renewal at a time: two at once would each replace the other's token.
          renewing ??= renew().finally(() => (renewing = null));
          try {
            current = await renewing;
          } catch (error) {
            if (error instanceof AuthExpired) throw new DriveError('auth');
            throw new DriveError('offline', String(error));
          }
        }
        return current.accessToken;
      },
    });
    oneDrives.set(key, entry);
    return entry.drive;
  };
  const microsoftAccount = ({
    address,
    refreshToken,
    access,
  }: Pick<MicrosoftTokens, 'address' | 'refreshToken' | 'access'>): Account => ({
    email: address,
    refreshToken,
    provider: 'microsoft',
    ...(access === 'own' && { access }),
  });
  /** S5: Microsoft's sign-in (test runs: it answers at once, reaching nothing). */
  let microsoftSigning = 0;
  const microsoftSignIn = (
    hint?: string,
    access: MicrosoftAccess = 'all',
  ): SignIn<MicrosoftTokens> => {
    // Test runs: the next answer a test gave, else the account every OneDrive test signs in with.
    if (syncHooks) {
      openExternal('https://login.microsoftonline.com/');
      if (hint !== undefined) openExternal(`sign in again: ${hint}`);
      const next = syncHooks.microsoftSignIns?.shift() ?? 'you@outlook.com';
      if (next === 'fails')
        return { result: Promise.reject(new Error('Sign-in failed')), cancel: () => undefined };
      if (next === 'wait') {
        let stop: () => void = () => undefined;
        const result = new Promise<MicrosoftTokens>((_resolve, reject) => {
          stop = () => reject(new SignInCancelled());
        });
        return { result, cancel: () => stop() };
      }
      return {
        result:
          next === 'needs-admin'
            ? Promise.reject(new NeedsAdmin())
            : Promise.resolve({
                address: next,
                personal: true,
                access,
                refreshToken: `test-${next}`,
                accessToken: 'test',
                expires: Date.now() + 3_600_000,
              }),
        cancel: () => undefined,
      };
    }
    microsoftSigning++;
    const pending = signInMicrosoft(
      openExternal,
      (url, init) => syncSession.fetch(url, init),
      hint,
      access,
    );
    void pending.result.catch(() => undefined).finally(() => microsoftSigning--);
    return pending;
  };
  /** A Google sign-in's answer: the account your own lists sync with, signed in again, or another. */
  const connectGoogle = async (account: { email: string; refreshToken: string }): Promise<void> => {
    if (!(await sync?.signedInAgain(account))) {
      await spaceAccounts?.add(account);
      // A switch may be waiting for it.
      sync?.wake();
    }
    await refreshAccounts();
  };
  const connectMicrosoft = async (tokens: MicrosoftTokens): Promise<void> => {
    const account = microsoftAccount(tokens);
    if (!(await sync?.signedInAgain(account))) {
      await spaceAccounts?.add(account);
      // A switch may be waiting for it.
      sync?.wake();
    }
    await refreshAccounts();
  };
  /** Microsoft accounts that let Flint open its own folder only (D-197): no spaces with them yet. */
  let ownOnly = new Set<string>();
  /** Personal sync's account (the change feed's other changes there are its). */
  let personalAccount: string | null = null;
  /** Accounts whose sign-in no longer works, as the change feeds found it (Settings says so). */
  const signedOut = new Set<string>();
  const refreshAccounts = async (): Promise<void> => {
    const list = (await spaceAccounts?.list()) ?? [];
    const before = accountTokens;
    accountTokens = new Map(
      list.map((account) => [accountKey(account.provider, account.email), account.refreshToken]),
    );
    for (const key of [...signedOut]) if (!accountTokens.has(key)) signedOut.delete(key);
    ownOnly = new Set(
      list
        .filter((account) => account.access === 'own')
        .map((account) => accountKey(account.provider, account.email)),
    );
    const personal = await syncStore.readAccount();
    personalAccount = personal && accountKey(personal.provider, personal.email);
    mainWindowSend(Channels.mainSpacesChanged);
    // At once: what changes elsewhere from here on is seen, also with an account signed in again;
    // and its spaces go on (or say that they can't).
    askFeeds();
    if ([...accountTokens.keys()].some((key) => !before.has(key))) lookForOwnSoon();
    for (const key of new Set([...before.keys(), ...accountTokens.keys()]))
      if (before.get(key) !== accountTokens.get(key)) spaceHub?.service.accountGap(key);
  };
  const mainWindowSend = (channel: string): void => {
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send(channel);
  };
  if (BUILD !== 'bench') {
    spaceHub = new SpaceHub({
      userData: app.getPath('userData'),
      workspace: () => workspace,
      accounts: () => Promise.resolve([...accountTokens.keys()].filter((key) => !ownOnly.has(key))),
      storeFor: (account) => {
        const key = account.toLowerCase();
        if (spaceCloud)
          return accountTokens.has(key) ? spaceCloud.as(readAccountKey(key).address) : null;
        const token = accountTokens.get(key);
        if (token === undefined || ownOnly.has(key)) return null;
        const folderName = BUILD === 'installed' ? 'Flint spaces' : 'Flint spaces (development)';
        return readAccountKey(key).provider === 'microsoft'
          ? oneDriveSpaceStore({ drive: oneDriveOf(key, token), folderName })
          : googleSpaceStore({ drive: driveOf(key, token), folderName, device: deviceName() });
      },
      codec: spaceCodec,
      hash: spaceHash,
      device: { device: deviceName(), app: 'Flint', version: app.getVersion() },
      development: BUILD !== 'installed',
      busy: (listId) => noteEditors.busy(listId),
      offered: (listId) => sync?.offers(listId) === true,
      bring: () => void setTimeout(() => void sync?.request(), 1_000),
      log,
      onChange: () => {
        void refreshSharedSpaces().finally(() => mainWindowSend(Channels.mainSpacesChanged));
        sync?.spacesChanged();
      },
    });
    const hub = spaceHub;
    void refreshSharedSpaces();
    workspace.onChange(() => hub.service.changed());
    // D-190 Q15: every move between spaces (Undo and Redo too): out of a space that syncs it is
    // taken out for the others (their copies stay, detached) once the move's Undo is gone; into
    // one it was taken out of, it comes in as a fresh copy; a synced space's upload waits.
    workspace.onSpaceMove(async (listId, from, to) => {
      if (to !== 'personal') hub.service.hold(to, MOVE_UNDO_MS);
      if (from !== 'personal') await hub.markUnshared(from, listId, MOVE_UNDO_MS);
      return { fresh: to !== 'personal' && (await hub.wasUnshared(to, listId)) };
    });
    workspace.onSpaceMoved((id, from, to, as) =>
      hub.noteMove(id, from, to, as).catch((error: unknown) => {
        log(`move not noted for your other devices: ${String(error)}`);
      }),
    );
    powerMonitor.on('resume', () => hub.service.wake());
    app.on('before-quit', () => void hub.stop());
    // The spaces preview (11 Dec 2026): Drive's change feed, one call per account, at a pace that
    // follows Flint: every second in front, 10 s behind other windows, 3 min while the PC is idle
    // (D-199); at once when a Flint window comes to the front. A change starts the rounds it needs.
    /** Test runs: an account whose sign-in no longer works. */
    const signedOutFeed: FeedSource = {
      changesStart: () => Promise.reject(new DriveError('auth')),
      changes: () => Promise.reject(new DriveError('auth')),
    };
    const microsoftFeed = (account: string, drive: OneDrive): FeedSource => {
      const own = account === personalAccount;
      return bothFeeds(
        ownOnly.has(account)
          ? noFeed
          : oneDriveFeed(drive, () => hub.service.spaceFileIds(account)),
        own ? oneDriveFolderFeed(drive, () => sync?.status().folderId ?? null) : noFeed,
      );
    };
    // A feed per provider: one that is slow or busy never holds up the other's (S5).
    const sourceOf = (account: string, token: string): FeedSource =>
      spaceCloud
        ? syncHooks?.signedOut?.includes(account)
          ? signedOutFeed
          : spaceCloud.feed(readAccountKey(account).address)
        : readAccountKey(account).provider === 'microsoft'
          ? microsoftFeed(account, oneDriveOf(account, token))
          : driveOf(account, token);
    const feedOf = (provider: SpaceProvider): ChangeFeed =>
      new ChangeFeed({
        sources: () =>
          new Map(
            [...accountTokens]
              .filter(([account]) => readAccountKey(account).provider === provider)
              .map(([account, token]) => [account, sourceOf(account, token)]),
          ),
        pace: () =>
          syncHooks
            ? 500
            : powerMonitor.getSystemIdleTime() >= 300
              ? // (In front of a PC nobody is at: every 10 s, as nothing says when they are back.)
                BrowserWindow.getFocusedWindow()
                ? 10_000
                : 180_000
              : BrowserWindow.getFocusedWindow()
                ? 1_000
                : 10_000,
        onChanges: (account, fileIds, spaces, contents) => {
          hub.service.remoteChanged(account, fileIds);
          const known = hub.service.spaceFileIds(account);
          const others = new Set([...fileIds].filter((id) => !known.has(id)));
          if (others.size === 0) return;
          if (sync && account === personalAccount) sync.remoteChanged(others, contents);
          if (spaces) lookForOwnSoon();
        },
        onGap: (account) => {
          hub.service.accountGap(account);
          if (sync && account === personalAccount) sync.remoteChanged();
          lookForOwnSoon();
        },
        onSignedOut: (account, out) => {
          if (signedOut.has(account) === out) return;
          if (out) signedOut.add(account);
          else signedOut.delete(account);
          mainWindowSend(Channels.mainSpacesChanged);
        },
        log,
      });
    const feeds = [feedOf('google'), feedOf('microsoft')];
    for (const feed of feeds) feed.start();
    askFeeds = () => {
      for (const feed of feeds) void feed.fresh();
    };
    app.on('browser-window-focus', () => {
      for (const feed of feeds) void feed.now();
    });
    app.on('before-quit', () => {
      for (const feed of feeds) feed.stop();
    });
    if (syncHooks && spaceCloud) {
      syncHooks.watchedAccounts = () => [...accountTokens.keys()];
      syncHooks.spaceCloud = spaceCloud;
      const seeded = new Map<string, { owner: string; files: string[] }>();
      syncHooks.endSpace = async (name) => {
        const space = seeded.get(name);
        if (space) await spaceCloud.as(space.owner).trash(space.files);
      };
      // The speed-up: the seeded space's owner changes a list (their Flint's upload).
      syncHooks.editList = (name, listName, text) => {
        const fileId = seeded.get(name)?.files[0];
        const content = fileId === undefined ? undefined : spaceCloud.content(fileId);
        if (fileId === undefined || !content) return Promise.resolve();
        const archive = readSpaceArchive(content, spaceCodec);
        const lists = new Map(archive.lists);
        lists.set(listName, text);
        spaceCloud.writeNow(fileId, writeSpaceArchive({ lists, meta: archive.meta }, spaceCodec));
        return Promise.resolve();
      };
      // D-190 Q15: the seeded space's owner takes a list out, as their Flint would.
      syncHooks.unshareList = (name, listName) => {
        const space = seeded.get(name);
        const fileId = space?.files[0];
        const content = fileId === undefined ? undefined : spaceCloud.content(fileId);
        if (!space || fileId === undefined || !content) return Promise.resolve();
        const archive = readSpaceArchive(content, spaceCodec);
        const text = archive.lists.get(listName);
        if (text === undefined) return Promise.resolve();
        const lists = new Map(archive.lists);
        lists.delete(listName);
        const meta = new Map(archive.meta);
        meta.set(
          'removed.json',
          withUnshared(
            meta.get('removed.json'),
            [listIdOf(listName, text)],
            space.owner,
            Date.now(),
          ),
        );
        spaceCloud.writeNow(fileId, writeSpaceArchive({ lists, meta }, spaceCodec));
        return Promise.resolve();
      };
      syncHooks.seedSpace = async (owner, name, lists, microsoft) => {
        const store = spaceCloud.as(owner);
        const id = `s-seed${Math.random().toString(36).slice(2, 8)}`;
        const files = await store.create(
          `${name}.flintfiles`,
          FILES_MIME_TYPE,
          writeFilesArchive({ index: new Map(), data: new Map() }, spaceCodec),
        );
        const text = await store.create(
          `${name}.flintspace`,
          SPACE_MIME_TYPE,
          writeSpaceArchive(
            {
              lists: new Map(Object.entries(lists)),
              meta: new Map([['space.json', writeSpaceFile({ id, name, extra: {} })]]),
            },
            spaceCodec,
          ),
        );
        await store.share([text.id, files.id], microsoft ?? 'you@gmail.com');
        seeded.set(name, { owner, files: [text.id, files.id] });
        return joinPageLink({
          provider: microsoft === undefined ? 'google' : 'microsoft',
          spaceFile: text.id,
          filesFile: files.id,
          name,
          development: false,
        });
      };
      syncHooks.ownSpace = async (address, name, lists) => {
        const store = spaceCloud.as(address);
        const space = `s-own${Math.random().toString(36).slice(2, 8)}`;
        const { id: fileId } = await store.create(
          `${name}.flintspace`,
          SPACE_MIME_TYPE,
          writeSpaceArchive(
            {
              lists: new Map(Object.entries(lists)),
              meta: new Map([['space.json', writeSpaceFile({ id: space, name, extra: {} })]]),
            },
            spaceCodec,
          ),
        );
        const mine = await store.mine(space, `${name}.flintmine`);
        const text = writeMineFile({ space, about: { name, fileId }, tasks: new Map() });
        await store.write(mine.id, new TextEncoder().encode(text), mine.revision);
      };
      syncHooks.spacesNow = async () => {
        await refreshAccounts();
        await hub.service.reload();
        await hub.service.requestAll();
        await hub.service.idle();
      };
    }
    void refreshAccounts()
      .then(() => hub.start())
      .catch((error: unknown) => log(`spaces not started: ${String(error)}`));
  }
  /** A spaces step that reaches the provider: sync's session may reach Google meanwhile. */
  const spaceWork = async <T>(work: () => Promise<T> | undefined): Promise<T | undefined> => {
    spacesBusy++;
    try {
      return await work();
    } finally {
      spacesBusy = Math.max(0, spacesBusy - 1);
    }
  };
  const spaceViews = async (): Promise<SpaceView[]> => {
    const details = new Map((await spaceHub?.details())?.map((space) => [space.id, space]) ?? []);
    const agentsOf = agentSpaces();
    const choices = settingsFile.current.agentsSpaces;
    return workspace.spaces().map((space): SpaceView => {
      if (space.id === 'personal') return { id: space.id, name: space.name, kind: 'personal' };
      const agents = {
        canChange: agentsOf.get(space.id)?.writable ?? false,
        chosen: choices[space.id] !== undefined,
      };
      return { ...viewOf(space, details.get(space.id)), agents };
    });
  };
  const viewOf = (
    space: { readonly id: string; readonly name: string },
    found: SpaceDetails | undefined,
  ): SpaceView => {
    if (found?.ended)
      return {
        id: space.id,
        name: space.name,
        kind: 'local',
        ...(found.account !== null && { account: found.account }),
        ...(found.provider && { provider: found.provider }),
        people: found.people,
        ended: found.ended,
        ...(found.detached && { detached: found.detached }),
      };
    if (!found || found.kind === 'local') return { id: space.id, name: space.name, kind: 'local' };
    return {
      id: space.id,
      name: space.name,
      kind: found.kind,
      ...(found.account !== null && { account: found.account }),
      ...(found.provider && { provider: found.provider }),
      owned: found.owned,
      people: found.people,
      ...(found.detached && { detached: found.detached }),
      ...(found.status && {
        sync: {
          phase: found.status.phase,
          problem: found.status.problem,
          ...(found.full && { full: found.full }),
          lastSync: found.status.lastSync,
        },
      }),
    };
  };
  const inviteView = (outcome: InviteOutcome): SpaceInviteView =>
    outcome.ok
      ? {
          ok: true,
          shared: outcome.shared,
          noAccount: outcome.noAccount,
          outside: outcome.outside,
          message: outcome.email.body,
        }
      : outcome;
  const accountViews = async (): Promise<AccountView[]> => {
    const mine = await syncStore.readAccount();
    const personal = mine && accountKey(mine.provider, mine.email);
    const spaces = await spaceViews();
    return ((await spaceAccounts?.list()) ?? []).map((account) => ({
      key: accountKey(account.provider, account.email),
      email: account.email,
      provider: account.provider ?? 'google',
      personal: accountKey(account.provider, account.email) === personal,
      folderOnly: account.access === 'own',
      signedOut:
        signedOut.has(accountKey(account.provider, account.email)) ||
        (accountKey(account.provider, account.email) === personal &&
          sync?.status().problem?.kind === 'auth'),
      spaces: spaces
        .filter(
          (space) =>
            space.account !== undefined &&
            accountKey(space.provider, space.account) ===
              accountKey(account.provider, account.email),
        )
        .map((space) => space.name),
    }));
  };
  const syncOff: SyncStatusView = {
    phase: 'unavailable',
    provider: 'google',
    moving: null,
    moved: null,
    switchError: null,
    switchOther: false,
    signing: null,
    left: null,
    email: null,
    lastSync: null,
    folderId: null,
    folderPath: null,
    mode: null,
    synced: [],
    syncedGroups: [],
    notices: [],
    problem: null,
    conflicts: [],
    remoteOnly: [],
    remoteGroups: [],
    linked: {},
    device: '',
    connectError: null,
    devices: [],
    newer: [],
  };
  ipcMain.handle(Channels.mainSync, (event) =>
    owns(event.sender) && sync ? sync.status() : syncOff,
  );
  ipcMain.handle(Channels.mainSyncAction, async (event, action: unknown) => {
    if (!owns(event.sender) || !sync || !isSyncAction(action)) return;
    await sync.act(action);
  });
  ipcMain.handle(Channels.mainSyncPreview, async (event) =>
    owns(event.sender) && sync
      ? sync.previewEverything()
      : { start: 0, fromDrive: 0, stoppedHere: 0 },
  );
  ipcMain.handle(Channels.mainUpdates, (event) =>
    owns(event.sender) ? (updates?.view() ?? UPDATE_VIEW_OFF) : UPDATE_VIEW_OFF,
  );
  ipcMain.handle(Channels.mainUpdatesCheck, (event) => {
    if (owns(event.sender)) void updates?.check();
  });
  ipcMain.handle(Channels.mainUpdatesRestart, (event) => {
    if (owns(event.sender)) restartToUpdate();
  });
  ipcMain.handle(Channels.mainUpdatesToastSeen, (event) => {
    if (owns(event.sender)) updates?.toastSeen();
  });
  // APP-08, D-102: the global hotkeys, recorded in Settings → Capture & hotkeys. Flint tries a
  // new combination at once; one another app owns is refused and the old one stays.
  ipcMain.handle(Channels.mainHotkeys, (event) =>
    owns(event.sender)
      ? {
          capture: hotkeys.get('capture'),
          selection: hotkeys.get('selection'),
          mini: hotkeys.get('mini'),
          miniSelection: hotkeys.get('miniSelection'),
        }
      : null,
  );
  ipcMain.on(Channels.mainHotkeysRecording, (event, active: unknown) => {
    if (!owns(event.sender)) return;
    // While a new hotkey is recorded the current ones must not fire.
    if (active === true) hotkeys.pause();
    else hotkeys.resume();
  });
  // Recording ends with the window's focus, whatever the page did.
  mainWindow.on('blur', () => hotkeys.resume());
  ipcMain.handle(Channels.mainHotkeysRebind, (event, name: unknown, accelerator: unknown) => {
    if (!owns(event.sender)) return null;
    if (
      (name !== 'capture' && name !== 'selection' && name !== 'mini' && name !== 'miniSelection') ||
      typeof accelerator !== 'string'
    )
      return null;
    const result = hotkeys.rebind(name, accelerator);
    if (result.kind === 'saved') {
      log(`${name} hotkey changed to ${accelerator}`);
      tray.setWarning(hotkeyWarning());
      settingsFile
        .update(
          name === 'capture'
            ? { captureHotkey: accelerator }
            : name === 'selection'
              ? { captureSelectionHotkey: accelerator }
              : name === 'mini'
                ? { miniHotkey: accelerator }
                : { miniSelectionHotkey: accelerator },
        )
        .catch((error: unknown) => log(`hotkey not saved: ${String(error)}`));
    }
    return result.kind;
  });
  tray.setWarning(hotkeyWarning());

  // Reminders (REM-01, REM-05, REM-07 basic; D-64): toasts while Flint runs, missed ones once at
  // the next start or wake. Not in the R-1 benchmark build, which has no toast scheme.
  const toastOptions = (): ToastOptions | null =>
    protocol
      ? {
          protocol,
          hideText: settingsFile.current.hideNotificationText,
          silent: settingsFile.current.reminderSound,
        }
      : null;
  /** REM-06, D-109: the reminders waiting in mini mode's card, oldest first. */
  let alerts: MiniAlert[] = [];
  const dropAlert = (id: string): void => {
    if (!alerts.some((alert) => alert.id === id)) return;
    alerts = alerts.filter((alert) => alert.id !== id);
    mini.send(Channels.miniAlerts, alerts);
  };
  // A card whose task was done, snoozed or deleted elsewhere goes too.
  workspace.onChange(() => {
    if (alerts.length === 0) return;
    const now = new Date();
    const due = new Set(
      workspace
        .reminderTasks()
        .filter(
          (task) =>
            !task.done &&
            !task.muted &&
            new Date(task.at.year, task.at.month - 1, task.at.day, task.at.hour, task.at.minute) <=
              now,
        )
        .map((task) => task.id),
    );
    const kept = alerts.filter((alert) => due.has(alert.id));
    if (kept.length === alerts.length) return;
    alerts = kept;
    mini.send(Channels.miniAlerts, alerts);
  });
  const showReminders = (plan: ToastPlan): void => {
    // APP-11, D-100: notifications off: no toast, no chime (the Overdue card still has them).
    if (!settingsFile.current.notifications && !hooks) return;
    // REM-06, D-94: Flint's own chime, once for what fires together, when it is turned on.
    if (
      (plan.separate.length > 0 || plan.summary) &&
      (hooks?.reminderSound ?? settingsFile.current.reminderSound)
    ) {
      if (hooks) hooks.chimes = (hooks.chimes ?? 0) + 1;
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send(Channels.mainChime);
    }
    const options = toastOptions();
    for (const toast of plan.separate) {
      if (hooks) hooks.toasts.push(`${toast.label} | ${toast.title}`);
      else if (options) showReminderToast({ ...toast, kind: 'reminder' }, options, log);
    }
    // REM-06, D-109: mini mode's card too, an additional place to act (the toast fires anyway).
    if (plan.separate.length > 0) {
      const fired = new Set(plan.separate.map((toast) => toast.id));
      alerts = [
        ...alerts.filter((alert) => !fired.has(alert.id)),
        ...plan.separate.map((toast) => ({ id: toast.id, title: toast.title, label: toast.label })),
      ];
      mini.send(Channels.miniAlerts, alerts);
      // D-177 Q5: "Always" opens a hidden mini as before, and brings the card out of the tab.
      if (settingsFile.current.miniReminders === 'always') mini.show(false);
    }
    if (plan.summary) {
      if (hooks) hooks.toasts.push(`${plan.summary.count} reminders you missed`);
      else if (options) showMissedSummary(plan.summary, options, log);
    }
  };
  if (!__FLINT_BENCH_BUILD__) {
    const reminders = await ReminderService.start({
      statePath: join(app.getPath('userData'), 'reminders-state.json'),
      tasks: () => workspace.reminderTasks(),
      lists: () => workspace.listInfos().map((info) => info.id),
      show: showReminders,
      log,
    });
    remindersJoined = () => reminders.joined();
    if (hooks)
      hooks.screenLock = (locked) => {
        if (locked) reminders.lock();
        else reminders.unlock();
      };
    // A list changed (a capture, an edit, another program): a new or moved reminder may be sooner.
    let pending: NodeJS.Timeout | undefined;
    workspace.onChange(() => {
      clearTimeout(pending);
      pending = setTimeout(() => reminders.check(), 200);
    });
  }

  // FOCUS-01, FOCUS-04, FOCUS-05 (D-170, docs/05 §5): Focus's one timer, owned here; the windows
  // only show it. A session's end: the alarm (Flint's own, in the main window, so also under Do
  // Not Disturb), an ordinary toast, the count for the active task.
  workspace.focusCheckToBottom = settingsFile.current.focus.checkToBottom;
  const focusView = (): FocusTimerView => ({
    state: focusTimer.state,
    settings: settingsFile.current.focus,
  });
  const playAlarm = (sound: AlarmSound, volume: number, repeat: number): void => {
    if (sound === 'none') return;
    if (hooks) hooks.focusAlarms = (hooks.focusAlarms ?? 0) + 1;
    if (!mainWindow.isDestroyed())
      mainWindow.webContents.send(Channels.focusAlarm, { sound, volume, repeat });
  };
  const focusToast = (toast: FocusToast): void => {
    if (hooks) hooks.toasts.push(`Focus | ${toast.title}${toast.body ? ` | ${toast.body}` : ''}`);
    else if (protocol)
      showFocusToast(toast, { protocol, hideText: settingsFile.current.hideNotificationText }, log);
  };
  const focusTimer = await FocusTimer.start({
    path: join(app.getPath('userData'), 'focus-state.json'),
    settings: () => settingsFile.current.focus,
    now: () => new Date(),
    log,
    changed: () => toWindows(Channels.focusTimerChanged, focusView()),
    headsUp: (minutes) => {
      if (!settingsFile.current.notifications && !hooks) return;
      const active = workspace.focusActive();
      focusToast({
        title: minutes === 1 ? '1 minute left' : `${minutes} minutes left`,
        body: (active && workspace.taskTitle(active)) ?? '',
        button: null,
      });
    },
    finished: (result) => {
      if (result.quiet) return;
      const focus = settingsFile.current.focus;
      const announce = (): void => {
        playAlarm(focus.sound, focus.volume, focus.repeat);
        if (!focus.notifyEnd || (!settingsFile.current.notifications && !hooks)) return;
        const next = result.state.mode;
        const started = result.state.endsAt !== null;
        focusToast(
          result.ended === 'focus'
            ? {
                title: 'Focus session done',
                body: next === 'long' ? 'Time for a long break' : 'Time for a break',
                button: started ? null : next === 'long' ? 'Start long break' : 'Start break',
              }
            : {
                title: 'Break over',
                body: 'Time to focus',
                button: started ? null : 'Start focus',
              },
        );
      };
      if (!result.counted) return announce();
      void workspace
        .focusCounted(focus.autoCheck, new Date())
        .then((id) => log(`focus: session counted for ${id ?? 'no task'}`))
        .catch((error: unknown) => log(`focus: count failed: ${String(error)}`))
        .finally(announce);
    },
  });
  focusSaved = () => focusTimer.settled();
  powerMonitor.on('resume', () => focusTimer.check());
  app.on('before-quit', () => focusTimer.stop());
  if (hooks) hooks.focusEndNow = () => focusTimer.endNow();
  /** The main window on Focus (a Focus toast's body, mini's Focus settings…). */
  const showFocus = (settings = false): void => {
    showMain();
    const send = (): void => mainWindow.webContents.send(Channels.focusShow, settings);
    if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send);
    else send();
  };
  ipcMain.handle(Channels.focusTimer, (event) => (owns(event.sender) ? focusView() : null));
  ipcMain.on(Channels.focusCommand, (event, command: unknown) => {
    if (!owns(event.sender) || typeof command !== 'object' || command === null) return;
    const { kind, mode } = command as { kind?: unknown; mode?: unknown };
    if (kind === 'toggle' || kind === 'skip') focusTimer.command({ kind });
    else if (kind === 'mode' && (mode === 'focus' || mode === 'short' || mode === 'long'))
      focusTimer.command({ kind, mode });
    else if (kind === 'settings') showFocus(true);
  });
  ipcMain.handle(Channels.focusAction, (event, action: unknown) =>
    owns(event.sender) &&
    (action === 'clearFinished' || action === 'resetCounts' || action === 'removeAll')
      ? workspace.focusAction(action)
      : null,
  );
  ipcMain.handle(Channels.focusSetSettings, async (event, changes: unknown) => {
    if (!owns(event.sender) || typeof changes !== 'object' || changes === null) return focusView();
    const focus = readFocusSettings({ ...settingsFile.current.focus, ...changes });
    await settingsFile.update({ focus });
    workspace.focusCheckToBottom = focus.checkToBottom;
    focusTimer.settingsChanged();
    toWindows(Channels.focusTimerChanged, focusView());
    toWindows(Channels.mainChanged);
    log(`focus settings: ${JSON.stringify(focus)}`);
    return focusView();
  });
  // Play in the settings: the chosen sound, once, at the chosen volume.
  ipcMain.on(Channels.focusAlarm, (event, sound: unknown, volume: unknown) => {
    if (!owns(event.sender) || !ALARM_SOUNDS.some((each) => each === sound)) return;
    if (typeof volume !== 'number') return;
    playAlarm(sound as AlarmSound, Math.max(0, Math.min(100, volume)), 1);
  });
  const handleFocusActivation = (argv: readonly string[]): boolean => {
    const action = protocol ? findFocusActivation(argv, protocol) : null;
    if (!action) return false;
    log(`focus toast: ${action}`);
    if (action === 'start') focusTimer.startWaiting();
    else showFocus();
    return true;
  };

  /** Open on a reminder toast: the main window, with the task's list open and the task selected. */
  const reveal = (taskId: string): void => {
    const found = workspace.locate(taskId);
    if (!found) return;
    const send = (): void => mainWindow.webContents.send(Channels.mainReveal, found);
    if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send);
    else send();
  };
  // MINI-01, D-109: mini mode's own calls.
  ipcMain.on(Channels.miniToggle, (event) => {
    if (owns(event.sender)) mini.toggle();
  });
  ipcMain.on(Channels.miniHide, (event) => {
    if (mini.owns(event.sender)) mini.hide();
  });
  ipcMain.handle(Channels.miniState, (event) => (mini.owns(event.sender) ? mini.state() : null));
  ipcMain.on(Channels.miniSetState, (event, state: unknown) => {
    if (!mini.owns(event.sender) || typeof state !== 'object' || state === null) return;
    const { tab, listId, noteId } = state as { tab?: unknown; listId?: unknown; noteId?: unknown };
    mini.setState({
      ...((tab === 'today' || tab === 'inbox' || tab === 'note') && { tab: tab }),
      // D-158: the list the second tab shows (null: Inbox).
      ...(((typeof listId === 'string' && listId !== '') || listId === null) && { listId }),
      ...((typeof noteId === 'string' || noteId === null) && { noteId }),
    });
  });
  // MINI-02, D-157: mini's page takes the captures waiting for its note.
  ipcMain.handle(Channels.miniTakeCaptures, (event) =>
    mini.owns(event.sender) ? mini.takeCaptures() : [],
  );
  ipcMain.handle(Channels.miniSetOnTop, async (event, onTop: unknown) => {
    if (!mini.owns(event.sender) || typeof onTop !== 'boolean')
      return settingsFile.current.miniOnTop;
    await settingsFile.update({ miniOnTop: onTop });
    mini.setOnTop(onTop);
    return onTop;
  });
  // Open, double-click or Enter in mini: the main window at that place; mini stays.
  ipcMain.on(Channels.miniOpen, (event, place: unknown) => {
    if (!mini.owns(event.sender) || typeof place !== 'object' || place === null) return;
    const { listId, key, picture } = place as {
      listId?: unknown;
      key?: unknown;
      picture?: unknown;
    };
    if (typeof listId !== 'string') return;
    showMain();
    const shown = pictureView(picture);
    const target = {
      listId,
      key: typeof key === 'string' ? key : '',
      ...(shown && { picture: shown }),
    };
    const send = (): void => mainWindow.webContents.send(Channels.mainReveal, target);
    if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send);
    else send();
  });
  ipcMain.handle(Channels.miniGetAlerts, (event) => (mini.owns(event.sender) ? alerts : []));
  if (hooks) {
    hooks.showMini = () => mini.show(true);
    hooks.hideMini = () => mini.hide();
    // D-157: the hotkey into mini's note after its copy step (tests never send keys to other apps).
    hooks.captureIntoMini = (selection) => captureIntoMini(selection);
    hooks.miniVisible = () => mini.visible();
    // MINI-04, D-177: mini at the edge, Flint's start as the tab, the hotkey.
    hooks.miniEdge = () => mini.edge();
    hooks.miniStartCollapsed = () => mini.startCollapsed();
    hooks.miniToggle = () => mini.toggle();
    hooks.closedToasts = [];
  }
  /** REM-07, D-94: "N reminders you missed": Today, its Overdue card open, in view. */
  const showOverdue = (): void => {
    const send = (): void => mainWindow.webContents.send(Channels.mainOverdue);
    if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send);
    else send();
  };
  const handleActivation = (activation: ReminderActivation | null, from = 'toast'): void => {
    if (!activation) return;
    log(`${from} action "${activation.action}" for task ${activation.id}`);
    // D-109: acting in either place clears the other: the card in mini, the toast (Action Center).
    dropAlert(activation.id);
    if (from !== 'toast' && closeReminderToast(activation.id))
      log(`toast for ${activation.id} closed`);
    if (from !== 'toast') hooks?.closedToasts?.push(activation.id);
    const now = new Date();
    if (activation.action === 'open') {
      showMain();
      if (activation.id !== MISSED_SUMMARY_ID) reveal(activation.id);
      else showOverdue();
      return;
    }
    const run =
      activation.action === 'done'
        ? workspace.completeById(activation.id, now)
        : workspace.snoozeById(activation.id, now);
    run
      .then((done) => log(`reminder ${activation.action}: ${done ?? 'nothing to do'}`))
      .catch((error: unknown) => log(`reminder ${activation.action} failed: ${String(error)}`));
  };
  if (hooks) hooks.activate = (url: string) => handleActivation(activationOf([url]));
  ipcMain.on(Channels.miniAlertAction, (event, id: unknown, action: unknown) => {
    if (!mini.owns(event.sender) || typeof id !== 'string') return;
    // D-179: the card's X: only the card goes; the task keeps its reminder (Overdue shows it).
    if (action === 'dismiss') {
      dropAlert(id);
      return;
    }
    if (action !== 'done' && action !== 'snooze' && action !== 'open') return;
    handleActivation({ id, action: action }, 'mini');
  });
  /** The R-3 test toast (`flint-dev://dev/toast`, FLINT_TEST_TOAST). Development builds only. */
  const sendTestToast = (kind: ToastKind, id = 'k3f9'): void => {
    if (BUILD !== 'development' || !protocol) return;
    showReminderToast(
      { id, title: 'Fix null ref in tenant resolver', label: `Reminder · ${kind}`, kind },
      { protocol, hideText: settings.hideNotificationText },
      log,
    );
    log(`sent a ${kind} toast for task ${id}`);
  };
  // Development only: `flint-dev://dev/toast?kind=reminder` sends a test toast, so R-3 can be tested by a script.
  const handleDevCommand = (argv: readonly string[]): void => {
    if (BUILD !== 'development') return;
    const command = argv.find((argument) => argument.startsWith(`${protocol}://dev/toast`));
    if (!command) return;
    const url = new URL(command);
    const kind = (url.searchParams.get('kind') ?? 'reminder') as ToastKind;
    const id = url.searchParams.get('id') ?? 'k3f9';
    if (url.searchParams.get('kind') === 'plain') {
      // Diagnostic: a notification without custom toast XML.
      const plain = new Notification({ title: 'Flint test', body: `Plain notification ${id}` });
      plain.on('show', () => log(`plain notification shown (${id})`));
      plain.on('failed', (_event, error) => log(`plain notification failed (${id}): ${error}`));
      plain.show();
      log(`sent a plain notification (${id}); supported: ${String(Notification.isSupported())}`);
      return;
    }
    sendTestToast(kind, id);
  };
  // SPACE-06 (R-S1, R-S2; docs/06 §8, D-190): a join link from an invite e-mail (through the
  // site's join page) and the development-only spaces checks. Spaces aren't released yet, so only
  // development builds act on them; an installed Flint logs the link and does nothing.
  const spacesDeps: SpacesCheckDeps = {
    fetch: (url, init) => syncSession.fetch(url, init),
    open: openExternal,
    account: () => syncStore.readAccount(),
    folderName: BUILD === 'installed' ? 'Flint spaces' : 'Flint spaces (development)',
    development: BUILD !== 'installed',
    device: deviceName(),
    log,
    say: (title, detail) => {
      if (mainWindow.isDestroyed()) return;
      showMain();
      void dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: 'Flint',
        message: title,
        detail,
      });
    },
    network: (on) => {
      spacesBusy = Math.max(0, spacesBusy + (on ? 1 : -1));
    },
  };
  /** SPACE-06 (S3b): the join under way (one at a time), and how to cancel its sign-in. */
  let joining: { readonly cancel: () => void } | null = null;
  /** "The sign-in didn’t finish." */
  const sentence = (text: string): string => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}.`;
  const showJoining = (view: SpaceJoiningView): void => {
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send(Channels.mainSpaceJoining, view);
  };
  /** A join's end, told to the window: joined, why not, or (null) stopped by the user. */
  const joinDone = async (name: string, outcome: CreateOutcome | null): Promise<void> => {
    joining = null;
    let view: SpaceJoinedView;
    if (!outcome?.ok) view = { ok: false, problem: outcome?.problem ?? null };
    else {
      const space = (await spaceViews()).find((each) => each.id === outcome.space);
      view = {
        ok: true,
        space: outcome.space,
        name: space?.name ?? name,
        with: (space?.people ?? [])
          .filter((person) => person.address.toLowerCase() !== space?.account?.toLowerCase())
          .map((person) => person.name),
      };
    }
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send(Channels.mainSpaceJoined, view);
  };
  /** The last join again (its window's Try again). */
  let retryJoin: (() => void) | null = null;
  /** The Joining window's answer to a step with buttons (OneDrive). */
  let joinAnswer: ((answer: OneDriveJoinAnswer) => void) | null = null;
  /** Join on OneDrive (S5): the flow is `onedrive-join.ts`; here are its windows and accounts. */
  /** The invites that were opened since Flint started, by the space's file. */
  const usedInvites = new Set<string>();
  const startOneDriveJoin = (request: MicrosoftJoin): void => {
    if (!spaceHub || joining) return;
    usedInvites.add(request.spaceFile);
    retryJoin = () => startOneDriveJoin(request);
    const hub = spaceHub;
    showMain();
    let signing: SignIn<MicrosoftTokens> | null = null;
    let cancelled = false;
    joining = {
      cancel: () => {
        cancelled = true;
        signing?.cancel();
        joinAnswer?.('cancel');
      },
    };
    const files = { spaceFile: request.spaceFile, filesFile: request.filesFile };
    void joinOneDrive(
      {
        accounts: () =>
          Promise.resolve(
            [...accountTokens.keys()].filter((key) => readAccountKey(key).provider === 'microsoft'),
          ),
        signIn: microsoftSignIn,
        connect: connectMicrosoft,
        look: (_request, account) => hub.look({ ...files, account }),
        join: (_request, account) => hub.join({ ...files, account }),
        show: (step) => {
          const head = { name: request.name, provider: 'microsoft' as const };
          if (step.step !== 'question') return showJoining({ ...head, ...step });
          const { name: title, by, with: others, lists, notes, groups, size } = step.look;
          const { account } = step;
          showJoining({
            ...head,
            step: 'question',
            account,
            title,
            by,
            with: others,
            lists,
            notes,
            groups,
            size,
          });
        },
        answer: () =>
          new Promise((resolve) => {
            joinAnswer = (answer) => {
              joinAnswer = null;
              resolve(answer);
            };
          }),
        cancelled: () => cancelled,
        signing: (pending) => (signing = pending),
      },
      request,
    )
      .then((outcome) => joinDone(request.name, outcome))
      .catch((error: unknown) => {
        log(`spaces: joining failed: ${String(error)}`);
        return joinDone(request.name, {
          ok: false,
          problem: sentence(signInProblem(error)),
        });
      });
  };
  /**
   * Join (SPACE-06, D-189 Q6): Flint comes to the front saying what it is joining, Google's picker
   * opens in the browser showing only the space's two files, and Select there joins: the account
   * is added (or found), the space checked, made here and synced down.
   */
  const startJoin = (request: GoogleJoin): void => {
    if (!spaceHub || joining) return;
    usedInvites.add(request.spaceFile);
    retryJoin = () => startJoin(request);
    const hub = spaceHub;
    showMain();
    showJoining({ name: request.name, provider: 'google', step: 'browser' });
    const pending = syncConnection.pickSpace([request.spaceFile, request.filesFile]);
    let cancelled = false;
    joining = {
      cancel: () => {
        cancelled = true;
        pending.cancel();
      },
    };
    spacesBusy++;
    void pending.result
      .then(async (signed) => {
        // Google is done: the dialog says Flint is checking and making the space (the preview:
        // it sat on "Waiting for Google" for seconds after the browser had finished).
        if (!cancelled) showJoining({ name: request.name, provider: 'google', step: 'checking' });
        if (!signed.picked.includes(request.spaceFile))
          return {
            ok: false as const,
            problem: 'Select the space’s files in Google’s picker (both, then Select)',
          };
        await connectGoogle({ email: signed.email, refreshToken: signed.refreshToken });
        await refreshAccounts();
        return hub.join({
          spaceFile: request.spaceFile,
          filesFile: request.filesFile,
          account: signed.email,
        });
      })
      .then((outcome) => joinDone(request.name, outcome))
      .catch((error: unknown) => {
        if (!cancelled) log(`spaces: joining failed: ${String(error)}`);
        return joinDone(
          request.name,
          cancelled ? null : { ok: false, problem: sentence(signInProblem(error)) },
        );
      })
      .finally(() => {
        spacesBusy = Math.max(0, spacesBusy - 1);
      });
  };
  ipcMain.handle(Channels.mainSpaceJoinCancel, (event) => {
    if (owns(event.sender)) joining?.cancel();
  });
  ipcMain.handle(Channels.mainSpaceJoinAnswer, (event, answer: unknown) => {
    if (!owns(event.sender)) return;
    if (answer === 'join' || answer === 'again') joinAnswer?.(answer);
    else if (answer === 'retry') retryJoin?.();
    // Microsoft's approval page, for the administrator (never the clipboard in test runs, D-93).
    else if (answer === 'copy') {
      if (syncHooks) syncHooks.opened.push(`copied ${adminLink()}`);
      else void clipboard.writeText(adminLink());
    }
  });
  ipcMain.handle(Channels.mainSpaceJoinShow, (event) => {
    if (owns(event.sender) && joining && lastOpened) openExternal(lastOpened);
  });
  // Join with an invite link… (SPACE-06): the pasted link, read as the join page would.
  ipcMain.handle(Channels.mainSpaceJoinLink, (event, text: unknown) => {
    if (!owns(event.sender) || typeof text !== 'string') return null;
    const request = parseJoinPageLink(text.trim());
    if (!request) return { ok: false, problem: 'That isn’t a Flint invite link' };
    if (request.provider === 'microsoft') {
      startOneDriveJoin(request);
      return { ok: true };
    }
    if (!googleAvailable() && !syncHooks)
      return { ok: false, problem: 'This build can’t reach Google' };
    startJoin(request);
    return { ok: true };
  });
  // The link already copied, read once when the dialog opens (never in test runs, D-93).
  ipcMain.handle(Channels.mainSpaceClipboardLink, async (event) => {
    if (!owns(event.sender) || syncHooks) return null;
    const text = (await clipboard.readText()).trim();
    const request = parseJoinPageLink(text);
    // One that was used is no new invite, though it is still copied.
    if (!request || usedInvites.has(request.spaceFile)) return null;
    const known = await linkedSpaces(app.getPath('userData'));
    return known.some((link) => link.fileId === request.spaceFile) ? null : text;
  });
  const handleSpacesLaunch = (argv: readonly string[]): boolean => {
    if (!protocol) return false;
    const join = findJoinAppLink(argv, protocol);
    const invite = argv.map((argument) => parseInviteCheck(argument, protocol)).find(Boolean);
    const access = argv.map((argument) => parseAccessCheck(argument, protocol)).find(Boolean);
    if (!join && !invite && !access) return false;
    // SPACE-06 (S3b): a join link joins in every build that can reach Google (the fake one in test
    // runs); the R-S1/R-S2 checks stay development-only.
    if (join?.provider === 'microsoft') {
      startOneDriveJoin(join);
      return true;
    }
    if (join && (googleAvailable() || syncHooks)) {
      startJoin(join);
      return true;
    }
    if (BUILD !== 'development' || syncHooks || !googleAvailable()) {
      log('spaces: a join link or spaces check arrived; spaces are not in this build yet');
      return true;
    }
    if (invite) void createAndInvite(spacesDeps, invite);
    else if (access) void accessCheck(spacesDeps, access);
    return true;
  };
  const activationOf = (argv: readonly string[]): ReminderActivation | null =>
    protocol ? findActivation(argv, protocol) : null;
  app.on('second-instance', (_event, argv) => {
    log(`second launch: ${argv.slice(1).join(' ')}`);
    const activation = activationOf(argv);
    handleActivation(activation);
    const focusLaunch = handleFocusActivation(argv);
    handleDevCommand(argv);
    const spacesLaunch = handleSpacesLaunch(argv);
    // APP-01, D-68: starting Flint again by hand (Start menu, shortcut) shows its window.
    const devCommand = argv.some((argument) => argument.startsWith(`${protocol}://dev/`));
    if (!activation && !focusLaunch && !devCommand && !spacesLaunch && !argv.includes('--hidden'))
      showMain();
  });
  handleActivation(activationOf(process.argv));
  handleFocusActivation(process.argv);
  handleDevCommand(process.argv);
  handleSpacesLaunch(process.argv);

  // Test hooks are development-only: an installed Flint ignores these variables.
  const devEnv = (name: string): string | undefined =>
    BUILD === 'development' ? process.env[name] : undefined;
  const benchHooks = {
    waitFocused: (timeout: number) => waitFor(focusedWaiters, timeout),
    waitCaptured: (timeout: number) => waitFor(capturedWaiters, timeout),
  };
  const quitAfter = (run: Promise<void>): void => {
    void run.finally(() => {
      quitting = true;
      app.quit();
    });
  };
  const benchIterations = Number(devEnv('FLINT_BENCH') ?? 0);
  if (__FLINT_BENCH_BUILD__) {
    // The R-1 laptop benchmark build does nothing else (docs/06 §1). Other builds don't contain it.
    popup.window.webContents.once('did-finish-load', () =>
      quitAfter(
        import('./laptop-bench.js').then(({ runLaptopBench }) =>
          runLaptopBench(popup, benchHooks, CAPTURE_HOTKEY, hotkeys.get('capture').registered, log),
        ),
      ),
    );
  } else if (benchIterations > 0) {
    popup.window.webContents.once('did-finish-load', () =>
      quitAfter(
        runBench(popup, benchHooks, CAPTURE_HOTKEY, benchIterations).then((result) => {
          writeFileSync(
            join(app.getPath('userData'), 'bench-r1.json'),
            `${JSON.stringify(result, null, 2)}\n`,
          );
          console.log(`FLINT_BENCH_RESULT ${JSON.stringify(result)}`);
        }),
      ),
    );
  } else if (!STARTED_AT_LOGIN) {
    // APP-01, D-68: a manual start (Start menu, shortcut, the installer's finish) shows the main
    // window; only the start-with-Windows launch (`--hidden`) stays in the tray.
    showMain();
  }
  // MINI-04, D-177 Q8: every start shows mini as the edge tab (the one exception to D-68's tray
  // start), made after the capture popup is ready so the popup never waits for it. Test runs show
  // it only when a test asks (`miniStartCollapsed`), so the other tests see Flint as before.
  if (
    settingsFile.current.miniStartCollapsed &&
    !hooks &&
    !__FLINT_BENCH_BUILD__ &&
    benchIterations === 0
  ) {
    if (popup.window.webContents.isLoading())
      popup.window.webContents.once('did-finish-load', () => mini.startCollapsed());
    else mini.startCollapsed();
  }

  const testToast = devEnv('FLINT_TEST_TOAST') as ToastKind | undefined;
  if (testToast) setTimeout(() => sendTestToast(testToast), 1500);

  // D-116: every handler is registered: the pages' calls can go (asked or told, whichever is first).
  setUp = true;
  toWindows(Channels.mainStarted);
}

/** A chip-sized thumbnail of a pasted image (CAP-06). */
function thumbnail(image: Electron.NativeImage): string {
  return image.isEmpty() ? '' : image.resize({ height: 28 }).toDataURL();
}

function waitFor<T>(waiters: ((value: T) => void)[], timeout: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const index = waiters.indexOf(done);
      if (index >= 0) waiters.splice(index, 1);
      resolve(null);
    }, timeout);
    function done(value: T): void {
      clearTimeout(timer);
      resolve(value);
    }
    waiters.push(done);
  });
}

/**
 * Interface size (UI-12, D-81): Ctrl+= (Ctrl++), Ctrl+− and Ctrl+0 zoom the main window, remembered
 * per display; moving the window to another display takes that display's size. The level shows
 * briefly in the window. The title bar's strip grows with the page, so Windows' caption buttons do
 * too. Handled before the page and any menu sees the keys.
 */
function setUpZoom(window: BrowserWindow): void {
  const zooms = new ZoomFile(join(app.getPath('userData'), 'zoom.json'));
  // NAV-07, D-83: the context panel hidden or not, per display too.
  const panels = new PanelFile(join(app.getPath('userData'), 'panel.json'));
  const loaded = Promise.all([zooms.load(), panels.load()]);
  const displayOf = (): string => displayKey(screen.getDisplayMatching(window.getBounds()));
  let shownOn = '';
  const apply = (show: boolean): void => {
    if (window.isDestroyed()) return;
    shownOn = displayOf();
    const factor = zooms.get(shownOn);
    window.webContents.setZoomFactor(factor);
    window.setTitleBarOverlay({
      color: '#0D0E10',
      symbolColor: '#7C7F84',
      height: Math.round(40 * factor),
    });
    if (show) window.webContents.send(Channels.mainZoomed, factor);
    window.webContents.send(Channels.mainPanel, panels.hidden(shownOn));
  };
  ipcMain.on(Channels.mainSetPanel, (event, hidden: unknown) => {
    if (event.sender !== window.webContents || typeof hidden !== 'boolean') return;
    void panels
      .set(displayOf(), hidden)
      .catch((error: unknown) => log(`panel not saved: ${String(error)}`));
  });
  window.webContents.on('did-finish-load', () => void loaded.then(() => apply(false)));
  let timer: NodeJS.Timeout | undefined;
  window.on('move', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!window.isDestroyed() && displayOf() !== shownOn) apply(true);
    }, 250);
  });
  const zoomBy = async (how: ZoomRequest): Promise<void> => {
    const display = displayOf();
    await zooms
      .set(display, stepZoom(zooms.get(display), how))
      .catch((error: unknown) => log(`zoom not saved: ${String(error)}`));
    apply(true);
  };
  // Real key presses: before the page and any menu sees them.
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return;
    const how = zoomKey(input.key, input.code);
    if (!how) return;
    event.preventDefault();
    void zoomBy(how);
  });
  // Keys that reach the page anyway (synthesized ones, as in the end-to-end tests) ask here.
  // D-102: Settings' Interface size sets an exact level too.
  ipcMain.handle(Channels.mainZoom, (event, how: unknown) =>
    event.sender === window.webContents && isZoomRequest(how) ? zoomBy(how) : undefined,
  );
  // D-102: the level on this display now, for Settings.
  ipcMain.handle(Channels.mainZoomLevel, async (event) => {
    if (event.sender !== window.webContents) return 1;
    await loaded;
    return zooms.get(displayOf());
  });
}

/**
 * D-84: a video, streamed: the whole file, or the range a player asks for (seeking), so even a large
 * linked video never has to be read at once.
 */
async function streamFile(file: string, range: string | null): Promise<Response> {
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    return new Response('Not found', { status: 404 });
  }
  const type = contentType(file);
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (!match) {
    const body = Readable.toWeb(createReadStream(file)) as ReadableStream;
    return new Response(body, {
      headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' },
    });
  }
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2] || 0));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start >= size || start > end)
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream;
  return new Response(body, {
    status: 206,
    headers: {
      'Content-Type': type,
      'Content-Length': String(end - start + 1),
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
    },
  });
}
