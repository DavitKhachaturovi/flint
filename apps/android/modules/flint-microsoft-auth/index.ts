/**
 * Microsoft's sign-in on Android (MOB-13, D-223, docs/05 §8): the native module's typed face.
 */
import { requireNativeModule } from 'expo';

export interface SignInSecrets {
  /** PKCE's verifier, sent only with the code. */
  readonly verifier: string;
  readonly challenge: string;
  readonly state: string;
}

interface FlintMicrosoftAuth {
  readonly redirect: string;
  secrets(): SignInSecrets;
  open(page: string): Promise<string | null>;
  keep(secret: string): Promise<void>;
  kept(): Promise<string | null>;
  forget(): Promise<void>;
}

const native = requireNativeModule<FlintMicrosoftAuth>('FlintMicrosoftAuth');

/** The address Microsoft answers to, as registered with it: `<package>://auth`. */
export const REDIRECT = native.redirect;

/** New random values for one sign-in. */
export const signInSecrets = (): SignInSecrets => native.secrets();

/** Microsoft's page in the phone's browser: the address it answered with, or null when closed. */
export const openSignIn = (page: string): Promise<string | null> => native.open(page);

/** The sign-in, encrypted on this phone; `kept` is null when there is none that can be read. */
export const keepSignIn = (secret: string): Promise<void> => native.keep(secret);
export const keptSignIn = (): Promise<string | null> => native.kept();
export const forgetSignIn = (): Promise<void> => native.forget();
