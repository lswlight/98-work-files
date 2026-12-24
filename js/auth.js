// 구글 로그인 (Google Identity Services의 토큰 방식).
// 받은 접근 토큰은 1시간쯤 쓸 수 있고, 끝나면 다시 받아야 한다.
// 앱을 껐다 켜도 1시간 안이면 다시 로그인하지 않게 브라우저에 잠깐 보관한다.

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GIS_SRC = 'https://accounts.google.com/gsi/client';
const TOKEN_KEY = 'wo.token';
const SIGNED_IN_KEY = 'wo.signedIn';

let gisPromise = null;
function loadGis() {
  if (globalThis.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
  if (!gisPromise) {
    gisPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = GIS_SRC;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        gisPromise = null;
        reject(new Error('구글 로그인 스크립트를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.'));
      };
      document.head.appendChild(s);
    });
  }
  return gisPromise;
}

export class GoogleAuth {
  constructor(clientId) {
    this.clientId = clientId;
    this.tokenClient = null;
    this.pending = null;
    this.token = null;
    this.expiresAt = 0;
    try {
      const saved = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
      if (saved && saved.expiresAt > Date.now() + 60000) {
        this.token = saved.token;
        this.expiresAt = saved.expiresAt;
      }
    } catch (_) { /* 무시 */ }
  }

  get configured() {
    return typeof this.clientId === 'string' && this.clientId.endsWith('.apps.googleusercontent.com');
  }

  // 전에 로그인한 적 있는지 (다음에 열 때 "드라이브 연결" 버튼을 보여 줄지)
  get wasSignedIn() {
    return localStorage.getItem(SIGNED_IN_KEY) === '1';
  }

  hasValidToken() {
    return !!this.token && Date.now() < this.expiresAt - 60000;
  }

  async init() {
    if (!this.configured) throw new Error('config.js에 구글 클라이언트 ID를 아직 넣지 않았어요.');
    await loadGis();
    if (!this.tokenClient) {
      this.tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: this.clientId,
        scope: DRIVE_SCOPE,
        callback: (resp) => this._onToken(resp),
        error_callback: (err) => this._onError(err),
      });
    }
  }

  _onToken(resp) {
    const p = this.pending;
    this.pending = null;
    if (!p) return;
    if (resp.error) {
      p.reject(new Error('구글 로그인 실패: ' + resp.error));
      return;
    }
    if (!google.accounts.oauth2.hasGrantedAllScopes(resp, DRIVE_SCOPE)) {
      p.reject(new Error('드라이브 권한에 체크하지 않아서 저장할 수 없어요. 다시 로그인하고 드라이브 항목에 체크해 주세요.'));
      return;
    }
    this.token = resp.access_token;
    this.expiresAt = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
    localStorage.setItem(TOKEN_KEY, JSON.stringify({ token: this.token, expiresAt: this.expiresAt }));
    localStorage.setItem(SIGNED_IN_KEY, '1');
    p.resolve(this.token);
  }

  _onError(err) {
    const p = this.pending;
    this.pending = null;
    if (p) p.reject(new Error(err && err.type === 'popup_closed' ? '로그인 창이 닫혔어요.' : '로그인 창을 열지 못했어요. 팝업 차단을 확인해 주세요.'));
  }

  // 버튼을 누른 순간에 불러야 팝업이 막히지 않는다
  async signIn() {
    await this.init();
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      this.tokenClient.requestAccessToken({ prompt: this.wasSignedIn ? '' : 'consent' });
    });
  }

  async getToken() {
    return this.hasValidToken() ? this.token : null;
  }

  signOut() {
    if (this.token && globalThis.google && google.accounts && google.accounts.oauth2) {
      google.accounts.oauth2.revoke(this.token, () => {});
    }
    this.token = null;
    this.expiresAt = 0;
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(SIGNED_IN_KEY);
  }

  expire() {
    this.token = null;
    this.expiresAt = 0;
    localStorage.removeItem(TOKEN_KEY);
  }
}
