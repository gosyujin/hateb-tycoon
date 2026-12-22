---
paths:
  - "js/app.js"
  - "js/my-bookmarks.js"
  - "index.html"
---
# 一覧・記事ページ(js/app.js ほか)

- 無限スクロール: `renderNextPage()` 後の sentinel の `unobserve` → `observe` の再監視を外さない。[docs/technical-notes.md](../../docs/technical-notes.md)
- スクロール位置の復元(`renderForRestore()`): 全件描画に戻さない(「全て」約1,900件で戻るたびに固まる)。復元後も `setupScrollObserver()` を呼ぶ。[docs/technical-notes.md](../../docs/technical-notes.md)
- 一覧へ戻る(`resumeListView()`): `renderListView()` に戻さない(戻るたびに約2.9MBを取り直す)。中で `applyLoadedEntries()` を呼ばない。`forceScrollTop()` の「まだその記事ページに居る時だけ」の条件を外さない(戻った一覧が先頭へ飛ぶ)。[docs/technical-notes.md](../../docs/technical-notes.md)
- 自動リフレッシュ(`refreshListIfStale()`): 取得成功かつ内容が変わったときだけ差し替える。失敗時は表示中の一覧を消さない。[docs/features.md](../../docs/features.md)
- 自分のブックマーク(`js/my-bookmarks.js`・`#/me`): はてな id は Worker secret にだけ置き、コード・localStorage・URL・Worker のレスポンスに出さない。[docs/decisions/my-bookmarks-worker-proxy.md](../../docs/decisions/my-bookmarks-worker-proxy.md)
- ブックマーク投稿(記事ページの `bookmark-form`): POST は既存を上書きするので、既存の取得に成功するまで送信させない作りを外さない。投稿後に記事ページを再読み込みしない(jsonlite に自分のコメントがまだ載らないため)。[docs/decisions/bookmark-post-via-worker.md](../../docs/decisions/bookmark-post-via-worker.md)
- 外部URLを `href` に入れるときは `safeHref()`、件数を HTML に入れるときは `safeCount()` を通す。`#/entry?url=` は任意文字列(`javascript:` 等)が来るので、`renderEntryView()` の http(s) 検査も外さない。
- 枠内表示の拒否は `js/theme.js` の `__hatebFramed` と `app.js` 冒頭。外すと他サイトの iframe から「×」(ミュート登録)などを押させられる。
- `forceReloadFromTop()` は自分の scope の Service Worker と `hateb-tycoon-` のキャッシュだけ消す。同じオリジンに別アプリが同居している(全部消すと他アプリのオフラインデータが消える)。
- 新規 JS を足したら `service-worker.js` の `SHELL_FILES` に追加する。
