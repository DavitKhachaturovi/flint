/**
 * Google sign-in for Drive on Android (MOB-13, D-165, docs/05 §8): the native module's typed face.
 */
import { requireNativeModule } from 'expo';

export interface GoogleToken {
  readonly accessToken: string | null;
  readonly scopes: readonly string[];
}

interface FlintGoogleAuth {
  chooseAccount(current: string | null): Promise<string | null>;
  authorize(email: string, scopes: readonly string[], interactive: boolean): Promise<GoogleToken>;
  pickFiles(email: string, scope: string, files: readonly string[]): Promise<GoogleToken>;
  clearToken(token: string): Promise<void>;
}

const native = requireNativeModule<FlintGoogleAuth>('FlintGoogleAuth');

/** The one scope: only files Flint created (non-sensitive, D-161). */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

/** Android's account list: the address chosen, or null when it was closed. */
export function chooseAccount(current: string | null): Promise<string | null> {
  return native.chooseAccount(current);
}

/** An access token for that account's Drive; `interactive`: Google's consent may show. */
export function authorizeDrive(email: string, interactive: boolean): Promise<GoogleToken> {
  return native.authorize(email, [DRIVE_SCOPE], interactive);
}

/** Google's page with just these files, for the user to pick them (SPACE-06). */
export function pickFiles(email: string, files: readonly string[]): Promise<GoogleToken> {
  return native.pickFiles(email, DRIVE_SCOPE, files);
}

export function clearToken(token: string): Promise<void> {
  return native.clearToken(token);
}
