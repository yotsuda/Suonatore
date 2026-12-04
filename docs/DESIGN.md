# Suonatore — 設計

2026-11-29 着手。製品の大きな絵・決まったことの経緯は Lily# の `docs/daw-link-design.md`（以下「Lily# の設計」）。
ここには Suonatore の中のこと（部品・通信の約束・段取りの進み）を書く。

## 1. 部品

| 部品 | 置き場所 | 中身 |
|---|---|---|
| 拡張 | `extension/` | VS Code の拡張（TypeScript）。Lily# の exports（`linkVersion` 2 の `song()`・`onDidChangeSong`）を呼び、プラグインとローカルの TCP で話す |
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
| `hello` | `protocol`（1）・`token`・`plugin`: `{ name, version, host: { name, program } }`（`host` は入っている DAW: DAW の名乗る名前と、そのプログラムの場所。無ければ空。拡張はこれで DAW があると知る）・`track`: `{ path, score, part }`（`score` は null＝最初の score） | つないだら最初に 1 回。トラックの割り当てを変えたら、もう一度送ってよい |
| `transport` | `playing`（bool）・`q`（四分音符の位置）・`bpm`・`num`・`den`（DAW の拍子） | 再生中、毎秒 30 回まで。止まったら 1 回 |

### 2.4 拡張 → プラグイン

| type | 中身 | いつ |
|---|---|---|
| `welcome` | `protocol`・`server`: `{ name, version }` | `hello` が正しいとき |
| `error` | `message` | `hello` が正しくない（合言葉・版）。送ったあと切る |
| `tempo` | `key`（地図の指紋）・`tempo`: `[[q, bpm], …]`・`meters`: `[[q, num, den], …]`・`markers`: `[[q, name], …]`・`end` | `welcome` の直後と、地図・マーカー・終わりが変わったとき |
| `part` | `version`（このつなぎで 1 から増える）・`name`・`channel`（0–15）・`program`（GM 0–127 か null）・`muted`（既定でミュート）・`inScore`・`notes`: `[[q, len, key, vel, ch, bend], …]`（q の順）・`pedals`: `[[q, down], …]` | `welcome` の直後と、そのパートの中身が変わったとき（変わらなければ送らない） |
| `audio` | `version`・`file`（WAV）・`at`（その最初の標本が鳴る、楽譜の秒＝書かれたテンポの秒。負もある） | 歌声のトラック（パート名が `NAME (voice)`）に、`welcome` と `tempo` の後、歌声ができたとき・歌い直したとき。プラグインは `tempo` の地図で DAW の四分音符を楽譜の秒に直して鳴らす（§3.7） |
| `sound` | `soundFont`（ファイルの場所） | `welcome` の直後と、Lily# のサウンドフォントが変わったとき。プラグインはこれで鳴らす（.sf2・.sf3。§3.6） |
| `status` | `state`: `"ok"`・`"noPart"`（その名前のパートが無い）・`"error"`（楽譜にエラー・ファイルが無い）・`message` | 状態が変わったとき。`noPart`・`error` のあいだ、プラグインは最後の `part` で鳴らし続けてよい |

- 位置と長さは四分音符（小数）。音の高さは MIDI のノート番号、`bend` は四分音の曲げ（Lily# の `.mid` と同じ）。
- `part` は丸ごと送る（差分にしない）。プラグインは受けたら、まだ鳴らしていない音から新しい写しに替える（Lily# の設計 §3）。

## 3. 段取り（Lily# の設計 §9）

| 段 | 中身 | 状態 |
|---|---|---|
| L1 ✅ | 拡張の骨組み・§2 の通信・試験用のクライアント | 2026-11-29（下） |
| L2 ✅ | プラグイン（VST3・Windows） | 2026-11-29（§3.3） |
| L3 ✅ | REAPER の準備のスクリプト・楽譜が付いて来る・テンポの照合 | 2026-11-29（§3.4） |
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

### 3.3 L2: プラグイン（2026-11-29）

**作り方**: `plugin/tools/get-vst3sdk.ps1`（SDK v3.8.1_build_84 を `plugin/external/` へ。git に入れない）→
`cmake -S plugin -B plugin/build -G "Visual Studio 18 2026" -A x64` → `cmake --build plugin/build --config Release`
（ビルドの最後に SDK の validator が走る: 47 合格）→ `plugin/build/bin/Release/suonatore-tests.exe`（112 の確かめ）→
`plugin/tools/install.ps1`（`%LOCALAPPDATA%\Programs\Common\VST3`＝ユーザーの VST3 フォルダ。管理者は要らない。REAPER は既定でここを探す）。

