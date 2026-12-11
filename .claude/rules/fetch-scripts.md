---
paths:
  - "scripts/fetch_hotentry.py"
  - "scripts/article_body.py"
  - ".github/workflows/hotentry-sync.yml"
---
# 一覧データの取得(Actions 側)

- はてなの一覧は RSS 由来でページングできないので「蓄積」方式(`firstSeenAt` / `lastSeenAt`、300件・14日)。JSON API の復活やページングを前提にしない。[docs/decisions/hotentry-rss-via-actions.md](../../docs/decisions/hotentry-rss-via-actions.md)
- `article_body.py` の取得先は各ホップで http(s) かつ公開アドレス(`is_global`)に限る(`_check_destination`)。1リクエストの総時間(`FETCH_TOTAL_TIMEOUT_SEC`)と workflow の `timeout-minutes` も外さない(外すと少しずつ返すサイトで job が最長6時間止まる)。
- 記事本文での description 差し替え(`article_body.py`): robots.txt 遵守・直列・ホスト間隔・1回40件/240秒の上限など「迷惑をかけない」決まりを外さない。抜粋(300字)以外は保存しない。[docs/decisions/article-body-description.md](../../docs/decisions/article-body-description.md)
