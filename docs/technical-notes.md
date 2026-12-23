# 技術的な注意点・不変条件・既知の制限

触ると壊れる箇所と、その理由。経緯の長いものは [decisions/](decisions/) に1件1ファイルで置いている。

## 技術的な注意点

- **コメント表示(entry/jsonlite)**: こちらは現在もCORSなしで `<script>` タグ挿入によるJSONP方式で正常に取得できることを確認済みのため、ブラウザから直接・リアルタイムに取得しています(プロキシ不要)。**コールバック名は呼び出しごとにランダムに生成する実装になっており、これは意図的です**。Service Workerでキャッシュ可能にする目的で固定のコールバック名に変更する実験を行ったところ、実際のはてなAPIがハング/タイムアウトして正常に応答しなくなることを確認しました。そのため固定名には変更していません(オフライン対応は下記の通り別方式で実現しています)。
- **一覧の蓄積(遡り)について**: RSSの `?page=` / `?of=` パラメータは実機検証の結果ページングとして機能せず、常に現在の上位30件前後しか返さないことを確認済みです。そのため `scripts/fetch_hotentry.py` は取得結果を「上書き」ではなく「蓄積」する方式にしています。記事ごとに `firstSeenAt`(初出日時)/ `lastSeenAt`(最終確認日時)をJSTで記録し、1カテゴリあたり最大300件・14日分を保持します(それを超える分は自動的に削除)。したがって**運用直後は30〜40件程度ですが、時間が経つほど遡れる件数が増えていきます**。過去分を遡って一括取得する手段は無いため、即座に大量の過去データが手に入るわけではない点にご注意ください。
- **無限スクロールの再判定**: 一覧の継ぎ足しは`IntersectionObserver`(rootMargin 600px)で末尾のsentinelを監視していますが、これは「交差状態が変わった時」しか発火しません。縦長ディスプレイ(1080x1920等)×plain表示のように、20件追加してもsentinelがrootMargin内に残る場合、二度と発火せず継ぎ足しが止まっていました(件数表示は全件なのに実表示が40件で止まる)。そのため`renderNextPage()`の後にsentinelを`unobserve`→`observe`し直して現在の状態で再判定させています。この再監視を外さないでください。
- **ミュート判定・既読判定の控え(キャッシュ)**: `Filters.isHidden`と`Visited.getReadState` / `hasNoComments` / `getLastVisitTime`は、localStorageを毎回読まず、メモリ上の控え(`js/filters.js`の`compiledCache`、`js/visited.js`の`readCache`)を使います。控えを捨てるのは`Filters.saveRules` / `Visited`の`save`・他タブの`storage`イベント・前面復帰の時だけです。**`hateb-tycoon:mute` / `unmute` / `forceMute` / `visited`を、これらの関数を通さず`localStorage.setItem`で直接書き換えると、控えが古いままになり画面に反映されません**。また、控えを外して1件ごとに読み直す形に戻さないでください(「全て」約1,900件×JSON.parseで、記事から一覧へ戻るたび・「既読なら非表示」のたびに秒単位で固まっていた。CPU 4倍遅延での計測で約2.8秒→約0.05秒、約2.5秒→約0.01秒)。
- **スクロール位置の復元は全件描画にしない**: `updateListView(restoreScrollY)`は、直前に描画していた件数+高さが足りない分だけを描画します(`renderForRestore`)。以前の「残り全件を一度に描画」に戻すと、「全て」では戻るたびに1秒近く固まります。復元後も`setupScrollObserver()`を呼んで継ぎ足しを続ける必要があります。
- **一覧へ戻る時に取得し直さない**: 同じカテゴリーへ戻る時は`resumeListView`(メモリの一覧から描き直す)を使います。`renderListView`に戻すと、戻るたびに一覧データ(「全て」で約2.9MB、gzip約0.9MB)を取り直し、Service WorkerがそれをCache Storageへ書き直し、スケルトンが一瞬出ます。`resumeListView`の中で`applyLoadedEntries`を呼ばないこと(`listLoadedAt`が更新され、自動リフレッシュの5分判定が戻るたびに延びて最新に追従しなくなる。ミュートの反映は`refilterLoadedEntries`で足りる)。また復元が同期になったため、`forceScrollTop()`の後続フレームと記事取得後の呼び出しは「まだその記事ページに居る時だけ」にしています。この条件を外すと、記事ページを開いてすぐ(コメントの取得完了前を含む)戻った時に、一覧が先頭へ飛びます。
- **PWAの古いバージョン固定**: SPAは画面遷移がハッシュ変更だけなのでリロードが走らず、PWAがタスクに残っている間は起動時のJS/HTMLが動き続ける(Service Workerが新版に更新されても実行中のページは入れ替わらない)。前面復帰時に`codeVersion`を確認して再読み込みする`reloadIfNewVersionDeployed()`(`js/app.js`)を外さないこと。比較は`sha`ではなく`codeVersion`で行う(`sha`はデータ更新コミットでも変わるため、使うと復帰のたびにリロードされる)。`js/build-info.js`の`codeVersion: '...'`という書式はこの関数が正規表現で読むため、`deploy-pages.yml`の書き出し形式を変える時は合わせて直す。`git log`で求めるため`actions/checkout`は`fetch-depth: 0`が必要。
- **長い文字列の折り返し**: タイトルがURLそのままの記事(未ブックマークのURL等)・長いドメイン・エラー文言中のURLなど、途中で区切れない長い文字列は、スマホ幅で横スクロールを起こさないよう`overflow-wrap: anywhere`で折り返す(`.entry-header` / `.status` / `.card-domain` / コメント一覧など)。新しく文字列を表示する要素を足す時は、同様に折り返し指定を付けること。
- 完全なはてなブックマークUIの再現は行っておらず、記事一覧・コメント一覧の表示に必要最低限のリンク(元記事リンク・はてなブックマークページへのリンク・ユーザーページへのリンク)のみを組み込んでいます。