**中身**（`plugin/source/`）:
- `plugin.cpp` — 1 つの部品（処理とコントローラーが一体: `SingleComponentEffect`）・種類は Instrument。音は出さない（無音のステレオ出力は
  DAW が楽器に求めるから）・イベント出力にパートの MIDI。DAW の位置（`ProcessContext.projectTimeMusic`＝四分音符）とテンポで、1 ブロック分の
  音を出す。状態（`getState`）は JSON: トラック（`path`・`score`・`part`）と最後に受けた `part` のメッセージ＝VS Code が無くても鳴る。
  **パートの名前は、状態が名指ししなければ DAW のトラック名**（`IInfoListener`・REAPER で働いた）＝トラックに「melody」と名付けるだけでよい。
  `.lys` は、状態が名指ししなければセッションが開いているもの。
- `player.cpp` — 写し（`Snapshot`）と、1 ブロックずつ note on／off を出す `Player`。音声のスレッドは何も確保しない（並べ替えも挿入ソート）。
  写しの入れ替えは `SnapshotSlot`（ポインタの差し替え・古いものは 5 秒後に解放）。鳴っている音は自分の終わりまで、まだの音は新しい写しから。
  位置が飛んだ（ループ・シーク）・止まった: 鳴っている音を離し、ペダルを上げる。飛んだかは「前のブロックの終わりから
  予想した位置」との差が 0.02 拍か前のブロックの長さの 2 倍を超えたとき（オーナーの報告 2026-11-29「A のテンポを変えると B で楽器が消える」:
  ブロックの途中で 162→80 bpm に変わると次のブロックは予想より手前＝飛びと取り違え、B の頭で鳴り始めた音を切っていた。REAPER の書き出しで
  bass の B の最初の 1 秒が無音だったのが直った。飛びはプラグインのログに書く）。同じ鍵盤が鳴っている上の同じ音: 離してから鳴らす。
- `link.cpp` — 通信のスレッド（§2）: 見つけ方のファイル → 接続 → hello → `part` を写しにして差し替え・`tempo` を取っておく（L3）・
  `transport` を毎秒 30 回まで送る。切れたら探し直す。ログは `%LOCALAPPDATA%\Suonatore\logs\plugin.log`（音声のスレッドからは書かない）。
- `json.cpp` — 小さな JSON の読み書き（ライブラリを使わない）。

**REAPER で確かめた**（Lily# の Lab `sessions/p1426/suonatore-reaper`、全部スクリプトで自動）: REAPER が「VST3i: Suonatore」と認める →
新しいプロジェクトに「melody」というトラック・Suonatore・ReaSynth（REAPER は前の FX の MIDI 出力を次の FX に渡す＝配線は要らない）→
120 bpm で 0〜5 秒を書き出し → 音の高さを読むと 60 62 64 65 67 69 71 72（楽譜どおり）→ VS Code で最初の音を e' に直す（保存しない）→
書き出し直すと 64 62 64 …（直したとおり）→ プロジェクトを保存（4 KB）→ VS Code を閉じたまま開いて書き出すと 64 62 64 …（状態の写しで鳴る）。

**まだのこと**: `bend`（四分音）は鳴らさない・再生を曲の途中から始めたとき、そこにかかっている音は鳴らない（追いかけない）・画面（エディタ）が無い
（パートはトラック名か状態で決まる。L3 の準備のスクリプトが状態を書く）・`muted` はトラックに伝えない（L3 のスクリプトがトラックをミュートする）・
macOS と Linux はまだビルドしていない（通信は POSIX のソケットでも書いてある）。

### 3.4 L3（2026-11-29）

- **REAPER の準備**（`extension/src/reaper.ts`・コマンド「Suonatore: Set Up REAPER for This Score」）: 開いている `.lys` の曲から ReaScript を
  書き（拡張の globalStorage の `reaper/set-up.lua`）、`reaper.exe -nonewinst` で動いている REAPER（無ければ新しく）に渡す。
  - パートごとに、その名前のトラック・Suonatore・音源（設定 `suonatore.reaper.instrument`・既定 ReaSynth）。Suonatore には状態で
    `.lys`・score・パートを書く: REAPER の `vst_chunk`（`TrackFX_SetNamedConfigParm`）は VST3 の状態を「部品の状態の長さ・1・中身・
    コントローラーの長さ 0・0」で持つ（REAPER が保存したものから読んだ）＝Lua の `string.pack` と base64 で作る。
  - score に無いパートは、新しく作るトラックをミュート（Lily# の `Muted`）。
  - テンポと拍子は REAPER のものを全部消して楽譜のものに（四分音符の位置を、それまでに置いた地図で秒に直しながら）・セクションのマーカーは
    前にこのスクリプトが置いたもの（プロジェクトの ext state に番号と名前）だけ消して置き直す（番号は場所と名前で探し直す: `AddProjectMarker2` の
    返す値は番号でない）。1 回の取り消し。REAPER の画面の下に何をしたか（コンソール）。
  - もう一度動かすと: 同じ名前で Suonatore のあるトラックは残す（音源とミュートは利用者のもの）・状態は書き直す・無いパートのトラックを足す。
  - REAPER の場所は設定 `suonatore.reaper.program`、空なら `Program Files\REAPER (x64)\reaper.exe` など。
