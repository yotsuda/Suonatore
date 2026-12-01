# Suonatore Host — DAW なしで VST の音源を鳴らす（試作の設計）

2026-12-01 着手。オーナーとの会話:「Lily# で楽譜を書き始めたら、Lily# だけでさまざまな音源を鳴らせる方が恐らくずっと使いやすい。
楽曲が完成してから、細かい調整を Cubase で行うこともできる。問題は Lily# 単体で簡単に VST 音源を鳴らせるかどうかだ」→ 試作で確かめる
（オーナー「進めて」）。

- 2026-11-28 の決定「**Lily# の中に**プラグインのホストは作らない」（Lily# `mix-engine-design.md` §0）は崩さない: ホストは Lily# でなく
  Suonatore（別の拡張）に置く＝Lily# は小さく、ネイティブのバイナリも持たないまま。ホストを製品にするかは試作の結果でオーナーが決める。
- DAW との連携（ここまでの Suonatore）は残す。ホストはつながる DAW がもう 1 つ増えた形にする。

## 1. 形

```
 VS Code                                         suonatore-host.exe（別プロセス・Windows）
 ┌──────────────────────────┐   stdin/stdout    ┌───────────────────────────────────────────────┐
 │ Lily#  ── プレビューの ▶ │   JSON の行        │ 主スレッド: Win32 のメッセージループ・音源の窓 │
 │   │ setDawPlayer         │◀────────────────▶│ 音声スレッド: WASAPI（共有モード）            │
 │ Suonatore 拡張           │                   │  パートごと: Suonatore.vst3 ─MIDI─▶ 音源 VST3 │
 │   ・session（TCP）◀──────┼──── TCP ──────────┤   （音源なし: Suonatore 自身のサウンドフォント）│
 └──────────────────────────┘                   └───────────────────────────────────────────────┘
```

- **ホストは小さな DAW**: パートごとに **Suonatore.vst3 そのもの**を挿し、その MIDI を音源へ渡す。Suonatore のプラグインは自分で
  session につなぎ、写しを受け、位置（`transport`）を返す＝楽譜が付いて来る・直した音が次の音から鳴る・歌声のトラック・サウンドフォント・
  ログは、今のプラグインのまま働く。ホストの仕事は、トランスポート（楽譜のテンポの地図で四分音符を進める）・MIDI の受け渡し・ミックス・
  音声デバイス・音源の窓・音源の状態の保存だけ。
- **プレビューの ▶**: 拡張がホストを `setDawPlayer` に登録する（名前 `Suonatore`）。play／loop／pause／stop は stdin の命令。
- **音源のないパート**は Suonatore のサウンドフォントで鳴る（`sound` オン）。音源を選んだパートは `sound` オフにして音源の音を混ぜる。
- **ミュート**: score に無いパート・`mix` で `off` のパート（`LinkPart.Muted`）は鳴らさない（DAW なら DAW のミュート）。
- 音源へのチャンネルはすべて 1（0）に揃える（音源 1 つに 1 パート。HALion Sonic のスロット 1 は 1 チャンネル）。ペダル（CC64）は音源の
  `IMidiMapping` で引いたパラメーターへ（VST3 は CC を事象で受けない）。
- 音源の画面で触ったつまみ（`performEdit`）は、次のブロックで処理側へ渡す（`ParameterChangeTransfer`）。

## 2. 置き場所

- 音源の割り当てと状態: `.lys` の隣の `<名前>.suonatore/`（`rig.json` と、各パートの `<パート>.component`・
  `<パート>.controller`＝音源の `getState` そのまま）。`rig.json`: `{ "suonatore": 1, "parts": { "<パート>": { "plugin": "<.vst3 の場所>", "uid": "<クラス>", "name": "<名前>" } } }`。
  ⚠️ **試作の仮の形**。製品にするなら `.lys` に書く形（`part lead { instrument "HALion Sonic" }` など）を Lily# の文法として決める。
- ホスト: `plugin/host/`（C++、`suonatore-host` ターゲット）。VST3 SDK の hosting（`sdk_hosting`＝MIT）。音声は WASAPI を直に（ライブラリなし）。

## 3. 命令（stdin・1 行に JSON 1 つ）と答え（stdout）

