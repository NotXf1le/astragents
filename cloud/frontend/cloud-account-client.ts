import type { BrowserProfile, BrowserProfileSnapshot, ProfileSaveResult } from '../../web-frontend/src/app-contracts';
import type { CloudPublicUser } from '../../shared/cloud-api';
import { parsePublicUser, parseLegalAcceptance } from './cloud-account-contract';
import type { CloudAuthContext } from './cloud-account-contract';
import { requireRecord, requireString } from './cloud-validation';
import { clearAuthIntent, managedFetch, readAuthIntent, signOutManaged } from './managed-auth';
import { readJsonResponse } from './cloud-response';
import { CloudTransport } from './cloud-transport';

export class CloudAccountClient {
  private context: CloudAuthContext;
  private snapshot: BrowserProfileSnapshot;
  private readonly requiresExplicitSignup: boolean;
  readonly transport: CloudTransport;

  constructor(context: CloudAuthContext, initialSnapshot?: BrowserProfileSnapshot) {
    this.context = context;
    this.transport = new CloudTransport(() => this.context.csrfToken);
    this.requiresExplicitSignup=context.registrationRequired&&(readAuthIntent()==='login'||context.identityProvider==='MANAGED_AUTH');
    this.snapshot = structuredClone(initialSnapshot ?? cloudSnapshot(context.accountState === 'ACTIVE' ? context.user : null));
  }

  get researchOwnerScope():string|undefined {return this.context.accountState==='ACTIVE'?this.context.user?.id:undefined;}

  get canLinkExistingNative():boolean {return this.context.authenticated&&this.context.registrationRequired&&this.context.identityProvider==='MANAGED_AUTH';}

  async linkExistingNative():Promise<void> {
    if(!this.canLinkExistingNative)throw new Error('This sign-in cannot be linked.');
    const response=await managedFetch('/api/v1/me/identities/link',{
      method:'POST',credentials:'same-origin',headers:{accept:'application/json','content-type':'application/json','x-csrf-token':this.context.csrfToken},body:JSON.stringify({attach:'MANAGED_AUTH'})
    });
    if(response.status===401){
      // Preserve the managed session while obtaining the second proof.
      window.location.assign(this.context.signInPath);return;
    }
    await readJsonResponse(response);
    clearAuthIntent();
    window.location.assign('/');
  }

  async saveCloudProfile(profile: BrowserProfile): Promise<ProfileSaveResult> {
    if (!this.context.authenticated) {
      throw new Error('Sign in before creating an Astragents profile.');
    }

    if (this.context.registrationRequired) {
      if (this.requiresExplicitSignup&&readAuthIntent()!=='signup'&&!(this.context.identityProvider==='MANAGED_AUTH'&&readAuthIntent()==='email-login')) throw new Error('Choose Sign up explicitly before creating a profile.');
      if (!this.context.termsVersion || !this.context.privacyVersion) {
        throw new Error('Current legal document versions are unavailable.');
      }
      const response = await this.transport.mutate('/api/v1/registrations', 'POST', {
        username: profile.handle,
        displayName: profile.name,
        palette: profile.palette,
        termsVersion: this.context.termsVersion,
        privacyVersion: this.context.privacyVersion,
      });
      const body = requireRecord(response, 'Registration response is invalid.');
      const user = parsePublicUser(body.user);
      const recoveryCode = requireString(body.recoveryCode, 'Recovery code is missing.');
      this.context = {
        ...this.context,
        registrationRequired: false,
        accountState: 'ACTIVE',
        legalAcceptance: this.context.legalAcceptance ? {
          ...this.context.legalAcceptance,
          termsAccepted: true,
          privacyAccepted: true,
          acceptanceRequired: false,
        } : null,
        user,
      };
      this.setUser(user);
      clearAuthIntent();
      return { snapshot: structuredClone(this.snapshot), recoveryCode };
    }

    const response = await this.transport.mutate('/api/v1/me/profile', 'PATCH', {
      username: profile.handle,
      displayName: profile.name,
      palette: profile.palette,
    });
    const user = parsePublicUser(requireRecord(response, 'Profile response is invalid.').user);
    this.context = { ...this.context, user };
    this.setUser(user);
    return { snapshot: structuredClone(this.snapshot) };
  }

  async acceptCurrentLegal(): Promise<void> {
    if (
      this.context.accountState !== 'ACTIVE'
      || !this.context.legalAcceptance
      || !this.context.legalAcceptance.acceptanceRequired
    ) {
      throw new Error('No current legal acceptance is pending.');
    }
    const response = requireRecord(await this.transport.mutate('/api/v1/me/legal-acceptances', 'POST', {
      termsVersion: this.context.legalAcceptance.termsVersion,
      privacyVersion: this.context.legalAcceptance.privacyVersion,
    }), 'Legal acceptance response is invalid.');
    const legalAcceptance = parseLegalAcceptance(response.legalAcceptance);
    if (legalAcceptance.acceptanceRequired) {
      throw new Error('The current legal versions were not accepted.');
    }
    this.context = { ...this.context, legalAcceptance };
  }

  async recoverAccount(recoveryCode: string): Promise<ProfileSaveResult> {
    const response = requireRecord(await this.transport.mutate('/api/v1/account-recoveries', 'POST', {
      recoveryCode,
    }), 'Account recovery response is invalid.');
    const user = parsePublicUser(response.user);
    const nextRecoveryCode = requireString(response.recoveryCode, 'New recovery code is missing.');
    this.context = {
      ...this.context,
      authenticated: true,
      registrationRequired: false,
      accountState: 'ACTIVE',
      user,
    };
    this.setUser(user);
    clearAuthIntent();
    return { snapshot: structuredClone(this.snapshot), recoveryCode: nextRecoveryCode };
  }

  async rotateRecoveryCode(): Promise<string> {
    const response = requireRecord(
      await this.transport.mutate('/api/v1/me/recovery-code/rotate', 'POST', {}),
      'Recovery code response is invalid.',
    );
    return requireString(response.recoveryCode, 'New recovery code is missing.');
  }

  async deleteAccount(confirmation: string): Promise<void> {
    await this.transport.mutate('/api/v1/me', 'DELETE', { confirmation });
  }

  async logout(): Promise<void> {
    if (!await signOutManaged()) window.location.assign('/signout-with-chatgpt');
  }

  private setUser(user: CloudPublicUser): void {
    this.snapshot = {
      ...this.snapshot,
      profile: {
        name: user.displayName,
        handle: user.username,
        palette: [...user.palette],
        avatarSeed: user.id,
      },
    };
  }

  get isActive(): boolean { return this.context.accountState === 'ACTIVE'; }
  get webResearchEnabled():boolean { return this.context.webResearchEnabled===true; }

}

export function cloudSnapshot(user: CloudPublicUser | null): BrowserProfileSnapshot {
  return {
    profile: user ? {
      name: user.displayName,
      handle: user.username,
      palette: [...user.palette],
      avatarSeed: user.id,
    } : null,
  };
}