- **テンポの照合**（`tempoCheck.ts`）: プラグインの `transport`（位置・テンポ・拍子）を楽譜の地図と比べる（0.25 秒おき）。0.05 bpm より
  離れる・拍子が違う（変わり目の前後 0.05 拍は許す）が 2 回続いたら、ステータスバーに「DAW tempo」（小節と両方の値）。押すと準備をやり直す＝
  地図が楽譜のものになる。プラグインでなく拡張で比べる（楽譜の地図は拡張が持っている）。
- **楽譜が付いて来る**: プラグインの `transport` を Lily# の exports の `follow()` に毎秒 10 回まで渡す（止まったらすぐ）＝プレビューが
  DAW の位置で光る（Lily# の設計 §9 の「L3 で実装した形」）。
- 確かめ（Lily# の Lab）: `sessions/p1426/suonatore-setup`（実物の VS Code と REAPER: 3 つのプラグインがつながる・トラック・ミュート・
  テンポ 120/80/120・マーカー A B End・REAPER のテンポを 100 にして鳴らすと「bar 1: the DAW plays 100 bpm, the score says 120」・準備を
  もう一度でトラックは 3 のまま地図が戻り知らせも消える＝7/7）・`sessions/p1426/suonatore-follow`（CDP でプレビューを読む: REAPER が
  6 秒鳴らす間 0.45→11.75 拍を追い、9 つの音符を順に光らせ、止めると離した）。
- 網 22（拡張）。

### 3.4.1 DAW のボタンは 1 つ（オーナーの決定 2026-11-29）

- REAPER を使う Lily# の利用者は少ない＝**DAW が入っているときだけ**ボタンを出す。DAW ごとにボタンを出さない（REAPER と Cubase の
  ボタンを並べない）。ボタンは .lys のエディタの右上に 1 つ（コマンド `suonatore.setUpDaw`「Set Up the DAW for This Score」・
  コンテキストキー `suonatore.dawFound`）。DAW が 1 つならそれを、複数ならその場で選ぶ（前回のものが先頭）。テンポの警告を押しても同じ。
- DAW は `src/daws.ts` の `DAWS` に 1 つずつ: `find`（設定 `suonatore.<id>.program`、無ければ DAW 自身が入る場所）・`setUp`・
  `recognizes`（プラグインの hello の `host` がその DAW か）。Cubase は 1 つ足すだけでボタンもコマンドも増えない。
- **入っているかを見るとき**（ファイルが数個あるかだけ＝DAW は起動しない）: Suonatore の起動時・DAW の設定が変わったとき・VS Code の窓が
  前に戻ったとき（VS Code を開いたまま DAW を入れた）・プラグインの hello（入っている DAW の名前とプログラムの場所。決まった場所の外に
  入れた DAW も、ここで知って覚える＝`globalState` の `dawPrograms`）。最後の 2 つはオーナーが提案を採った。
- **待たない**（オーナーの問い「VS Code が重くならないか」2026-11-29）: 1 回の確認は REAPER の 3 か所で約 0.04 ms（測った）。ただ、つながらない
  ネットワークの場所（`\\host\...`）は 1 回 1.2 秒かかった＝確認は非同期（`fs.promises.access`・全部の場所を一度に訊く）。確認の最中に
  もう 1 回来たら、終わってからもう 1 回だけ。拡張のプロセスも止めない。

### 3.6 プラグインがサウンドフォントで鳴らす（オーナーの決定 2026-11-29）

- 経緯: REAPER の付属の音源（ReaSynth）は楽器の音色を持たず「ひどく汚い」（オーナー）。REAPER 自体にサウンドフォントを鳴らす機能は無い＝
  他社の音源を入れてもらうか、Suonatore が音源を兼ねるか → 後者（②）。Lily# の「プラグインのホストを作らない」には反しない（ホストでは
  なく、自分で鳴らす）。分担は「既定の音は Suonatore・こだわる人は DAW の音源に替える」。
- プラグイン（`plugin/source/sound.cpp`）: TinySoundFont（MIT）＋ stb_vorbis（.sf3 の圧縮を解く）。パートの GM の音色を全チャンネルに、
  チャンネル 10 は打楽器。サウンドフォントは DAW のプロセスで 1 度だけ読み、全トラックで共有（`tsf_copy`＝サンプルは 1 つ）。読むのは
  専用のスレッド（MuseScore_General.sf3 で約 9 秒・その間そのトラックは鳴らない）。読めたらポインタの差し替えで音声のスレッドへ。
  声は先に 96 確保（再生中にメモリを取らない）。音は 32 bit で書く（64 bit の処理は断る）。
