/**
 * 自前の中継Worker(worker/hateb-proxy.js)経由で使う、自分のブックマーク関連のモジュール。
 *   - 「自分のブックマーク」ページ用の一覧取得(fetchPage)
 *   - ブックマークの取得・投稿(getBookmark / postBookmark。OAuth署名はWorker側)
 *
 * はてなのAPIはブラウザから直接使えない(CORS・OAuth 1.0a)ため、Workerに中継させる。
 * 取得対象のはてなid・OAuthの鍵はWorker側のsecretにだけあり、このアプリ(コード・localStorage・
 * 通信)は一切扱わない。保存するのはWorkerのURLとアクセストークンだけ。どちらもこの端末の
 * localStorageのみに置き、Gist同期の対象にしない。
 */
(function (global) {
  const ENDPOINT_KEY = 'hateb-tycoon:myBookmarks:endpoint';
  const TOKEN_KEY = 'hateb-tycoon:myBookmarks:token';
  const CACHE_KEY = 'hateb-tycoon:myBookmarks:cache';
  const FETCH_TIMEOUT_MS = 15000;

  function read(key) {
    try {
      return localStorage.getItem(key) || '';
    } catch (e) {
      return '';
    }
  }

  function write(key, value) {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch (e) {
      // localStorageが使えない環境では保存をあきらめる
    }
  }

  function getConfig() {
    return { endpoint: read(ENDPOINT_KEY), token: read(TOKEN_KEY) };
  }

  function setConfig({ endpoint, token }) {
    write(ENDPOINT_KEY, (endpoint || '').trim());
    write(TOKEN_KEY, (token || '').trim());
  }

  function isConfigured() {
    const c = getConfig();
    return !!(c.endpoint && c.token);
  }

  function safeHostname(url) {
    try {
      return new URL(url).hostname;
    } catch (e) {
      return '';
    }
  }

  // 旧いWorkerはコメントを comment_expanded(本文中のURLを <a …>URL</a> に展開したHTML)で返していた。
  // そのまま出すとタグが見えるので、<a> を外して中の文字(URL)だけ残す。Workerを再デプロイするまでの応答と、
  // 端末に保存済みの一覧(loadCache)の両方に効かせる。
  function stripAnchors(text) {
    return String(text || '').replace(/<a\s[^>]*>([\s\S]*?)<\/a>/gi, '$1');
  }

  function normalizeItem(raw) {
    const url = raw.url || '';
    return {
      url,
      eid: raw.eid ? String(raw.eid) : '',
      title: raw.title || url || '(タイトル不明)',
      domain: safeHostname(url),
      comment: stripAnchors(raw.comment),
      tags: Array.isArray(raw.tags) ? raw.tags : [],
      created: raw.created || '',
      count: raw.count != null ? Number(raw.count) || 0 : 0,
      image: raw.image || '',
    };
  }

  // Workerを呼んでJSONを返す。失敗は利用者向けの文言のErrorにする。
  async function callWorker(path, { method = 'GET', query, body } = {}) {
    const { endpoint, token } = getConfig();
    if (!endpoint || !token) throw new Error('Worker URL とアクセストークンが未設定です');
    let url;
    try {
      url = new URL(endpoint);
    } catch (e) {
      throw new Error('Worker URL の形式が正しくありません');
    }
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/${path}`;
    for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, String(v));

    const headers = { Authorization: `Bearer ${token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(url.toString(), {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch (e) {
      throw new Error(e && e.name === 'AbortError' ? 'リクエストがタイムアウトしました' : '通信に失敗しました');
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401) throw new Error('アクセストークンが正しくありません');
    if (res.status === 400) throw new Error('はてなに受け付けられませんでした(コメントやタグを確認してください)');
    if (res.status === 409) {
      throw new Error('一覧のアカウントと、投稿に使うOAuthのアカウントが違うため中止しました(Workerの設定を確認してください)');
    }
    if (!res.ok) throw new Error(`取得に失敗しました(HTTP ${res.status})`);
    return res.json();
  }

  // 1ページ分(約20件)を取得する。戻り値: { items, nextPage(次が無ければnull) }
  async function fetchPage(page) {
    const data = await callWorker('bookmarks', { query: { page } });
    const items = Array.isArray(data.items) ? data.items.map(normalizeItem) : [];
    const nextPage = Number.isInteger(data.nextPage) ? data.nextPage : null;
    return { items, nextPage };
  }

  // コメントのスター数。Workerがidを足してスターAPIを引く(idがブラウザの通信に出ないように)ため、
  // 渡すのは記事のeidと日時だけ。1リクエスト最大50件。戻り値: Map(eid -> 数。0件は含まない)
  const STAR_BATCH_SIZE = 50;
  async function fetchStars(items) {
    const targets = items.filter((it) => it.eid && it.created);
    const batches = [];
    for (let i = 0; i < targets.length; i += STAR_BATCH_SIZE) batches.push(targets.slice(i, i + STAR_BATCH_SIZE));
    // スターは付加情報のため、一部のバッチが失敗しても取れた分だけ返す(失敗は黙って無視)
    const settled = await Promise.allSettled(
      batches.map((batch) =>
        callWorker('stars', { method: 'POST', body: { items: batch.map((it) => ({ eid: it.eid, created: it.created })) } })
      )
    );
    const counts = new Map();
    for (const r of settled) {
      if (r.status !== 'fulfilled' || !r.value || typeof r.value.stars !== 'object') continue;
      for (const [eid, n] of Object.entries(r.value.stars)) if (Number(n) > 0) counts.set(eid, Number(n));
    }
    return counts;
  }

  // 記事ページ(全員のコメント)のスター数。はてなのスターAPIがはてな以外のオリジンにCORSを許可しなくなり、
  // ブラウザから直接引けないためWorkerに中継させる。items: [{ user, date(yyyymmdd) }]。
  // 戻り値: Map(user -> 数。0件は含まない)。1記事につき1ユーザー1ブックマークなのでキーはuserで足りる。
  async function fetchEntryStars(eid, items) {
    const batches = [];
    for (let i = 0; i < items.length; i += STAR_BATCH_SIZE) batches.push(items.slice(i, i + STAR_BATCH_SIZE));
    const settled = await Promise.allSettled(
      batches.map((batch) => callWorker('entry-stars', { method: 'POST', body: { eid: String(eid), items: batch } }))
    );
    const counts = new Map();
    for (const r of settled) {
      if (r.status !== 'fulfilled' || !r.value || typeof r.value.stars !== 'object') continue;
      for (const [user, n] of Object.entries(r.value.stars)) if (Number(n) > 0) counts.set(user, Number(n));
    }
    return counts;
  }

  // 自分のそのURLのブックマーク。未ブックマークなら { exists: false }。
  async function getBookmark(url) {
    const data = await callWorker('bookmark', { query: { url } });
    return data.exists
      ? { exists: true, comment: data.comment || '', tags: Array.isArray(data.tags) ? data.tags : [] }
      : { exists: false, comment: '', tags: [] };
  }

  // Workerの設定確認。一覧とOAuthのアカウントが同じか('same' | 'different' | 'unknown')。idは返ってこない。
  async function checkConfig() {
    const data = await callWorker('check');
    return {
      listConfigured: !!data.listConfigured,
      oauthConfigured: !!data.oauthConfigured,
      accounts: ['same', 'different'].includes(data.accounts) ? data.accounts : 'unknown',
    };
  }

  // ブックマークの追加・更新(既存なら上書き)。
  async function postBookmark({ url, comment, tags }) {
    const data = await callWorker('bookmark', { method: 'POST', body: { url, comment, tags } });
    return { comment: data.comment || '', tags: Array.isArray(data.tags) ? data.tags : [] };
  }

  // オフライン時に最後に見た内容を出すため、取得に成功した1ページ目だけ保存しておく。
  function saveCache(items) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ time: Date.now(), items }));
    } catch (e) {
      // 容量超過等でも致命的ではない
    }
  }

  function loadCache() {
    try {
      const parsed = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      return parsed && Array.isArray(parsed.items)
        ? parsed.items.map((it) => ({ ...it, comment: stripAnchors(it.comment) }))
        : null;
    } catch (e) {
      return null;
    }
  }

  global.MyBookmarks = { getConfig, setConfig, isConfigured, fetchPage, fetchStars, fetchEntryStars, getBookmark, postBookmark, checkConfig, saveCache, loadCache };
})(window);