## 経緯が長い不変条件(decisions/へのリンク)

- **ナビゲーションの固定キー**: `handleNavigate()`は実URLではなく固定キー`'index.html'`で読み書きする。詳細: [sw-navigate-fixed-key.md](decisions/sw-navigate-fixed-key.md)
- **通信不安定時の一覧取得**: `copyFromOldDataCaches` / `networkFirstThenCache`の8秒フォールバック / `fetchCategoryJson`の15秒タイムアウト+`caches.match` / `retryListIfNotLoaded`はいずれも外さない。詳細: [sw-unstable-network-list-fetch.md](decisions/sw-unstable-network-list-fetch.md)
- **RSS+Actionsによる一覧取得**: [hotentry-rss-via-actions.md](decisions/hotentry-rss-via-actions.md)
- **cronの不安定対策(ローカルdispatch)**: [cron-local-dispatch.md](decisions/cron-local-dispatch.md)

## 「自分のブックマーク」のid秘匿(変更前に読む)

- 取得対象のはてなidは`worker/`のWorker secret(`HATENA_USER_ID`)にだけ置く。コード・設定ファイル・ドキュメント・localStorage・URL・Workerのレスポンスにidを入れない(`user`オブジェクトや`profile.png`のアイコンURLにidが含まれるため、Workerは落として返し、richの画像は記事サムネイルにしている)。テストには公開アカウント(`hatenabookmark`)を使う。経緯は[decisions/my-bookmarks-worker-proxy.md](decisions/my-bookmarks-worker-proxy.md)。
- ブックマーク投稿は上書き(POST=追加または更新。コメントもタグも置き換わる)のため、入力欄は既存の取得に成功するまで「B!」を押せない。この取得を外す/失敗時も送れるようにすると、知らずに既存コメントを消す。また、タグ入力欄が無くても**既存のタグを取得して送り直している**(`bookmarkTags`)。送らないとコメントの更新で既存のタグが消える。Worker応答には、はてなの生レスポンス(ユーザー情報=idを含む)を返さず`{comment,tags}`だけにしている。OAuthのシークレット・アクセストークンはWorker secretにだけ置く(経緯は[decisions/bookmark-post-via-worker.md](decisions/bookmark-post-via-worker.md))。
- 「自分のブックマーク」のスター数(`POST /stars`)は、スターAPIのURIにはてなidが入るため、**ブラウザからスターAPIを直接引かずWorkerに組ませる**(idをブラウザの通信に出さない)。コメントビューのスター取得(`HatenaAPI.getStarCounts`)をそのまま流用しない。
- 記事ページ・ストリームのスター数(`HatenaAPI.getStarCounts`)は、Workerの`POST /entry-stars`経由で引く。スターAPI(`s.hatena.ne.jp/entries.json`)は`Access-Control-Allow-Origin`をはてなのオリジン(`https://b.hatena.ne.jp`等)にしか返さなくなり(2026-12-23確認。以前は返していた)、ブラウザからの`fetch()`は必ずCORSで失敗する(JSONP・`s.hatena.com`も不可)。**ブラウザから直接引く形に戻さない**。`/entry-stars`のURIに入るのは記事ページに並ぶ各ユーザーのid(公開情報)で、`HATENA_USER_ID`は使わない。
- 一覧(`HATENA_USER_ID`)と投稿(OAuthの持ち主=許可時にログインしていたアカウント)は別々の設定。食い違うと別人に書き込まれるため、Workerは不一致を409で拒否する(`accountMatch`。`applications/my.json`の`url_name`と比較。外すと、一覧と別のアカウントに投稿され得る)。経緯は[decisions/bookmark-post-via-worker.md](decisions/bookmark-post-via-worker.md)。
- ローカル確認で`localhost:8000`に他プロジェクトの古いService Worker(scrapbox-tycoon等)が残っていると、JSが読み込めず`Cannot use import statement outside a module`のようなエラーになる。devtoolsでunregisterとCache Storage削除をしてから確認する。