- **音量**（オーナーの報告 2026-11-29「REAPER でも Cubase でも音が割れる」）: TinySoundFont は各チャンネルを最大で鳴らす（GM の既定の
  CC 7＝100 より約 4 dB 大きい）・余裕も無かった＝フルート 1 本（強さ 90）でピーク -6 dBFS、トラックを重ねるとマスターで超えた。既定で
  **-10 dB**（`TrackGainDb`・歌声も `VoiceGain`）。フルートの A4（強さ 100）でピーク -19.9 dBFS（テスト）。
  **2026-12-04 に -13 dB・歌声は 0 dB へ**（オーナーの報告「`sound "HALion Sonic/Clean Strat Guitar"` を指定すると声の音量がとても
  小さくなる」＝`sound` で自前のプレーヤーに替わると、声がプレビューより約 12 dB 沈んでいた）。測り方（Lily# の Lab
  `sessions/p1432/voice-level`・`Zunda-to-Metan-no-Jikoshokai.lys`）: 声を左いっぱい、バンドを右いっぱいに振った mix で 1 本に録り、左右の比を
  見る（書き出しの正規化に左右されない。バンドと声を別々に書き出して比べると、ファイルごとの正規化で狂う）。チョーラスの「声 − バンド」は
  Lily# の書き出し +5.6 dB、ここは -6.6 dB。内訳は 2 つ: ① サウンドフォントの -10 dB は同じフォントの Lily# のシンセより 3.3 dB 大きい
  （400 ms の窓の中央値でここ -19.4・プレビュー -22.7＝Lily# `playback-design.md` §4）→ -13 dB。② Lily# は声の WAV を gain 1 で混ぜる
  → `VoiceGain` 1。直した後: +5.8 dB（曲全体の中央値で +3.6、Lily# +5.2）。
  **同じ日に強さ（ベロシティ）の付き方も Lily# に**: 静かな Aメロでバンドが 4〜5 dB 大きかった。TinySoundFont は強さに振幅を比例させる
  （20·log10 v dB）が、Lily# のシンセ（spessasynth）は 33.3·log10 v（測った: 強さ 64 で -9.9 dB、32 で -20 dB、127 から。Lab の
  `velcurve.js`）＝`third_party/tsf.h` の `SUONATORE` の 1 行。それで全体が下がったぶん `TrackGainDb` を -11 dB へ。確かめ方: 声を左、
  keys・bass・kit を右（ギターは off）の mix `tsf` で、ホストと Lily# の書き出しの差が 4 秒ごとにどこでも 3.8±0.2 dB（声 3.6）＝
  「声 − バンド」がサビ 7.2（Lily# 7.1）・曲全体 7.4（6.9）。フルートは -22.2 dBFS（テスト）。
  残る差は VST3 の音色そのもの: HALion Sonic の Clean Strat Guitar はサウンドフォントのギターよりサビで 2 dB、Aメロで 9〜11 dB 大きい
  （`mix soloX`＝その楽器を左・残りを右）＝ギター入りの「声 − バンド」はサビ 5.3（5.6）・曲全体 2.9（5.2）。音色の大きさは音色のもの
  （強さは音色の表情でもある）＝楽譜の `mix` で下げる。
  ホストは声を上げると fff で 0 dBFS を超える（Final で +2.5 dBFS）＝出力に -1 dB のリミッター（`Engine::LimitAt`・先読みなし・戻り 0.1 s。
  プレビューの `audioPlayer.ts` の -1 dB と同じ役。録音もその後ろ）。DAW には掛けない（DAW のマスターが主）。HALion Sonic の Clean Strat
  Guitar はサウンドフォントのギター（-10 dB）より 1.9 dB 静かだった＝VST3 の音源には何も掛けない。
- つまみ「Sound」（パラメーター 0・既定オン）: オフで MIDI だけ＝後ろの音源が鳴らす。MIDI はいつも出す。状態に `sound` と `soundFont` を
  保存＝VS Code 無しでも開き直したプロジェクトは同じ音で鳴る。
- 拡張: Lily# の exports の `soundFont()`（プレビューのもの）を `sound` で送る。Lily# の設定 `lilysharp.playback.soundFont` が変われば
  送り直す。プレビューが .sf2/.sf3 以外（Windows の gm.dls）なら Lily# Sound Font 拡張のものを、それも無ければ 1 度だけ知らせて MIDI だけ。
- 準備のスクリプト: 新しいトラックは Suonatore だけ（設定 `suonatore.reaper.instrument` の既定は空）。前の版が入れた ReaSynth は外す。
  Suonatore の後ろに音源（FX 名が `VSTi:`・`VST3i:` などで始まる）があれば Sound をオフ、無ければオン。