| 命令 | 中身 |
|---|---|
| `open` | `lys`・`score`・`rig`（フォルダ）・`parts`: `[{ name, muted }]`・`tempo`: `[[q, bpm]]`・`meters`: `[[q, num, den]]`・`end` |
| `song` | テンポの地図・終わり・パートの一覧が変わったとき（`open` と同じ形、`lys` と `rig` なし） |
| `play` | `q`・`to`（null: 終わりまで）・`repeat`（`to` までを繰り返す） |
| `loop` | 位置はそのまま、`to` と `repeat` だけ変える |
| `pause`・`stop` | 一時停止（もう一度 `pause` で続き）・停止 |
| `assign` | `part`・`plugin`（null: 外す）・`uid` → 読み込んで窓を開く |
| `edit` | `part` → 音源の窓を開く |
| `scan` | 入っている VST3 の音源の一覧 |
| `save` | 各音源の状態を `rig` に書く |
| `quit` | 状態を書いて終わる |

答え: `{"event":"ready",…}`・`{"event":"instruments","list":[…]}`・`{"event":"loaded","part","name","ms"}`・`{"event":"saved"}`・
`{"event":"error","message"}`・`{"event":"log","text"}`。

## 4. 確かめること（試作の合格の線）

1. HALion Sonic を読み込み、画面で音色を選べる
2. プレビューの ▶ で 2 パートが HALion Sonic で鳴り、光る音符が合う
3. `.lys` を直すと、次の音から変わる
4. 閉じて開き直すと、選んだ音色が戻る
5. 読み込みの時間・遅れ（WASAPI の遅れ＋ブロック）を測る

## 4.1 試作の結果（2026-12-01）

実装: `plugin/host/`（`main.cpp`＝命令と窓・`plug.cpp`＝VST3 を動かす・`engine.cpp`＝トラックとミックス・`wasapi.cpp`・`transport.h`＝網 `testTransport`）・
拡張 `src/host.ts`（網 `host.test.ts`）とコマンド 4 つ（`Suonatore: Play This Score with VST Instruments`・`Choose a Part's VST Instrument`・
`Show a Part's Instrument Window`・`Close the VST Instruments`、どれも Prototype）。パッケージに `plugin/suonatore-host.exe`。

Lab `sessions/p1426/suonatore-host`（`go.ps1`＝開発版の VS Code で通し・`bench.ts`＝VS Code なしで Suonatore の session とホストだけ）:

| | 確かめたこと | 結果 |
|---|---|---|
| 2 | プレビューの ▶（CDP で押す）| ツールチップ「Play in Suonatore」。0.15 秒で追従が始まり、6 秒で四分音符 12 個（120 bpm どおり）・9 か所が光る。プレビュー自身は鳴らさない |
| 2 | VST の音源で鳴る | Omnivocal を旋律に: −18 dB。音源のないパートはサウンドフォントで鳴る（`bench.ts`、sf3 は読み込みに約 3 秒） |
| 3 | 直すと次から変わる | 旋律の A を休符に → 次の再生の最初の 3 秒は無音 |
| 4 | 開き直すと戻る | 閉じて状態を `book.suonatore/` に書く → 開き直すと Omnivocal のまま鳴る |
| 5 | 時間 | 起動とトラック 3 つ 1.3 秒（開き直し 2.2 秒）・音源を探す 0.6 秒（3 つ）・Omnivocal 0.1 秒・HALion Sonic 0.1〜0.3 秒（まっさらの Init）。遅れ: WASAPI 22 ms＋ブロック 5.3 ms |
| 1 | HALion Sonic の画面 | 窓は開く。**まっさらの状態ではスロットが空＝無音**（画面でプログラムを選んで鳴る）。**初めて窓を開くと約 15 秒かかり、その間ホストは命令を待たせる**。選ぶ操作と鳴り方はオーナーの確かめ待ち |

わかったこと・直したこと:
- 休符だけのパートは Lily# の song に入らない → パートが消えたとき、トラックを捨てると音源（窓で選んだ音色）まで消えた ⇒ 消えたパートは
  **ミュートにして残す**。
- 画面の倍率: ホストは DPI を自分で扱い（Per-Monitor v2）、音源に倍率を伝えてから大きさを訊く（`IPlugViewContentScaleSupport`）。見た目は
  まだ確かめていない。
- 終わるときにモジュールを閉じないと、音源の DLL が落ちてプロセスが 0xC0000005 で終わった ⇒ 終わる前に全部閉じる。

## 5. まだ決めないこと

- `.lys` での書き方・音源の窓を VS Code から開く UI（試作はコマンド）・MP4／WAV の書き出し（オフラインで描く）・内蔵のリバーブと `mix` の
  音量・パン（試作は 0 dB・中央）・macOS／Linux・音源を複数パートで共有する（マルチティンバー）。
