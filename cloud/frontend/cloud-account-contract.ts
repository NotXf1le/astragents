import type { AppAccessGate, AppLegalConsent } from '../../web-frontend/src/app-contracts';
import type { CloudPublicUser } from '../../shared/cloud-api';
import {
  isRecord,
  requireDateString,
  requireFiniteNumber,
  requireNonNegativeInteger,
  requireRecord,
  requireString,
} from './cloud-validation';

type CloudAccountState = 'ACTIVE' | 'BLOCKED' | 'DELETED' | 'IDENTITY_REVOKED' | 'UNREGISTERED';

type CloudLegalAcceptance = {
  termsVersion: string;
  privacyVersion: string;
  termsAccepted: boolean;
  privacyAccepted: boolean;
  acceptanceRequired: boolean;
};

export type CloudAuthContext = {
  authenticated: boolean;
  identityProvider?: 'MANAGED_AUTH'|'CHATGPT_SITES';
  webResearchEnabled?: boolean;
  registrationRequired: boolean;
  accountState: CloudAccountState;
  signInPath: string;
  csrfToken: string;
  suggestedUsername?: string;
  suggestedName?: string;
  termsVersion?: string;
  privacyVersion?: string;
  legalAcceptance: CloudLegalAcceptance | null;
  user: CloudPublicUser | null;
};

export function parseAuthContext(value: unknown): CloudAuthContext {
  const body = requireRecord(value, 'Authentication response is invalid.');
  const authenticated = body.authenticated === true;
  const signInPath = safePlatformPath(body.signInPath, '/signin-with-chatgpt');
  const csrfToken = requireString(body.csrfToken, 'CSRF token is missing.');
  if (!authenticated) {
    return {
      authenticated: false,
      registrationRequired: true,
      accountState: 'UNREGISTERED',
      signInPath,
      csrfToken,
      legalAcceptance: null,
      user: null,
    };
  }

  if (typeof body.registrationRequired !== 'boolean') {
    throw new Error('Registration state is invalid.');
  }
  const registrationRequired = body.registrationRequired;
  const accountState = parseAccountState(body.accountState);
  const identity = isRecord(body.identity) ? body.identity : {};
  const legal = isRecord(body.legal) ? body.legal : {};
  const fullName = typeof identity.fullName === 'string' ? identity.fullName.trim().slice(0, 32) : undefined;
  const suggestedUsername = typeof body.suggestedUsername === 'string' ? body.suggestedUsername : undefined;
  const termsVersion = requireString(legal.termsVersion, 'Current Terms version is invalid.');
  const privacyVersion = requireString(legal.privacyVersion, 'Current Privacy version is invalid.');
  const legalAcceptance = parseLegalAcceptance(body.legalAcceptance);
  if (
    legalAcceptance.termsVersion !== termsVersion
    || legalAcceptance.privacyVersion !== privacyVersion
  ) {
    throw new Error('Legal version state is inconsistent.');
  }
  const user = body.user === null || body.user === undefined ? null : parsePublicUser(body.user);
  if (accountState === 'UNREGISTERED') {
    if (!registrationRequired || user) throw new Error('Unregistered account state is inconsistent.');
  } else if (registrationRequired) {
    throw new Error('Registered account state is inconsistent.');
  }
  if ((accountState === 'ACTIVE' || accountState === 'BLOCKED') && !user) {
    throw new Error('Active account profile is missing.');
  }
  if (
    (accountState === 'ACTIVE' && user?.status !== 'ACTIVE')
    || (accountState === 'BLOCKED' && user?.status !== 'BLOCKED')
    || (accountState === 'DELETED' && user && user.status !== 'DELETED')
  ) {
    throw new Error('Account and public profile states are inconsistent.');
  }
  return {
    authenticated: true,
    ...(identity.provider==='MANAGED_AUTH'||identity.provider==='CHATGPT_SITES'?{identityProvider:identity.provider}:{}),
    ...(body.webResearchEnabled===true?{webResearchEnabled:true}:{}),
    registrationRequired,
    accountState,
    signInPath,
    csrfToken,
    ...(suggestedUsername ? { suggestedUsername } : {}),
    ...(fullName ? { suggestedName: fullName } : {}),
    termsVersion,
    privacyVersion,
    legalAcceptance,
    user,
  };
}