- メモリ（オーナーの依頼「半分にして」2026-11-29）: TinySoundFont はサンプルを float で持っていた＝16 bit で持つよう直した（読み終えたら
  その場で詰めて半分に縮める・再生で 1/32767 を掛けて戻す。印 `SUONATORE`。サウンドフォントは 16 bit なので音は変わらない）。MuseScore_General で
  読み終えたあと **490 MB → 247 MB**（テストで測った `PrivateUsage`）。読む最中の一時の最大も（同日の 2 回目の依頼）: 圧縮を解く処理を最初から 16 bit に（float の写しを作らない）・
  圧縮の無い .sf2 は読み込んだ 16 bit の場所をそのまま素材に（写さない）・圧縮のデータは解き終えたらすぐ返す。MuseScore_General.sf3 で
  最大 **867 → 455 MB**（読む時間も 6.9 → 3.9 秒）。Timbres of Heaven（.sf2、419 MB）で読み終えたあと 422 MB・最大 425 MB（ファイルの大きさ＝これ以上は減らない）・0.25 秒。
- 確かめ: `suonatore-tests`（フルートの A4 が 440 Hz・打楽器が鳴る・DLS と無いファイルは理由つきで断る）・REAPER（Lily# の Lab
  `sessions/p1426/suonatore-sound`: 準備で Suonatore だけのトラック・Sound オン・読み終えて書き出した旋律の高さが Lily# の音のとおり 72…84）。

### 3.7 歌声のトラック（オーナーの依頼 2026-11-29「歌声も REAPER のトラックに」）

- 歌声は音符ではなく Cantoria が歌った音声＝Lily# の stems API（`renderStems`・新しい `voicesOnly`＝パートを描かず声だけ・録音は除く）から、
  声ごとの WAV と楽譜の秒の `at` をもらう。歌い直し（Lily# の `onDidChangeStems`・編集の約 1.5 秒後）で送り直す。
- トラックの名前 `NAME (voice)`（Lily# の和音のトラック `NAME (chords)` と同じ形）＝そのトラックの Suonatore は歌声のトラック。hub は
  `tempo` と `audio` を送り、`part` は送らない（`noPart` も言わない）。声が無ければ `noVoice`（理由つき）。
- プラグイン（`audio.cpp`）: WAV（PCM 16/24/32・float 32・モノ／ステレオ）を読み込みのスレッドで読む → 差し替え。音声のスレッドは
  `tempo` の地図で DAW の四分音符を楽譜の秒に直し（`TempoMap::secondsAt`）、そこから WAV を線形補間で足す（ブロックの中は実時間で進む）。
  サウンドフォントの音の後に足す（Synth は書く・声は足す）。状態に声の `file`・`at` と `tempo` を保存＝VS Code 無しでも鳴る。
- **DAW のテンポが楽譜と違う間は黙る**（オーナーの決定 2026-11-29）: 歌声は楽譜のテンポで歌った音声＝別のテンポには付いて行けず、ブロックごとに位置を
  合わせ直すと途切れる。プラグインが DAW のテンポ（`ProcessContext.tempo`）を地図のその位置のものと比べ（0.05 bpm・変わり目の前後 0.05 拍は許す＝
  `TempoMap::agrees`）、違えば 10 ms で音量を 0 へ（戻れば 10 ms で 1 へ・`playClip` の `gain`）。ステータスバーの「DAW tempo」の説明にも書く。
  音符のトラックは DAW の拍に乗るので鳴り続ける（速さだけ DAW のもの）。黙らせたら VS Code に一度だけ知らせる（どの声が・何小節目で・DAW と
  楽譜のテンポ・「Set Up the DAW」のボタン。オーナーの依頼 2026-11-29: Cubase が固定の 120 bpm で歌声が出ず理由が分からなかった）。食い違いが
  消えたら、次の食い違いでまた知らせる。
- 準備のスクリプト: 歌うパート（Lily# の `Sung`）の後ろに `NAME (voice)` のトラック（Suonatore だけ）。歌うパートの楽器のトラックは既定で
  ミュート（プレビューと同じく声が楽器の代わり）。2 つ目の声（`melody#2`）のトラックはまだ作らない。
- 確かめ: `suonatore-tests`（WAV 2 種・地図の秒・位置合わせ）・拡張の網（歌声のトラックに tempo と audio・歌い直しで新しい WAV・声が無いと
  noVoice・パートのトラックは声を訊かない）・REAPER（Lily# の Lab `sessions/p1426/suonatore-voice`: NEUTRINO の AKANE で「さくらさくら」
  の旋律。melody（ミュート）と melody (voice)・声の WAV 7.8 秒を約 8 秒で受け取る・書き出しの高さ 60 62 83 84 67 69 83 72＝8 音中 6 音が
  楽譜どおり、2 音は子音で倍音を拾った）。

### 3.8 Cubase（オーナーの報告 2026-11-29「ボタンで REAPER が起動する。Cubase を検出していない」・Cubase LE 16）

