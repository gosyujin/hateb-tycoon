---
paths:
  - "js/filters.js"
  - "js/visited.js"
  - "js/filter-sync.js"
  - "js/gist.js"
  - "js/sync.js"
---
# ミュート判定・フィルタ・Gist 同期

- 判定は forceMute → mute(unmute で例外)の順。
- Gist 同期は積み上げ方式で、削除は同期されない。不正な CSV の種類は取り込まず、上書きもしない。
- ルール・既読の localStorage は `Filters.saveRules` / `Visited` の関数経由でだけ書く(直接 `setItem` すると判定用の控えが古いまま残る)。判定を1件ごとの読み直しに戻さない。[docs/technical-notes.md](../../docs/technical-notes.md)
- 詳細: [docs/features.md](../../docs/features.md)
