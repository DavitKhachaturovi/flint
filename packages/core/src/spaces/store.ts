/**
 * SPACE-02, SPACE-05 (D-190, docs/05 §5): what spaces need from a cloud provider, provider-neutral.
 * A space is a fixed set of files in one member's account (`.flintspace`, `.flintfiles`; each
 * member's own `.flintmine` in theirs, 04 §9). A store only reads, writes with an expected revision,
 * creates and shares files and lists who has them; merging, the archive checks (Q11) and the
 * write-gap repair (Q9) live in core and name no provider. Google Drive and OneDrive implement it
 * in the app; `FakeSpaceStore` (several members, revisions, failures) runs it in unit tests and,
 * through `FLINT_E2E`, in end-to-end tests, so they reach no network.
 */

/** A space file as the provider reports it. */
export interface SpaceFileRef {
  readonly id: string;
  /** Changes whenever the content changes (Drive's `headRevisionId`, OneDrive's eTag). */
  readonly revision: string;
  readonly size: number;
  /** When it was last written, by the provider's clock (ms): the `.flintmine` clock rule's bound. */
  readonly modifiedTime: number;
}

/** One stored revision of a file, newest last (for the write-gap check, Q9). */
export interface SpaceRevision {
  readonly revision: string;
  readonly modifiedTime: number;
  /** Its size, when the provider lists it (a write is found among them by its content). */
  readonly size?: number;
}

/** Someone with access to a space's files, as the provider reports them. */
export interface SpaceMember {
  readonly name: string;
  readonly address: string;
  /** Whose account holds the files. */
  readonly owner: boolean;
}

export type SpaceStoreProblem =
  /** No network, or the provider unreachable. */
  | 'offline'
  /** The sign-in expired or access was revoked. */
  | 'auth'
  /** The provider's storage is full. */
  | 'quota'
  /** The file is gone (deleted, trashed, or no longer shared with this account). */
  | 'gone'
  /** The file changed since the revision expected: read, merge and write again. */
  | 'changed'
  /** The provider has no account for that address (Drive's silent share, R-S2). */
  | 'no-account'
  /** The space is in an organisation's storage, which didn't share with that address (D-222). */
  | 'outside'
  | 'other';

export class SpaceStoreError extends Error {
  readonly problem: SpaceStoreProblem;

  constructor(problem: SpaceStoreProblem, message: string = problem) {
    super(message);
    this.name = 'SpaceStoreError';
    this.problem = problem;
  }
}

export interface SpaceStore {
  /**
   * Whether `write` with `expect` is truly conditional: another write in between is always refused.
   * No provider's is: Drive checks just before writing, and OneDrive's `If-Match` let both through in
   * 8 of 70 races (R-S4), so core checks `revisions` after writing (Q9).
   */
  readonly conditionalWrites: boolean;
  info(fileId: string): Promise<SpaceFileRef>;
  /** `onBytes`: told how much has come, where the provider's client can say. */
  read(
    fileId: string,
    onBytes?: (bytes: number) => void,
  ): Promise<{ readonly ref: SpaceFileRef; readonly content: Uint8Array }>;
  /** Writes the file whole. Throws `changed` when its revision is no longer `expect`. */
  write(fileId: string, content: Uint8Array, expect: string): Promise<SpaceFileRef>;
  /** The file's stored revisions, oldest first (kept 30 days by Drive). */
  revisions(fileId: string): Promise<readonly SpaceRevision[]>;
  /** One stored revision's content. */
  readRevision(fileId: string, revision: string): Promise<Uint8Array>;
  /** A new file in this account's spaces folder. */
  create(name: string, mimeType: string, content: Uint8Array): Promise<SpaceFileRef>;
  /** Gives `address` write access to the files, without the provider's own e-mail (Q18). */
  share(fileIds: readonly string[], address: string): Promise<void>;
  /** Takes access away (Remove from space); the file stays with its owner. */
  unshare(fileIds: readonly string[], address: string): Promise<void>;
  members(fileId: string): Promise<readonly SpaceMember[]>;
  /** Whether this account holds the file, where the provider can say so better than by address. */
  owned?(fileId: string): Promise<boolean>;
  /**
   * SPACE-09 (D-190 Q10): this account's own `.flintmine` for a space (`name`, made on first use
   * in this account's spaces folder, never shared). Found again from any of the account's devices
   * by the space's ID, never by its name; were two made at once, every device takes the oldest.
   * `known`: the one found before, used as long as it is still this account's file for the space
   * (the provider is searched only otherwise: a search can lag behind a file just made).
   */
  mine(space: string, name: string, known?: string): Promise<SpaceFileRef>;
  /**
   * D-190 Q23: this account's own `.flintmine` files, each with the space it is for: how your
   * other devices find your spaces (each file names its space's files).
   */
  mines(): Promise<readonly { readonly fileId: string; readonly space: string }[]>;
  /**
   * SPACE-08 (D-190 Q13): the creator's Leave ends a space: its files to the provider's trash
   * (Drive keeps them 30 days), never deleted for good. Only the owner can.
   */
  trash(fileIds: readonly string[]): Promise<void>;
}

/** The space's two files' types (D-190 Q8): Google's picker can show only Flint spaces. */
export const SPACE_MIME_TYPE = 'application/vnd.flintnotes.space';
export const FILES_MIME_TYPE = 'application/vnd.flintnotes.space-files';

/** The `.flintmine` file's type (Proposed). */
export const MINE_MIME_TYPE = 'application/vnd.flintnotes.space-mine';
