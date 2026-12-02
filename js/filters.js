/**
 * localStorage に保存するフィルタルール(mute / unmute / forceMute)の管理と、
 * ブックマーク項目に対するマッチング判定を行うモジュール。
 *
 * ルールは { id, type, value } の配列。
 *   type: 'title' | 'domain' | 'user' | 'comment' | 'url' | 'urlprefix'
 *   value: 部分一致(大文字小文字を区別しない)させる文字列。ただしurlのみ完全一致
 *   commentはブックマークコメントに加え、記事のdescription(概要)にも一致する
 *   (このページ単独を消す用途のため、部分一致だと他ページを巻き込む恐れがある)
 *   urlprefixは前方一致(ブログ単位・ユーザー単位でまとめて消す用途。末尾は'/'で終える)
 *
 * 判定ロジック:
 *   1. forceMute に一致 -> 強制的に非表示 (unmute でも解除不可)
 *   2. mute に一致し、unmute に一致しない -> 非表示
 *   3. それ以外 -> 表示
 */
(function (global) {
  const STORAGE_KEYS = {
    mute: 'hateb-tycoon:mute',
    unmute: 'hateb-tycoon:unmute',
    forceMute: 'hateb-tycoon:forceMute',
  };

  const KINDS = Object.keys(STORAGE_KEYS);
  const TYPES = ['title', 'domain', 'user', 'comment', 'url', 'urlprefix'];

  function assertKind(kind) {
    if (!KINDS.includes(kind)) {
      throw new Error(`unknown rule kind: ${kind}`);
    }
  }

  function loadRules(kind) {
    assertKind(kind);
    try {
      const raw = localStorage.getItem(STORAGE_KEYS[kind]);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      console.error('[filters] failed to load rules', kind, e);
      return [];
    }
  }

  function saveRules(kind, rules) {
    assertKind(kind);
    localStorage.setItem(STORAGE_KEYS[kind], JSON.stringify(rules));
    compiledCache[kind] = null;
  }

  // isHidden用に、ルールを種類(type)ごとの小文字化済みの語にまとめたもの。
  // isHiddenは一覧の全件(「全て」で約2000件)に対して呼ばれるため、1件ごとにlocalStorageを
  // 読んでJSON.parseすると、それだけで数百ミリ秒〜秒単位で画面が固まる。保存時
  // (saveRules)・他タブでの変更(storage)・前面復帰の時だけ作り直す。
  const compiledCache = { mute: null, unmute: null, forceMute: null };

  function compileRules(kind) {
    const c = { title: [], domain: [], user: [], comment: [], url: new Set(), urlprefix: [], empty: true };
    for (const rule of loadRules(kind)) {
      const needle = ((rule && rule.value) || '').trim().toLowerCase();
      if (!needle || !rule || !TYPES.includes(rule.type)) continue;
      if (rule.type === 'url') c.url.add(needle);
      else c[rule.type].push(needle);
      c.empty = false;
    }
    return c;
  }

  function compiledRules(kind) {
    if (!compiledCache[kind]) compiledCache[kind] = compileRules(kind);
    return compiledCache[kind];
  }

  function invalidateCompiledRules() {
    for (const kind of KINDS) compiledCache[kind] = null;
  }

  global.addEventListener('storage', (e) => {
    if (e.key === null || Object.values(STORAGE_KEYS).includes(e.key)) invalidateCompiledRules();
  });
  // 裏に回っていた間のstorageイベントは届かないことがあるため、前面復帰でも作り直す。
  global.addEventListener('pageshow', invalidateCompiledRules);
  global.document.addEventListener('visibilitychange', invalidateCompiledRules);

  function makeId() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  // type asc, value asc でソートする(登録・インポート・エクスポートの各タイミングで適用)。
  function sortRules(rules) {
    return rules.slice().sort((a, b) => a.type.localeCompare(b.type) || a.value.localeCompare(b.value));
  }

  // 重複判定キー(type + valueの大文字小文字を無視した一致)
  function ruleKey(r) {
    return `${r.type}:${(r.value || '').trim().toLowerCase()}`;
  }

  // 重複を除いた配列を返す(先に出たものを残す)
  function uniqueRules(rules) {
    const seen = new Set();
    return rules.filter((r) => {
      const key = ruleKey(r);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  // 保存済みルールから重複を取り除く。過去に重複登録されたデータの掃除用。
  function dedupeRules(kind) {
    assertKind(kind);
    const rules = loadRules(kind);
    const unique = uniqueRules(rules);
    if (unique.length !== rules.length) saveRules(kind, unique);
    return unique;
  }

  function addRule(kind, type, value) {
    assertKind(kind);
    if (!TYPES.includes(type)) throw new Error(`unknown rule type: ${type}`);
    const trimmed = value.trim();
    if (!trimmed) return loadRules(kind);
    const rules = loadRules(kind);
    if (rules.some((r) => ruleKey(r) === ruleKey({ type, value: trimmed }))) return rules;
    rules.push({ id: makeId(), type, value: trimmed });
    const sorted = sortRules(rules);
    saveRules(kind, sorted);
    return sorted;
  }

  function removeRule(kind, id) {
    assertKind(kind);
    const rules = loadRules(kind).filter((r) => r.id !== id);
    saveRules(kind, rules);
    return rules;
  }

  // 既存ルールとの重複(type + valueの大文字小文字を無視した一致)を避けて追加する。
  // 戻り値は実際に追加された件数。
  function importRules(kind, newRules) {
    assertKind(kind);
    const rules = loadRules(kind);
    const existingKeys = new Set(rules.map((r) => `${r.type}:${r.value.toLowerCase()}`));
    let added = 0;
    for (const r of newRules) {
      if (!TYPES.includes(r.type)) continue;
      const trimmed = (r.value || '').trim();
      if (!trimmed) continue;
      const key = `${r.type}:${trimmed.toLowerCase()}`;
      if (existingKeys.has(key)) continue;
      rules.push({ id: makeId(), type: r.type, value: trimmed });
      existingKeys.add(key);
      added++;
    }
    saveRules(kind, sortRules(rules));
    return added;
  }

  // 「コメント一覧は非表示」設定はブログ/ユーザー単位でかかるため、同じ範囲をまとめて
  // 登録できるよう、URLから登録すべきルールを決める。ホスト全体を巻き込むと別ユーザーまで
  // 消えてしまうため、ユーザー単位だと分かっているホストだけ範囲を広げ、それ以外は
  // 従来どおりその記事単独(url)にとどめる(許可リスト方式)。
  const DEFAULT_SUBDOMAIN_PER_USER_SUFFIXES = [
    'hatenablog.com',
    'hatenablog.jp',
    'hatenablog.org',
    'hateblo.jp',
    'hatenadiary.com',
    'hatenadiary.jp',
  ];
  const DEFAULT_PATH_USER_HOSTS = ['zenn.dev', 'speakerdeck.com'];

  // 上の初期値に加えて、Gistの tycoon-scope-hosts.csv(mode,host)から取り込んだホストを使う。
  // 取り込み結果はlocalStorageにキャッシュし、scopeRuleForUrlは同期関数のままキャッシュを読む。
  const SCOPE_HOSTS_KEY = 'hateb-tycoon:scopeHosts';
  const SCOPE_MODES = ['path', 'subdomain'];

  function loadExtraScopeHosts() {
    try {
      const parsed = JSON.parse(localStorage.getItem(SCOPE_HOSTS_KEY) || '{}');
      const pick = (v) => (Array.isArray(v) ? v.filter((h) => typeof h === 'string' && h) : []);
      return { path: pick(parsed.path), subdomain: pick(parsed.subdomain) };
    } catch (e) {
      return { path: [], subdomain: [] };
    }
  }

  // CSV本文(mode,host)を解析してキャッシュする。不正な行は無視して取り込めた行だけ使う。
  // 空/ヘッダーのみの場合は追加ホスト無し(キャッシュを空にする)。
  function importScopeHosts(text) {
    const next = { path: [], subdomain: [] };
    for (const line of String(text || '').replace(/\r\n/g, '\n').split('\n')) {
      const [mode, host] = line.split(',').map((v) => (v || '').trim().toLowerCase());
      if (!SCOPE_MODES.includes(mode) || !host || host.includes('/')) continue;
      if (!next[mode].includes(host)) next[mode].push(host);
    }
    try {
      localStorage.setItem(SCOPE_HOSTS_KEY, JSON.stringify(next));
    } catch (e) {
      // localStorageが使えない環境では初期値のみで動く
    }
    return next.path.length + next.subdomain.length;
  }

  function scopeRuleForUrl(url) {
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      return { type: 'url', value: url };
    }
    const host = u.hostname.toLowerCase();
    const extra = loadExtraScopeHosts();
    const suffixes = [...DEFAULT_SUBDOMAIN_PER_USER_SUFFIXES, ...extra.subdomain];
    const pathHosts = [...DEFAULT_PATH_USER_HOSTS, ...extra.path];
    if (suffixes.some((s) => host.endsWith(`.${s}`))) {
      return { type: 'urlprefix', value: `${u.protocol}//${u.host}/` };
    }
    if (pathHosts.includes(host)) {
      const segs = u.pathname.split('/').filter(Boolean);
      // zenn.dev/p/{publication}/... はパブリケーション単位なので2セグメントまで
      const n = segs[0] === 'p' ? 2 : 1;
      if (segs.length > n) {
        return { type: 'urlprefix', value: `${u.protocol}//${u.host}/${segs.slice(0, n).join('/')}/` };
      }
    }
    return { type: 'url', value: url };
  }

  // 1種類(kind)のルールのどれかに一致するか。判定の中身はファイル冒頭の説明のとおり
  // (urlのみ完全一致、urlprefixは前方一致、他は部分一致)。
  // lowerは項目の小文字化を1件につき1回で済ませるためのもの(ルールの数だけ繰り返さない)。
  function matchCompiled(c, item, lower) {
    if (c.empty) return false;
    const includesAny = (needles, text) => !!text && needles.some((n) => text.includes(n));
    if (c.title.length && includesAny(c.title, lower('title'))) return true;
    if (c.domain.length && includesAny(c.domain, lower('domain'))) return true;
    if (c.user.length) {
      if (includesAny(c.user, lower('user'))) return true;
      if (Array.isArray(item.users)) {
        if (item.users.some((u) => includesAny(c.user, (u || '').toLowerCase()))) return true;
      }
    }
    if (c.comment.length) {
      // 一覧のRSS由来の記事概要(description)も対象にする。ブックマークコメントと違い
      // 記事単位の文字列なので、一致すれば記事ごと非表示になる。
      if (includesAny(c.comment, lower('comment'))) return true;
      if (includesAny(c.comment, lower('description'))) return true;
    }
    const url = c.url.size || c.urlprefix.length ? lower('url') : '';
    if (url) {
      if (c.url.has(url)) return true;
      if (c.urlprefix.some((n) => url.startsWith(n))) return true;
    }
    return false;
  }

  function lowerFields(item) {
    const memo = {};
    return (field) => {
      if (!(field in memo)) memo[field] = item[field] ? item[field].toLowerCase() : '';
      return memo[field];
    };
  }

  function isHidden(item) {
    const lower = lowerFields(item);
    if (matchCompiled(compiledRules('forceMute'), item, lower)) return true;
    if (!matchCompiled(compiledRules('mute'), item, lower)) return false;
    return !matchCompiled(compiledRules('unmute'), item, lower);
  }

  global.Filters = {
    KINDS,
    TYPES,
    loadRules,
    saveRules,
    addRule,
    removeRule,
    importRules,
    uniqueRules,
    dedupeRules,
    sortRules,
    isHidden,
    scopeRuleForUrl,
    importScopeHosts,
  };
})(window);