## 検証上の注意

- **Service Workerの動作確認について**: サンドボックス化されたブラウザ環境(Claude Codeの検証用ブラウザ等)では`navigator.serviceWorker.register()`自体が原因不明のエラーで失敗し、動作確認ができません。Service Worker関連の変更を検証する際は、本番オリジン(https://gosyujin.com/hateb-tycoon/)に対して`caches.keys()` / `caches.open()` / `cache.match()`等をブラウザのコンソールから直接実行して確認してください。

## 未検証

- PWAで、設定(フィルタ用Gist・Worker設定など)が全部消えたように見え、タスクキルして開き直すと元に戻ったことがある(2026-12-23、コードを含むデプロイの直後)。原因は未特定(`localStorage`を消す処理はアプリに無い。新しい版を検知した自動再読み込みの後に、保存領域が一時的に読めなかったと推測。読み取り失敗は黙って「未設定」扱いになる)。また起きたら、入れ直す前にタスクキルして開き直す。

- 一覧へ戻る時に取得し直さない変更(2026-12-23)は、実機での体感と秒数の確認が未了(ローカルのChromeで、CPU 4倍遅延・一覧データはディスクから配信、という条件でのみ確認)。実機では`?perf=1`を付けて開き、フッター直上の`resume: ...`の値を見る。

- 設定モーダルのキーボード対応(`.modal--short`で固定ヘッダーを外す・`scroll-padding-top`・末尾の余白`.modal-kbd-spacer`・フォーカスした欄を中央へ寄せる`centerFocusedField`。余白が無いと末尾の欄=GitHubトークンを持ち上げられず、キーボード直上の入力補助バー・貼り付けメニューにかぶる。センタリングはsmoothにしない=キーボードのアニメーションと競合/検証ブラウザでは動かない)は、実機での貼り付けの確認が未了。ブラウザの高さ340px/700pxのエミュレーションでのみ確認済み(`visualViewport`の高さ500px未満で`.modal--short`が付く)。

- ブックマーク投稿のうち未確認なのは、(1) **既存タグの送り直し**(`tags=a&tags=b`の繰り返し。作者がタグを使っておらず確認できないため、確認の予定は無い)、(2) コメントの文字数上限の扱い、(3) 一覧とOAuthのアカウント一致の確認(`applications/my.json`の`url_name`)を実アカウントで試した結果。OAuthの署名とPOST自体は、実際にはてなへ書き込まれたことを確認済み(2026-10-17、アカウント不一致のとき別アカウントに書き込まれた)。投稿直後はjsonliteに自分のコメントがまだ載らないことがあるため、投稿後に記事ページを再読み込みしない作りにしている=再読み込みを足し直さない([詳細](decisions/bookmark-post-via-worker.md))。

- 2026-12-11 のセキュリティ修正のうち、Service Worker(自分のキャッシュだけ消す・scope 直下と `index.html` 以外は保存しない)は、本番オリジン(https://gosyujin.com/hateb-tycoon/)での実機確認が未了(ローカルでは SW を登録できず、Node で模擬しただけ)。確認する場合は、他アプリ(例: gyazo-tycoon-viewer)を開いた後にこのアプリを開いて `caches.keys()` に他アプリのキャッシュが残ることを見る。
- 通信が不安定な時の一覧取得不具合(Load failed)は実機でしか再現せず原因は推定のまま([詳細](decisions/sw-unstable-network-list-fetch.md))。対処が効いたかは実機での確認が必要。
- PWAの新バージョン自動検知(`reloadIfNewVersionDeployed()`)は、実機で「旧版のPWAをタスクに残したままコード変更を含むデプロイ→前面復帰」して新版に入れ替わること、およびデータ更新だけのデプロイでは再読み込みされないことの確認が必要(この修正を含む版が入った後のデプロイから有効。修正前の版が動いているPWAは一度タスクキルが必要)。
