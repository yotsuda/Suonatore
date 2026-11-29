# Suonatore — 引き継ぎ

最終更新 2026-11-29。製品の絵と決定は Lily# の `docs/daw-link-design.md`、中身と経緯は `docs/DESIGN.md`（§3.x が段ごと）。

## 今どこまで

- **REAPER**: プラグのボタン 1 つで準備（トラック・Suonatore・テンポの地図・マーカー・既定のミュート・歌声のトラック）。楽譜のテンポが
  変われば自動で書き直す（§3.9）。オーナーが「いったんこれで良い」（2026-11-29）。
- **Cubase（LE 16 で確かめた）**: 外から準備できない＝ボタンでテンポの地図の .mid を書き、パスをクリップボードへ、手順を Markdown で出す
  （§3.8）。オーナーが楽器・歌声・テンポの読み込みまで確かめた。設定「テンポトラックのイベントを無視」を外す必要がある（手順に書いた）。
- プラグイン: サウンドフォント（プレビューのもの）で鳴らす・メモリは 16 bit（§3.6）・既定 -10 dB・歌声のトラック（§3.7）・DAW のテンポが
  楽譜と違う間は歌声を黙らせる・テンポの変わり目で音を切らない。
- プレビューの追従: 位置は 1 トラックからだけ（§3.8 の Leader）・届いた位置は `%LOCALAPPDATA%\Suonatore\logs\transport.log`。

## 作り方・入れ方

- `tools/deploy-extension.ps1`（パック＝プラグインのビルドと検査・拡張の網と型検査 → この PC の VS Code へ・プラグインは VST3 フォルダへ）。
  DAW が開いているとプラグインは置き換えられない（拡張が次の起動で入れる）。Lily# の拡張も新しいもの（exports の `song`・`follow`・
  `soundFont`・stems の `voicesOnly`）が要る。
- 網: `extension` で `npm test`（42）・プラグインは `plugin/build/bin/Release/suonatore-tests.exe`（140、validator 47）。
- 実機の確かめは Lily# の Lab `sessions/p1426/suonatore-*`（`go.ps1`）。**REAPER が開いていると走らない**（テストが REAPER を起動して閉じる）。
  ⚠️ `go.ps1` を呼ぶ前に `plugin.log` を消すと、オーナーの REAPER のログまで消える＝REAPER が開いていないことを先に確かめてから消す。

## まだのこと（候補）

- Cubase の自動化（DAWproject は Pro／Artist 14.0.20 から・LE は不可）。体験版で確かめるなら Lily# の設計 §9 の L4。
- 歌声の 2 つ目（`melody#2`）のトラック・`bend`（四分音）・曲の途中からの再生で鳴っている音を追いかける・プラグインの画面。
- macOS／Linux のビルド。repo は private（オーナー決定）・公開の時期は未定。
- 提案して返事待ち: Cubase で歌声を黙らせたとき、VS Code に理由を一度知らせる。
