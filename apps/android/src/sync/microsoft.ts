import { fetch } from 'expo/fetch';
import {
  forgetSignIn,
  keepSignIn,
  keptSignIn,
  openSignIn,
  REDIRECT,
  signInSecrets,
} from '../../modules/flint-microsoft-auth';
import { MicrosoftPlace } from './microsoft-account';

/** OneDrive on this phone (MOB-13, D-223): one sign-in at a time. */
export const microsoft = new MicrosoftPlace({
  fetch: (url, init) => fetch(url, init),
  open: openSignIn,
  secrets: signInSecrets,
  redirect: REDIRECT,
  safe: { keep: keepSignIn, kept: keptSignIn, forget: forgetSignIn },
});
