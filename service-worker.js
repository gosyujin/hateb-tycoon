/**
 * オフライン(機内モード)でも、少なくとも一度取得できたものは見られるようにする
 * ためのService Worker。
 *
 * - アプリ本体(HTML/CSS/JS)と、全カテゴリーの一覧データ(data/hotentry-*.json)は
 *   オンライン時にまとめて先読みキャッシュしておく。一覧データは10個程度と
 *   小さいため、今回開いていないカテゴリーでもオフラインで一覧だけは見られる。
 * - 個別記事のコメント(b.hatena.ne.jp/entry/jsonlite/)はJSONP(<script>タグ)
 *   経由かつcallback名が呼び出しごとに変わる作りのため、Service Workerでは
 *   意味のあるキャッシュができない(no-corsのopaqueレスポンスは中身を読めず、
 *   キャッシュキーを正規化することもできない)。そのため、こちらはjs/hatena-api.js
 *   側でlocalStorageに解析済みデータをキャッシュする方式にしている(このファイルの
 *   担当外)。
 * - 画像・スクリーンショット・ユーザーアイコン等はキャッシュ対象外(素通し)。
 *   オフラインで欠けても許容する方針のため。
 * - 全体を通して「まずネットワーク、失敗したら前回キャッシュ」方式にし、
 *   オンライン中は常に最新を優先しつつ、オフライン時だけキャッシュへ落ちる。
 *
 * CACHE_VERSIONはデプロイのたびにビルドSHAへ置換される(このファイル自体の
 * バイト列が変わることで、ブラウザのService Worker更新チェックに新バージョンとして
 * 検知させるため)。
 */
const CACHE_VERSION = '__BUILD_SHA__';
const SHELL_CACHE = `hateb-tycoon-shell-${CACHE_VERSION}`;
const DATA_CACHE = `hateb-tycoon-data-${CACHE_VERSION}`;
const CURRENT_CACHES = [SHELL_CACHE, DATA_CACHE];
// 同じオリジン(gosyujin.com)に別アプリが同居していて Cache Storage を共有するため、
// 消してよいのはこの接頭辞のキャッシュだけ。
const CACHE_PREFIX = 'hateb-tycoon-';

const SHELL_FILES = [
  'index.html',
  'css/style.css',
  'js/theme.js',
  'js/build-info.js',
  'js/filters.js',
  'js/visited.js',
  'js/gist.js',
  'js/sync.js',
  'js/filter-sync.js',
  'js/hatena-api.js',
  'js/my-bookmarks.js',
  'js/stream.js',
  'js/app.js',
];

// js/hatena-api.js の CATEGORIES (仮想カテゴリーの「全て」を除く) と同期させること。
const REAL_CATEGORY_KEYS = [
  'all',
  'general',
  'social',
  'economics',
  'life',
  'knowledge',
  'it',
  'fun',
  'entertainment',
  'game',
];
// 'everything'は「全て」タブ用に全カテゴリーをマージ済みのデータ(scripts/fetch_hotentry.py)。
const DATA_FILES = [
  'data/meta.json',
  'data/hotentry-everything.json',
  ...REAL_CATEGORY_KEYS.map((k) => `data/hotentry-${k}.json`),
];