function parseAccountState(value: unknown): CloudAccountState {
  if (
    value !== 'ACTIVE'
    && value !== 'BLOCKED'
    && value !== 'DELETED'
    && value !== 'IDENTITY_REVOKED'
    && value !== 'UNREGISTERED'
  ) {
    throw new Error('Account state is invalid.');
  }
  return value;
}

export function parseLegalAcceptance(value: unknown): CloudLegalAcceptance {
  const legal = requireRecord(value, 'Legal acceptance state is invalid.');
  if (
    typeof legal.termsAccepted !== 'boolean'
    || typeof legal.privacyAccepted !== 'boolean'
    || typeof legal.acceptanceRequired !== 'boolean'
  ) {
    throw new Error('Legal acceptance state is invalid.');
  }
  const termsVersion = requireString(legal.termsVersion, 'Accepted Terms version is invalid.');
  const privacyVersion = requireString(legal.privacyVersion, 'Accepted Privacy version is invalid.');
  if (legal.acceptanceRequired === (legal.termsAccepted && legal.privacyAccepted)) {
    throw new Error('Legal acceptance state is inconsistent.');
  }
  return {
    termsVersion,
    privacyVersion,
    termsAccepted: legal.termsAccepted,
    privacyAccepted: legal.privacyAccepted,
    acceptanceRequired: legal.acceptanceRequired,
  };
}

export function legalConsent(value: CloudLegalAcceptance): AppLegalConsent {
  return {
    termsVersion: value.termsVersion,
    privacyVersion: value.privacyVersion,
  };
}

export function accessGate(context: CloudAuthContext): AppAccessGate | undefined {
  if (context.accountState === 'BLOCKED') return { kind: 'BLOCKED' };
  if (context.accountState === 'DELETED') return { kind: 'DELETED' };
  if (context.accountState === 'IDENTITY_REVOKED') return { kind: 'IDENTITY_REVOKED' };
  if (
    context.accountState === 'ACTIVE'
    && context.legalAcceptance?.acceptanceRequired
  ) {
    return {
      kind: 'LEGAL_ACCEPTANCE_REQUIRED',
      ...legalConsent(context.legalAcceptance),
    };
  }
  return undefined;
}

export function parsePublicUser(value: unknown): CloudPublicUser {
  const user = requireRecord(value, 'Public user response is invalid.');
  const palette = parsePalette(user.palette);
  const status = user.status;
  if (status !== 'ACTIVE' && status !== 'BLOCKED' && status !== 'DELETED') {
    throw new Error('Public user status is invalid.');
  }
  return {
    id: requireString(user.id, 'Public user identifier is invalid.'),
    username: requireString(user.username, 'Public username is invalid.'),
    displayName: requireString(user.displayName, 'Display name is invalid.'),
    palette,
    status,
    completedCount: requireNonNegativeInteger(user.completedCount, 'Completed result count is invalid.'),
    consensusContributionCount: requireNonNegativeInteger(user.consensusContributionCount, 'Contribution count is invalid.'),
    calibrationScore: requireFiniteNumber(user.calibrationScore, 'Calibration score is invalid.'),
    createdAt: requireDateString(user.createdAt, 'Account creation time is invalid.'),
  };
}

export function parsePalette(value: unknown): [string, string, string] {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error('Profile palette is invalid.');
  }
  const [first, second, third] = value;
  if (!isColor(first) || !isColor(second) || !isColor(third)) {
    throw new Error('Profile palette is invalid.');
  }
  return [first, second, third];
}

function isColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/u.test(value);
}

function safePlatformPath(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return fallback;
  return value;
}
