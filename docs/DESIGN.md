# Suonatore — 設計

2026-11-29 着手。製品の大きな絵・決まったことの経緯は Lily# の `docs/daw-link-design.md`（以下「Lily# の設計」）。
ここには Suonatore の中のこと（部品・通信の約束・段取りの進み）を書く。

## 1. 部品

| 部品 | 置き場所 | 中身 |
|---|---|---|
| 拡張 | `extension/` | VS Code の拡張（TypeScript）。Lily# の exports（`linkVersion` 1 の `song()`・`onDidChangeSong`）を呼び、プラグインとローカルの TCP で話す |
| プラグイン | `plugin/`（L2） | VST3（C++・VST3 SDK 3.8＝MIT）。DAW のトラックに 1 つ。自分のパートの写しを持ち、DAW の再生位置（四分音符）で MIDI を出す |
| 試験用のクライアント | `extension/tools/fake-plugin.ts` | プラグインの代わり。通信の確かめと、プラグインを書く人への見本 |

## 2. 通信の約束（protocol 1）

プラグインはこの節だけ読めば拡張と話せるように書く。版を変えるときは `protocol` を上げる。

### 2.1 見つけ方

拡張は VS Code の窓ごとに 127.0.0.1 の TCP を 1 つ開き、**見つけ方のファイル**を書く。

- 置き場所（ユーザーごと）:
  - Windows: `%LOCALAPPDATA%\Suonatore\sessions\`
  - macOS: `~/Library/Application Support/Suonatore/sessions/`
  - Linux: `$XDG_STATE_HOME/suonatore/sessions/`（無ければ `~/.local/state/suonatore/sessions/`）
- ファイル名 `<VS Code の拡張ホストの pid>.json`、中身:
  ```json
  { "protocol": 1, "port": 51234, "token": "32 桁の 16 進", "pid": 1234,
    "documents": ["C:\\songs\\book.lys"], "updated": "2026-11-29T12:00:00.000Z" }
  ```
- `documents` は窓で開いている `.lys`。プラグインは自分の `.lys` を開いている窓を選び、無ければどれでもよい（閉じたファイルも
  拡張はディスクから読む）。つながらないファイルは古い（VS Code が落ちた）＝無視する。拡張は終わるときに消す。
- `token` はこのファイルにだけある。最初のメッセージに入れる（同じ PC の他のユーザーはファイルを読めない）。

### 2.2 枠

TCP の上に、**4 バイトの長さ（リトルエンディアンの符号なし整数）＋ その長さの UTF-8 の JSON** を並べる。JSON は 1 つの
オブジェクトで、`type` を持つ。1 枠は 64 MiB まで（超えたら切る）。

### 2.3 プラグイン → 拡張

| type | 中身 | いつ |
|---|---|---|
| `hello` | `protocol`（1）・`token`・`plugin`: `{ name, version }`・`track`: `{ path, score, part }`（`score` は null＝最初の score） | つないだら最初に 1 回。トラックの割り当てを変えたら、もう一度送ってよい |
| `transport` | `playing`（bool）・`q`（四分音符の位置）・`bpm`・`num`・`den`（DAW の拍子） | 再生中、毎秒 30 回まで。止まったら 1 回 |

### 2.4 拡張 → プラグイン

| type | 中身 | いつ |
|---|---|---|
| `welcome` | `protocol`・`server`: `{ name, version }` | `hello` が正しいとき |
| `error` | `message` | `hello` が正しくない（合言葉・版）。送ったあと切る |
| `tempo` | `key`（地図の指紋）・`tempo`: `[[q, bpm], …]`・`meters`: `[[q, num, den], …]`・`markers`: `[[q, name], …]`・`end` | `welcome` の直後と、地図・マーカー・終わりが変わったとき |
| `part` | `version`（このつなぎで 1 から増える）・`name`・`channel`（0–15）・`program`（GM 0–127 か null）・`muted`（既定でミュート）・`inScore`・`notes`: `[[q, len, key, vel, ch, bend], …]`（q の順）・`pedals`: `[[q, down], …]` | `welcome` の直後と、そのパートの中身が変わったとき（変わらなければ送らない） |
| `status` | `state`: `"ok"`・`"noPart"`（その名前のパートが無い）・`"error"`（楽譜にエラー・ファイルが無い）・`message` | 状態が変わったとき。`noPart`・`error` のあいだ、プラグインは最後の `part` で鳴らし続けてよい |

- 位置と長さは四分音符（小数）。音の高さは MIDI のノート番号、`bend` は四分音の曲げ（Lily# の `.mid` と同じ）。
- `part` は丸ごと送る（差分にしない）。プラグインは受けたら、まだ鳴らしていない音から新しい写しに替える（Lily# の設計 §3）。

## 3. 段取り（Lily# の設計 §9）

| 段 | 中身 | 状態 |
|---|---|---|
| L1 ✅ | 拡張の骨組み・§2 の通信・試験用のクライアント | 2026-11-29（下） |
| L2 | プラグイン（VST3・Windows） | |
| L3 | REAPER の準備のスクリプト・楽譜が付いて来る・テンポの照合 | |
| L4 | Cubase の体験版で確かめる | |

### 3.1 L1（2026-11-29）

- `extension/src/`: `protocol.ts`（枠）・`hub.ts`（トラックと伝えること。ソケットも VS Code も持たない）・`server.ts`（TCP と見つけ方の
  ファイル）・`lily.ts`（Lily# の `song()` の形）・`extension.ts`（Lily# の exports につなぐ・ステータスバーにトラックの数・
  コマンド「Suonatore: Show the DAW's Tracks」）。拡張は `onStartupFinished` で起き、Lily# に依存（`extensionDependencies`）。
- パッケージは `"type": "module"`。ソースと網は Node（24）がそのまま `.ts` を走らせる（型を消すだけ＝引数のプロパティなど消せない
  書き方は使わない）。拡張は esbuild で `dist/extension.cjs`（CommonJS）。
- 網 13（`npm test`）: 枠（切れて届く・まとめて届く・大きすぎ）・hub（hello の答え・合言葉／版／トラック無しを断る・音符が変わったときだけ
  part・地図が変わったときだけ tempo・エラーと noPart は 1 度だけ言い、戻ったら ok・既定のミュート・取り込み中の変更はもう 1 回・
  transport）・session（実際の TCP・見つけ方のファイル・閉じたら消える・OS ごとの置き場所）。
- 実物の VS Code（Lily# と Suonatore を開発版で両方）で確かめた（Lily# の Lab `sessions/p1426/suonatore-e2e`）: 見つけ方のファイルに開いた
  `.lys`・試験用のクライアントが welcome・tempo・part を受ける・エディタで 1 音直すと約 0.36 秒で part の版 2 が届く・tempo は送り直さない・
  score に無いパートはミュートで届く・無い名前は noPart。
- 試験用のクライアントは Node 24 で `node tools/fake-plugin.ts <file.lys> <part>`。

### 3.2 C++ の道具（2026-11-29 に確かめた）

入れる必要はなかった（Visual Studio Community 2026 に揃っていた）: MSVC 14.51（C++20 可）・CMake 4.3.1（VS 同梱
`Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe`）・Windows SDK 10.0.26100・ジェネレーター
`Visual Studio 18 2026`。小さなプログラムで構成・ビルド・実行まで確かめた。CMake は PATH に無いので、フルパスか Developer PowerShell で。