- `DAWS` に Cubase を足した: `C:\Program Files\Steinberg\Cubase <版>\Cubase <版>.exe`（新しい版から・macOS は `/Applications/Cubase *.app`）・
  プラグインの hello の DAW 名 `Cubase…`／プログラム `Cubase*.exe`。REAPER と両方あればボタンでどちらか選ぶ（前回のものが先）。
- Cubase は外から準備できない（スクリプトが無い・DAWproject は Pro／Artist の 14.0.20 から・LE と Elements は無い）＝選ぶと、楽譜のテンポの地図
  （テンポ・拍子・マーカー）を .mid（`tempoMidi.ts`・形式 0・480 tick）に書き、手順を VS Code の Markdown のプレビューに出す（作る楽器トラックの
  名前とミュートの表・歌声のトラック・.mid の読み込み）。Suonatore の MIDI を別の楽器トラックへ回すのは Pro／Artist だけ（LE は不可）。
- オーナーが LE 16 で確かめた（同日）: Suonatore が音源の一覧に出る・鳴る・プレビューが光る・テンポの .mid を読み込める・光る音符が飛ばない
  （Leader の後）・歌声を黙らせたときの VS Code の知らせが出る。**LE の楽器トラックは 8 本まで**＝手順の表が 8 行を超えれば、その旨を出す
  （`CUBASE_LE_INSTRUMENT_TRACKS`）。Pro の体験版を入れると同じ Cubase 16 が Pro として動く（はず）＝LE の確かめはここまでで済ませた。
- 「.mid を読み込んでもテンポが変わらない」（オーナー・同日）: Cubase の設定「テンポトラックのイベントを無視」（編集 > 設定… > MIDI > 読み込みと
  書き出し、MIDI ファイルの読み込みオプション。英語 Ignore Tempo Track Events・旧名 Ignore Master Track Events on Merge）が既定でオン＝既にある
  プロジェクトへ読み込んだ MIDI ファイルのテンポを捨てる（transport.log で Cubase がずっと 120 bpm だったことから分かった）。手順のページに
  この設定とテンポの「固定」を書いた（日本語の名前はオーナーが見つけた）。
- 「.lys のテンポを変えたら？」（オーナー）: ステータスバーの「DAW tempo」を押す＝.mid を書き直し、トラックがもうつながっていれば
  「.mid を読み込み直す」1 段だけを出す（`cubaseTempoGuide`）。まだなら最初からの手順。
- 「ときどき光る音符を飛ばす」（オーナー・Cubase）: 全部のトラックの位置をプレビューへ渡していた（設計 §6 は 1 つのはず）。先回りして計算する DAW
  （Cubase の ASIO-Guard）ではトラックごとに少しずつずれて届き、時計が前後に揺れる＝最初に位置を言ったトラックだけを使う（`follow.ts` の
  `Leader`・1 秒黙れば次のトラック）。届いた位置は全部 `%LOCALAPPDATA%\Suonatore\logs\transport.log` に残す（直ったかを確かめる記録）。

### 3.9 REAPER へのテンポの自動反映（オーナーの決定 2026-11-29）

- 楽譜のテンポ・拍子・構成が変われば、REAPER にテンポの地図とセクションのマーカーを自分で書く（`autoTempo.ts`）。条件（オーナーと決めた）:
  テンポとマーカーだけ（トラックは作らない・触らない＝準備のスクリプトの `tempoOnly`）／その .lys のプラグインが REAPER の中から
  つながっているとき（hello の `host`）／変更が 2 秒落ち着いてから（打っている途中の `tempo 4 = 1` を書かない）／REAPER が再生中なら
  止まるまで待つ／その .lys で最初に見た曲は変更としない（REAPER にあるのは準備のときの地図）／ボタンで準備したらその地図を覚える。
  1 回ごとに 1 回の取り消し。設定 `suonatore.reaper.autoTempo`（既定オン）で切れる。
  「再生中か」は 1.5 秒以内に届いた transport だけで見る（オーナーの報告「2 回目は自動で反映されず警告が出た」: 歌うパートの楽器として
  ミュートした melody のトラックを REAPER が処理しなくなり、最後の「再生中」が残って、止まるのを待ち続けていた。transport.log で確かめた）。書いたらステータスバーに 4 秒「written into REAPER」。
- 楽譜以外のトラックは壊さないが、テンポの地図はプロジェクトに 1 つ＝録音した音声のトラックはタイムベース次第で伸び縮みするか小節とずれる
  （手でテンポを変えたときと同じ。オーナーに説明して決めた）。
- Cubase は外から書けない＝今までどおり警告と .mid。

### 3.10 Cubase Pro: DAWproject（体験版・2026-11-29〜12-29）

