/**
 * GitHub Gist APIの共通部分(既読同期 js/sync.js とフィルタ同期 js/filter-sync.js で共有)。
 *
 * - トークン(classic PATのgistスコープ)は両同期で共通のため、ここで一元管理する。
 *   端末のlocalStorageに保存される。
 * - 読み取り(シークレットGist)は認証不要。トークンが必要なのは作成・書き込みのみ。
 */
(function (global) {
  const API = 'https://api.github.com/gists';
  const TOKEN_KEY = 'hateb-tycoon:gistToken';
  const LEGACY_SYNC_KEY = 'hateb-tycoon:sync'; // 旧仕様ではトークンが既読同期の設定に同居していた

  function getToken() {
    try {
      return localStorage.getItem(TOKEN_KEY) || '';
    } catch (e) {
      return '';
    }
  }

  // 旧仕様からの移行: 既読同期の設定(LEGACY_SYNC_KEY)に同居していたトークンを新しいキーへ移し、
  // 古い側からは必ず消す(同じオリジンの別アプリから平文のトークンが読めるまま残さないため)。
  // js/sync.js が読み込み時に旧キーの内容を state に取り込む前(このファイルのほうが先に読まれる)に行う。
  function migrateLegacyToken() {
    try {
      const raw = localStorage.getItem(LEGACY_SYNC_KEY);
      if (!raw) return;
      const legacy = JSON.parse(raw);
      if (!legacy || typeof legacy !== 'object' || !('token' in legacy)) return;
      const token = typeof legacy.token === 'string' ? legacy.token.trim() : '';
      if (token && localStorage.getItem(TOKEN_KEY) === null) localStorage.setItem(TOKEN_KEY, token);
      delete legacy.token;
      localStorage.setItem(LEGACY_SYNC_KEY, JSON.stringify(legacy));
    } catch (e) {
      // localStorageが使えない・壊れたJSONのときはあきらめる
    }
  }
  migrateLegacyToken();

  function setToken(token) {
    try {
      localStorage.setItem(TOKEN_KEY, String(token || '').trim());
    } catch (e) {
      // localStorageが使えない環境ではあきらめる
    }
  }

  // Gist URL(https://gist.github.com/user/<id> 等)を貼られても ID を取り出せるようにする
  function parseGistId(input) {
    const m = /([0-9a-f]{20,40})(?![0-9a-f])/i.exec(String(input || ''));
    return m ? m[1].toLowerCase() : '';
  }

  // https://gist.github.com/<id> はユーザー名なしでも所有者のGistページへリダイレクトされる
  function pageUrl(gistId) {
    return gistId ? `https://gist.github.com/${gistId}` : '';
  }

  const TOKEN_INVALID_MESSAGE = 'トークンが無効です(失効の可能性)';

  // 失効したトークンを作り直す画面(classic PAT。fine-grained PATはGist非対応)。gistスコープを選択済みで開く
  const TOKEN_ISSUE_URL = 'https://github.com/settings/tokens/new?scopes=gist&description=hateb-tycoon';

  const GIST_NOT_FOUND_MESSAGE = 'Gistが見つかりません(IDまたはトークンの権限を確認)';

  // lastError は文言で保存されるため、トークンの作り直しで直りうるエラー(401=失効、
  // 404=シークレットGistは権限の無いトークンだと見つからない)かどうかは文言で判定する
  function isTokenError(message) {
    return message === TOKEN_INVALID_MESSAGE || message === GIST_NOT_FOUND_MESSAGE;
  }

  function describeHttpError(status) {
    if (status === 401) return TOKEN_INVALID_MESSAGE;
    if (status === 403) return 'アクセス拒否またはレート制限です';
    if (status === 404) return GIST_NOT_FOUND_MESSAGE;
    return `HTTP ${status}`;
  }

  function authHeaders() {
    const token = getToken();
    if (!token) throw new Error('先にトークンを入力してください');
    return {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };
  }

  // Gistを取得する。etag指定で変更なし(304)なら null。
  async function get(gistId, etag) {
    const headers = { Accept: 'application/vnd.github+json' };
    if (etag) headers['If-None-Match'] = etag;
    const res = await fetch(`${API}/${gistId}`, { headers, cache: 'no-store' });
    if (res.status === 304) return null;
    if (!res.ok) throw new Error(describeHttpError(res.status));
    return { json: await res.json(), etag: res.headers.get('ETag') || '' };
  }

  // 取得したGistの指定ファイルの本文(無ければ空文字)
  async function fileText(json, name) {
    const file = json.files && json.files[name];
    if (!file) return '';
    if (file.truncated && file.raw_url) return (await fetch(file.raw_url)).text();
    return file.content || '';
  }

  // files: { ファイル名: 本文 }。指定したファイルだけ更新/追加される。
  async function update(gistId, files) {
    const body = { files: {} };
    for (const [name, content] of Object.entries(files)) body.files[name] = { content };
    const res = await fetch(`${API}/${gistId}`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(describeHttpError(res.status));
  }

  // 新しいシークレットGistを作成してIDを返す
  async function create(description, files) {
    const body = { description, public: false, files: {} };
    for (const [name, content] of Object.entries(files)) body.files[name] = { content };
    const res = await fetch(API, { method: 'POST', headers: authHeaders(), body: JSON.stringify(body) });
    if (!res.ok) throw new Error(describeHttpError(res.status));
    return (await res.json()).id;
  }

  global.Gist = { getToken, setToken, parseGistId, pageUrl, isTokenError, TOKEN_ISSUE_URL, describeHttpError, get, fileText, update, create };
})(window);