async function copyFromOldDataCaches(dataCache, path) {
  try {
    const keys = await caches.keys();
    for (const key of keys) {
      if (key === DATA_CACHE || !key.startsWith('hateb-tycoon-data-')) continue;
      const old = await (await caches.open(key)).match(path);
      if (old) {
        await dataCache.put(path, old);
        return;
      }
    }
  } catch (e) {
    // 引き継げなくても致命的ではない
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shellCache = await caches.open(SHELL_CACHE);
      await shellCache.addAll(SHELL_FILES);

      const dataCache = await caches.open(DATA_CACHE);
      await Promise.all(
        DATA_FILES.map(async (path) => {
          try {
            const res = await fetch(path, { cache: 'no-store' });
            if (res && res.ok) {
              await dataCache.put(path, res.clone());
              return;
            }
          } catch (e) {
            // 通信不安定・オフライン等。下の旧キャッシュからの引き継ぎに進む
          }
          // 先読みに失敗したら、旧バージョンのデータキャッシュから引き継ぐ。
          // 何もしないとactivateで旧キャッシュが消え、データが一つも無い状態で新版が
          // 有効になり、その後の取得失敗時に戻る先が無くなる(Load failed)。
          await copyFromOldDataCaches(dataCache, path);
        })
      );

      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && !CURRENT_CACHES.includes(key))
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

// ネットワークを優先し、成功したらキャッシュを更新する。失敗時(オフライン)は
// クエリ文字列違い(?v=<sha>等)を無視してキャッシュから探す。
// 対象は常に同一オリジンの通常のfetchのみ(no-corsのopaqueレスポンスは
// 中身を検証できず、意味のあるキャッシュもできないためここでは扱わない)。
//
// 電波が不安定でfetchが失敗も成功もせずハングすると、キャッシュに落ちるまで長く待たされる。
// そのためNETWORK_TIMEOUT_MSを過ぎてもキャッシュがあればそれを先に返す(キャッシュが
// 無い場合はネットワークを待ち続ける)。キャッシュ書き込みはevent.waitUntilで包み、
// 応答後にService Workerが終了されても書き込みが途切れないようにする。
const NETWORK_TIMEOUT_MS = 8000;

async function networkFirstThenCache(event, request, cacheName) {
  const cache = await caches.open(cacheName);
  const fromCache = () => cache.match(request, { ignoreSearch: true });
  const network = fetch(request).then((response) => {
    if (response && response.ok) {
      event.waitUntil(cache.put(request, response.clone()).catch(() => {}));
    }
    return response;
  });
  network.catch(() => {}); // タイムアウト後に失敗しても未処理rejectionにしない
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NETWORK_TIMEOUT_MS));
  try {
    const first = await Promise.race([network, timeout]);
    if (first && first.ok) return first;
    const cached = await fromCache();
    if (cached) return cached;
    return first || (await network);
  } catch (err) {
    const cached = await fromCache();
    if (cached) return cached;
    throw err;
  }
}

// ナビゲーション(トップページの読み込み)専用。SPAなのでルート(/)・末尾スラッシュ
// 有無など実際のリクエストURLが揺れても常に同じHTMLを返すべきだが、それらを
// そのままキャッシュキーにすると"index.html"としてキャッシュした内容と一致せず、
// オフライン時のフォールバックが見つからずFetchEventが例外で落ちてしまう
// (アプリを完全終了して機内モードで新規起動した場合にのみ再現し、サスペンドから
// 復帰した場合は実際のfetchが走らないため気づけなかった)。そのため常に
// 'index.html'という固定キーで読み書きする。
//
// ただし保存するのは、scope 直下(/hateb-tycoon/)か index.html へのナビゲーションだけ。
// scope 内の別URL(例: 外部ページの iframe が data/hotentry-all.json を開く)の応答を
// 'index.html' のキーに入れると、次のオフライン起動でそれが表示されてしまう。
function isAppEntryPath(pathname) {
  const scopePath = new URL(self.registration.scope).pathname;
  return pathname === scopePath || pathname === `${scopePath}index.html`;
}

async function handleNavigate(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (response && response.ok && isAppEntryPath(new URL(request.url).pathname)) {
      cache.put('index.html', response.clone());
    }
    return response;
  } catch (err) {
    const cached = await cache.match('index.html');
    if (cached) return cached;
    throw err;
  }
}

function isShellRequest(pathname) {
  return SHELL_FILES.some((f) => pathname.endsWith(`/${f}`) || pathname.endsWith(f));
}

function isDataJsonRequest(pathname) {
  return /\/data\/[^/]+\.json$/.test(pathname);
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  // ナビゲーション(index.htmlの読み込み)は常にアプリ本体キャッシュへフォールバックする。
  if (request.mode === 'navigate') {
    event.respondWith(handleNavigate(request));
    return;
  }

  const url = new URL(request.url);

  if (url.origin === self.location.origin) {
    if (isShellRequest(url.pathname)) {
      event.respondWith(networkFirstThenCache(event, request, SHELL_CACHE));
      return;
    }
    if (isDataJsonRequest(url.pathname)) {
      event.respondWith(networkFirstThenCache(event, request, DATA_CACHE));
      return;
    }
    // 画像・スクリーンショット等はキャッシュ対象外。ブラウザの通常処理に任せる。
    return;
  }

  // クロスオリジン(コメント取得のJSONP、サムネイル画像、ユーザーアイコン等)は
  // キャッシュ対象外。ブラウザの通常処理にそのまま任せる。
});
