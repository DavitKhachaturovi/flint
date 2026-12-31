/** Spaces (SPACE-01 to SPACE-11, D-189, D-190): what needs no Electron, shared with the phone later. */
export {
  JOIN_NAME_MAX,
  JOIN_PAGE,
  cleanJoinName,
  findJoinAppLink,
  joinAppLink,
  joinPageLink,
  parseJoinAppLink,
  parseJoinPageLink,
  type GoogleJoin,
  type JoinRequest,
  type MicrosoftJoin,
  type SpaceProvider,
} from './join-link.js';
export {
  PERSONAL_SPACE,
  SPACE_ID,
  SPACE_NAME_MAX,
  cleanSpaceName,
  freeSpaceName,
  readSpaceFile,
  writeSpaceFile,
  type SpaceFile,
} from './space-file.js';
export {
  gmailComposeUrl,
  inviteEmail,
  isGmailAddress,
  mailtoUrl,
  type InviteEmail,
} from './invite.js';
export {
  PERSONAL_KEYS,
  applyPersonal,
  splitPersonal,
  type PersonalFields,
  type PersonalKey,
  type PersonalSplit,
} from './personal.js';
export {
  MINE_KEEP_DAYS,
  MINE_MAX_TASKS,
  mergeMine,
  mineFields,
  pruneMine,
  readMineFile,
  recordMine,
  sameMine,
  writeMineFile,
  type MineAbout,
  type MineEntry,
  type MineField,
  type MineFile,
  type MineRead,
} from './mine-file.js';
export { rejoinBase, rejoinState } from './rejoin.js';
export {
  copyMayGo,
  followMoves,
  mergeMoved,
  readMoved,
  sharedHash,
  wholeHash,
  type MovedTo,
} from './moved-copies.js';
export {
  FILES_MIME_TYPE,
  MINE_MIME_TYPE,
  SPACE_MIME_TYPE,
  SpaceStoreError,
  type SpaceFileRef,
  type SpaceMember,
  type SpaceRevision,
  type SpaceStore,
  type SpaceStoreProblem,
} from './store.js';
export { FakeSpaceStore } from './fake-store.js';
export {
  WRITE_TRIES,
  writeSafely,
  type Merge3,
  readPendingWrite,
  type MergeHistory,
  type PendingWrite,
  type WriteJournal,
  type Written,
} from './write-safely.js';
export {
  crc32,
  readZip,
  writeZip,
  ZipError,
  type ZipCodec,
  type ZipEntry,
  type ZipLimits,
  type ZipProblem,
} from './zip.js';
export {
  SPACE_ARCHIVE_LIMITS,
  SPACE_META,
  SpaceArchiveError,
  readSpaceArchive,
  writeSpaceArchive,
  type SpaceArchive,
  type SpaceArchiveProblem,
  type SpaceMetaName,
} from './space-archive.js';
export { sha256 } from './sha256.js';
export {
  FILES_LIMITS,
  FILES_MAX_BYTES,
  FilesArchiveError,
  attachmentEntry,
  filesTotal,
  isAttachmentName,
  mergeFiles,
  pruneFiles,
  readFilesArchive,
  writeFilesArchive,
  type FilesArchive,
  type FilesProblem,
  type SpaceAttachment,
} from './files-archive.js';
export {
  NEVER_FROM_OTHERS,
  isSafeAttachmentName,
  isSafeFileName,
  isSafeLabel,
  nameTaken,
  windowsKeys,
} from './untrusted-names.js';
export { listIdOf, mergeSpaceLists, spaceMerge3, type SpaceListsMerge } from './space-merge.js';
export {
  MOVING_PREFIX,
  SpaceRoundError,
  spaceRound,
  type LocalSpace,
  type SpaceBase,
  type SpaceRoundOptions,
  type SpaceRoundReport,
} from './space-sync.js';
export {
  MineRoundError,
  emptyMine,
  mineRound,
  type MineRoundOptions,
  type MineRoundReport,
  type MineState,
} from './mine-round.js';
export {
  filesRound,
  type FilesRoundOptions,
  type FilesRoundReport,
  type FilesState,
  type LocalFiles,
  type UnreadableFiles,
} from './files-round.js';
export {
  SPACE_SYNC_VERSION,
  SpaceVersionError,
  checkSpaceVersion,
  mergeSpaceCompat,
  readSpaceCompat,
  withSpaceDevice,
  writeSpaceCompat,
  type SpaceCompat,
  type SpaceDevice,
} from './space-compat.js';
export {
  mergeSpaceGroups,
  readSpaceGroups,
  writeSpaceGroups,
  type SpaceGroup,
} from './space-groups.js';
export {
  mergeSpaceItems,
  readSpaceItems,
  writeSpaceItems,
  type ItemTimes,
  type SpaceItem,
  type SpaceItems,
} from './space-items.js';
export {
  mergeSpacePeople,
  readSpacePeople,
  withMembers,
  currentPeople,
  writeSpacePeople,
  type SpacePerson,
} from './space-people.js';
export {
  mergeSpaceRemoved,
  readSpaceRemoved,
  withUnshared,
  writeSpaceRemoved,
  type SpaceRemoval,
} from './space-removed.js';