- `dawproject.ts`: 楽譜を DAWproject（ZIP を無圧縮で: `project.xml`・`metadata.xml`・トラックごとの VST3 プリセット）に。トラックごとに
  Suonatore（`deviceID` はクラス ID の 32 桁）・パートはプリセット（Suonatore の状態＝`VST3`・版 1・クラス・`Comp`・`List`）で伝える・
  ミュート・テンポ・拍子・マーカー。音符は入れない。Cubase を選ぶと .mid と並べて書き、最初の準備ではこのパスをコピー、手順の先頭に。
- オーナーが Pro で読み込めた（トラック・Suonatore・パート）。ただし (1) テンポトラックが非アクティブ＝最初のテンポ（151）の固定で鳴った
  （テンポトラックエディターなどでアクティブにする）、(2) **Cubase はテンポの点の位置を `timeUnit="beats"` でも秒として読んだ**（16・28・32 拍が
  16・28・32 秒＝11・16・17 小節目に入った）。⇒ テンポ・拍子・マーカーは秒（楽譜のテンポの地図で直した値）で書き、`timeUnit="seconds"` とする。
  オーナーが確かめた: 動いた（B でも歌声が続く）。
- 「プレビューのハイライトが付いて行かない所がある」（オーナー・Pro）: 基準のトラック（Leader）がミュートの melody で、Cubase がその処理を
  間引き 0.4 秒位置が止まった（transport.log）。⇒ 基準が 0.3 秒黙れば替える（1 秒から）・他のトラックが基準の見込みより 0.25 拍以上先なら
  基準が遅れているとみて替える（`LEADER_LAG_Q`）。
- それでもまた飛んだ（オーナー・Pro・サイクル再生中に VS Code を再読み込み）: 遅れてつながった歌声トラックから、たまった位置が 16 個まとめて届いた
  （27.63 … 21.29、サイクルが巻き戻る前のものを含む）。基準の melody1 は巻き戻ったあとの 21.25 にいたので、27.63 が「先にいる」とみなされ基準を奪い、
  プレビューはサイクルの終わりへ飛んで戻った。⇒ 1 つのトラックから 15 ms 未満の間隔で来た位置は捨てる（プラグインは 33 ms より詰めて送らない
  ので、詰まったものは古い・`BURST_MS`）。遅れの乗り換えは 2 拍（`LEADER_LAG_MAX_Q`）より先なら取らない（飛びか古い値）。
- 「テンポを変えて .mid を読み込み直しても効かない」（オーナー・Pro・DAWproject から作ったプロジェクト）: 設定「テンポトラックのイベントを無視」は
  外れていて、ダイアログも「いいえ」なのに、テンポトラックが置き換わらない（テンポトラックを消して読み込んでも戻らない）。⇒ Cubase Pro の
  `ファイル > 読み込み > テンポトラック` の .smt（Cubase の XML: `MTempoEvent` の BPM と PPQ＝四分音符 480・`MTimeSignatureEvent` の小節と拍子。
  オーナーが書き出したもので書式を知った）を `cubaseTempo.ts` で書く（`<題>.tempo.smt`）。テンポだけの手順は Pro なら .smt、LE・Elements・
  Artist なら .mid。クリップボードには、プラグインの hello の DAW 名が LE／AI／Elements なら .mid、ほかは .smt。
- 「Cubase を閉じてプラグのボタンを押すと、テンポだけの手順が出る」（オーナー）: つながっているトラックで判断していた＝(1) 別の DAW（REAPER）の
  同じ .lys のトラックも数えていた、(2) Cubase はプロジェクトを閉じても Hub に戻るだけでプラグインがすぐ切れないことがある。⇒ プラグのボタンは
  いつも最初の手順・「DAW tempo」の警告と歌声の知らせのボタンは `{ tempoAgain: true }` でテンポだけ（トラックがその DAW でつながっていれば）。
  数えるのは選んだ DAW のトラックだけ。

### 3.5 パッケージとこの PC への配置（2026-11-29）

- `tools/pack-extension.ps1`: プラグイン（SDK を取る・CMake は PATH に無ければ Visual Studio 同梱のもの・ビルドの validator・
  `suonatore-tests`）→ 拡張（`npm ci`・網・型検査・esbuild）→ `out/extension/stage` に実行に要るものだけ（`package.json`・`dist`・アイコン・
  README・THIRD-PARTY-NOTICES・`plugin/Suonatore.vst3`・VST3 SDK の LICENSE）→ `vsce package --target win32-x64`（約 0.6 MB）。公開しない。
- `tools/deploy-extension.ps1`: 上でパックして（`-NoPack` で省く）この PC の VS Code に入れる・プラグインもすぐユーザーの VST3 フォルダへ・
  拡張の作者名を「Yoshifumi Tsuda」と出す（Orecchiante の deploy と同じ）。
- 拡張は起動のたびに、同梱のプラグインと VST3 フォルダのものを比べ（ファイル名と中身のハッシュ）、違えば入れ替える（`src/plugin.ts`）。
  DAW が読み込んでいて替えられないときは、DAW を閉じて窓を再読み込みするよう言う。
