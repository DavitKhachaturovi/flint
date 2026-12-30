/**
 * Microsoft's sign-in on the desktop (S5, D-197): in the default browser, answered to a listener on
 * this PC. What it asks and answers is shared with the phone (D-223): `packages/core/src/microsoft/`.
 */
import {
  exchangeMicrosoft,
  microsoftRefusal,
  microsoftSignInPage,
  type MicrosoftAccess,
  type MicrosoftTokens,
} from '@flint/core/microsoft';
import { browserSignIn, type Fetch, type SignIn } from './oauth.js';

export {
  adminLink,
  GRAPH,
  isMicrosoftRequest,
  MICROSOFT_CLIENT_ID,
  NeedsAdmin,
  refreshMicrosoft,
  type MicrosoftAccess,
  type MicrosoftTokens,
} from '@flint/core/microsoft';

/** Microsoft's sign-in in the default browser; `hint`: the address to sign in with again. */
export function signInMicrosoft(
  open: (url: string) => void,
  fetch: Fetch,
  hint?: string,
  access: MicrosoftAccess = 'all',
): SignIn<MicrosoftTokens> {
  return browserSignIn<MicrosoftTokens>({
    open,
    // As registered: Microsoft ignores the port of a localhost address, never its name.
    redirect: (port) => `http://localhost:${port}`,
    url: (request) => microsoftSignInPage({ ...request, access, hint }),
    exchange: (code, verifier, redirect) =>
      exchangeMicrosoft({ code, verifier, redirect }, fetch, access),
    failed: "OneDrive wasn't connected.",
    refused: (error, answer) => microsoftRefusal(error, answer.get('error_description')),
  });
}
