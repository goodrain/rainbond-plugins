export type AuthenticationState = 'expired' | 'forbidden' | 'unsupported' | 'unavailable';
type AuthenticationMode = 'rainbond' | 'local';
let mode: AuthenticationMode | undefined;

function inRainbondProxy(): boolean {
  return /^\/console\/regions\/[^/]+\/backend\/plugins\/rainbond-enterprise-alarm(?:\/|$)/.test(window.location.pathname);
}

export function isRainbondManaged(): boolean {
  return mode === 'rainbond' || (mode === undefined && inRainbondProxy());
}

export function authenticationStateForError(error: unknown): AuthenticationState {
  const state = (error as { authState?: AuthenticationState })?.authState;
  return state && ['expired', 'forbidden', 'unsupported', 'unavailable'].includes(state) ? state : 'unavailable';
}

export function managedAuthenticationError(status: number): Error & { authState: AuthenticationState } {
  const authState: AuthenticationState = status === 401 ? 'expired' : status === 403 ? 'forbidden'
    : status === 404 || status === 405 ? 'unsupported' : 'unavailable';
  const error = Object.assign(new Error('Rainbond authentication unavailable'), { authState });
  window.dispatchEvent(new CustomEvent('rainbond-auth-state', { detail: authState }));
  return error;
}

export async function loadAuthenticationMode(basePath: string, transport: typeof fetch = fetch): Promise<AuthenticationMode> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await transport(`${basePath}/api/n9e/auth/mode`, {
      method: 'GET', credentials: 'same-origin', redirect: 'error', signal: controller.signal,
    });
    if (response.status !== 200) throw managedAuthenticationError(response.status);
    const body = await response.json();
    if (body?.err !== '' || body?.dat?.protocol !== 1 || !['rainbond', 'local'].includes(body.dat.mode)
        || (body.dat.mode === 'local' && inRainbondProxy())) {
      throw managedAuthenticationError(404);
    }
    mode = body.dat.mode;
    return mode!;
  } catch (error) {
    if ((error as { authState?: AuthenticationState })?.authState) throw error;
    throw managedAuthenticationError(503);
  } finally {
    clearTimeout(timeout);
  }
}