- Suonatore は Lily# の `linkVersion` 1（`follow` つき）を要る＝Lily# も L3 以降のものを入れておく。

### DAW の場所（オーナー 2026-11-29）

- 探す順: 設定（`suonatore.reaper.program`／`suonatore.cubase.program`。Cubase の設定はコードだけにあって package.json に無かった — オーナーの指摘で足した）→ インストーラーの決まった場所 →
  Windows のアンインストール情報（`dawRegistry.ts`: DisplayName で REAPER／Cubase を見分け、DisplayIcon か InstallLocation からプログラム。reg.exe で約 0.2 秒、起動時と設定の変更時、フォーカス時は 5 分より古いときだけ読み直す）→ プラグインの hello が言った場所。
- ポータブル版の REAPER はどこにも記録が無く見つからない（設定か hello で）。`dawRegistry.ts` は Lily# の editors/vscode/src にも同じものがある（Suonatore が無い人へのプラグのボタン）。両方を直す。

### DAWproject のトラックとパート（オーナー 2026-11-29、Cubase Pro 16）

- 「melody2」トラックが bass を、「bass」トラックが melody2 を鳴らした（bass のソロで melody2 のピアノ）。DAWproject の中は正しく対応していた（`melody2 -> suonatore-3.vstpreset`、その状態の part は melody2）のに、Cubase の読み込みで取り違えた。⇒ 状態にパートを書かない（プラグインはトラック名をパートにする: `stateJson(lys, score, '')`）、プリセットのファイル名にトラック名を入れる（`suonatore-3-melody2.vstpreset`）。トラック名を変えると、そのトラックは新しい名前のパートを鳴らす。
- 既存のプロジェクトに読み込むとトラックが倍になる: 手順は「新しい空のプロジェクトに」。

### プレビューの再生ボタンで DAW を鳴らす（オーナー要望 2026-11-29）

- Lily# の `setDawPlayer(lys, { name, play(q), stop() })`（link.ts）: 設定中はプレビューの ▶ が自分では鳴らさず、A のしるしの小節の拍（`barStartIn`→`qOfSeconds`）で `play(q)`、■ で `stop()`。ハイライトは今までどおり DAW の位置に追従。
- REAPER: その .lys の REAPER のトラックがつながっている間だけ登録（`extension.ts` の `setPlayers`）。`reaperPlayScript`＝停止→`SetEditCurPos(TimeMap2_QNToTime(0, q))`→再生、`-nonewinst` で実行（起動のたびに 0.2〜0.5 秒ほどかかる見込み・未測定）。
- Cubase: 外からのスクリプトが無い。MMC（仮想 MIDI ポート loopMIDI 経由）を試験中＝Lab `sessions/p1426/cubase-mmc/mmc.ps1`。
- 最初の版は A-B のループを DAW のループに写さない（A から再生だけ）。

### プレビューの ▶ で Cubase を鳴らす（オーナー要望 2026-11-30）

- Cubase 16 の MMC は設定（トランスポート > 外部同期 > マシンコントロール、入力 loopMIDI）しても反応しなかった。⇒ MIDI Remote のスクリプト（`cubaseBridge.ts` の `BRIDGE_SCRIPT`、
  `Documents\Steinberg\Cubase\MIDI Remote\Driver Scripts\Local\Suonatore\Bridge`）。仮想ポート（loopMIDI）の CC 20／21／22（チャンネル 16）で再生・停止・サイクル、
  SysEx `F0 7D 53 <1 カーソル|2 左|3 右> 00 <時刻> F7` で `setTime`。時刻は上段の表示の書式「小節. 拍. 16 分. ティック」（`barsBeats`）。Lab p1426/cubase-mmc で
  4 つとも効いた（再生・停止・5 小節目へ・3〜4 小節のサイクル）。
- ポートは専用の「Suonatore」（2026-11-30、オーナーの依頼：「loopMIDI」を名前に含むポートなら何でもつながり、ほかの用途の MIDI も届いた）。
  ユーザーが loopMIDI で作る。設定 `suonatore.cubase.midiPort` で変えられ、スクリプトもその名前で書き直す（`bridgeScript(port)`）。
  無ければ一度だけ作り方を出し、以後のメッセージごとに開き直す（作ったあと VS Code を開き直さなくてよい）。
- 送り手は `midiOut.ts`（PowerShell の常駐＝winmm）。A-B を 1 回だけ＝聞こえる位置（位置 − lead）が B に来たら Suonatore が停止を送る。一時停止は無い＝停止し、聞こえていた位置を
  覚える（`pausedAt`）／もう一度でカーソルをそこへ置いて再生（Cubase は停止で開始位置へ戻ることがある：2026-11-30、先頭から鳴った）。スクリプトは Cubase のフォルダがある Documents（OneDrive 含む）に置く・書き換えたら Cubase の次の起動で効く。
