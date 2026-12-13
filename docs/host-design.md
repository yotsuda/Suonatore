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
  **その score のプレビューが開いていれば、プレビューのミキサーどおり**（Lily# の依頼 1、2026-12-02。`docs/repro/REQUESTS.md`）:
  Lily# の `heard()` の線（オンオフ・dB・パン・score の線）を `song.Mix` の代わりにトラックへ渡し（`songMessage(song, heard)`、
  score の線がオフなら全トラックをミュート）、`InstrumentsWithVoices` のパートは声が届いても楽器から `Sung` の音符を外さない
  （`hub.ts`、自前のプレーヤーのトラックだけ）。`onDidChangeHeard` で鳴っている間にも送り直す。プレーヤーは `followsPreviewMixer: true`。
  DAW のトラックは `heard` を使わない（DAW のミキサーが主）。ただし音色を選んだときの `audition` はミュートを越えて聞こえる（鳴っている間とその後 1.5 秒・score の再生中は除く。
  `Track::auditionRing`）。2026-12-01、`score { staff vn }` の横の `part kit` で Groove Agent SE の試聴が無音だった（音源は鳴っていた、
  トラックがミュートで混ぜていなかった。Lab `ga-audition/ga.ts`）。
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
| `assign` | `part`・`plugin`（null: 外す）・`uid`・`sound`（テキストの値）・`preset`（ファイル）か `presetName`（名前）・`show` |
| `presets`・`savePreset`・`audition` | パートの音源の保存した音色の一覧／今の音を `name` の音色として保存／`key` を `ms` だけ鳴らす（§4.2） |
| `level`・`programs` | 各パートの最大音量（網）／音源が出す Program List（調べる用） |
| `edit` | `part` → 音源の窓を開く |
| `scan` | 入っている VST3 の音源の一覧 |
| `save` | 各音源の状態を `rig` に書く |
| `quit` | 状態を書いて終わる |

答え: `{"event":"ready",…}`・`{"event":"instruments","list":[…]}`・`{"event":"loaded","part","name","ms"}`・`{"event":"saved"}`・
`{"event":"error","message"}`・`{"event":"log","text"}`・`presets`・`presetSaved`・`level`（`loaded` に `kept`・`restored`・`problem`）。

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

## 4.2 音色は `.lys` に書く（2026-12-01）

オーナー「選ぶ操作は、これでも使える水準。lys テキスト上で VST 画面を呼び出したり、画面を呼び出すことなく ctrl+shift+up/dn で音色を
選択できるともっと良い」→ 書き方はオーナーが選んだ: **`sound "音源/音色"`**（パートの見出し。初めの案の `"音源: 音色"` から、歌唱の
`singer "neutrino/MERROW"` と揃えて `/` に＝オーナー）。Lily# 側は Lily# の `docs/daw-link-design.md` §4 の末尾。

- **テキストが元**: ホストを開くとき・song が変わったとき、各パートの `sound` をホストに渡す（変わったものだけ・`instruments.ts`
  `applySounds`）。音源は名前で探す（音源の一覧から）。音色はその音源の `.vstpreset` から名前で（ホストの `presetsOf`: Documents・
  AppData・ProgramData の `VST3 Presets` の下を見出しのクラスで選ぶ）。同じ音源のまま音色だけ替わるときはプラグインを読み直さない。
- **rig は「その音色のまま窓で触った状態」**: `rig.json` の各パートに `sound`。開き直したとき、テキストの `sound` が rig のと同じなら rig の
  状態（窓で触ったまま）を、違えば音色のプリセットを読む。
- **Ctrl+Shift+Up / Down**: Lily# が `sound` の上だと Suonatore に訊く（`setSoundStepper`）→ その音源の保存した音色を名前順に、Up で前へ・
  PageUp / PageDown で 8 つ。読み込んで、パートの真ん中の音を 0.7 秒鳴らす（ホストの `audition`）。テキストも書き換わる。
  **回すのはパートの系統の音色だけ**（オーナーの依頼 2026-12-04「midiInstrument が bass なら bass の音だけ」）: パートの GM の番号
  （Lily# の `LinkPart.Program`＝midiInstrument、無ければ instrument の）→ GM の系統（`soundFamilies.ts` の `programFamily`: 8 つずつ、
  弦の合奏は弦・合唱は別・リードとパイプは木管）。音色の系統は自分の GM の番号 → MediaBay の Category → 名前の順に読む
  （オーナーの HALion Sonic 1,481 個で分からないのは Init Trip の 1 つ・ベース 155・ギター 102）。分からない音色は残す。その系統が
  1 つもない音源は全部を回し、そう知らせる。ドラムのパートはキットだけ（前から）。読んだ系統はディスクに（`sound-families.json`）。
  E2E（Lab `sessions/p1432/sound-step`）: bass は [GM 034]→…→[GM 040] Synth Bass 2、gtr は [GM 032] の次が Above The Rim。
  補完も同じ音色だけ（同日の依頼。`soundChoices` の `family`）: bass で 156（ベース 155＋分からない 1）・19 ms、gtr で 103・6 ms。
- **送りキーはテキストをすぐ動かす**（オーナーの依頼 2026-12-01「VST が起動するまで動かない。音を待たず、エディタ上はすぐ動くように」）:
  次の音色はディスクの `.vstpreset` から決める（`soundsOnDisk.ts`: Documents＝レジストリの本当の場所・ここは OneDrive／AppData／
  ProgramData の `VST3 Presets\<会社>\<音源の名前>\` の下、ホストと同じ順）→ すぐ答えてテキストが動き、音は後ろで追う（ホストを起こし、
  読み、鳴らす）。続けて押したら最後の音色だけ読む。保存したら一覧を読み直す。E2E（Lab `go-fast.ps1`）: ホストが無い状態で 37〜46 ms で
  テキストが動き、約 1.1 秒で音が追いつく。続けて 3 回は 5・9・16 ms、最後の音色が読まれる。
- **送りキーの試し弾きは楽器に沿う**（オーナーの依頼 2026-12-01「bass なら低い音、歪みギターならパワーコード、クリーンならコード。
  sound font ではある程度実装済み」＝Lily# の `NoteStepper.Values.cs` `InstrumentVoice`）: 音色が自分で言う属性（MediaBay: `Category`
  Bass・Piano・Keyboard・Synth Comp・Drum&Perc…／`SubCategory`／`MusicalCharacter` …|Distorted|…／`MusicalGmSound` 1 から）を
  状態から読み（`soundOfState().attributes`・`.vstpreset` は `presetComponent` で Comp の塊）、無ければ名前の語で種類を決める
  （`audition.ts` `soundKind`）。鳴らす音（`auditionNotes`）: ベース＝E1 A1 D2 G2 を 1 本ずつ（Lily# と同じ）・歪みギター＝E5（E2 B2 E3）・
  クリーンのギター＝E のオープンコードをかき鳴らす・ヴァイオリン／ヴィオラ／チェロ＝開放弦（Lily# と同じ）・鍵盤＝C3 と C4 E4 G4・
  弦／パッド／合唱／金管＝三和音・ドラム＝キック・ハイハット・スネアの 1 小節・他＝1 音（GM の音域、無ければパートの真ん中）。ホストの
  `audition` は `notes: [[鍵, 何 ms 後, 長さ ms]]` の並び（`Track::audition`・音源へ渡す事象は順に並べ直す）。実測（Lab `audition.ts`・
  オーナーの音色 7 つ）: どれも種類どおりに鳴る。⚠️ HALion Sonic を立ち上げて最初の音色はまだ鳴らないことがある（読み込み待ち）。
  ⚠️ **1 本ずつ鳴らす音は、次の音の 40 ms 前に離す**（オーナーの報告「Synth Bass 2 の 4 つの音が等間隔で鳴らない」）: ホストの `trace`
  （パートの出力をブロックごとに・Lab `onsets.ts`）で測ると、音源に渡した時刻は 0・320・640・960 ms ちょうど。だが前の音を離すのと同時に
  次を渡すと、単音のシンセベースはレガートとして弾き直さず、3・4 音目に頭が無かった。40 ms 空けると 4 音とも渡した時刻に立ち上がる。
  ⚠️ **それでも直らなかった（オーナー「改善していない」）**: 上の測り方は音色を読んでから 3 秒待っていた。送りキーと同じく読んですぐ鳴らす
  と（Lab `stepped.ts`: ブロックごとの時計の時刻も記録）、渡す時刻も処理の時刻も等間隔なのに、**読んだ直後の 1 音目だけ 165〜190 ms 遅れて
  鳴る**＝聞こえる間隔が 150・320・320 ms。HALion Sonic が読んだ音色の支度を終えるまで鳴らない。⇒ 読んだ直後の試し弾きは 300 ms 後から
  （`AFTER_LOAD_MS`）: 4 音とも渡した時刻に鳴る（0〜5 ms。Acid Junkies の 1・2 音目の 27〜37 ms は音色そのものの立ち上がり）。
- **Save Sound**: 窓で選んだ音を名前を付けて `.vstpreset` に（`Documents\VST3 Presets\<会社>\<音源>\`＝VST3 の決まり・Cubase と REAPER も
  一覧に出す）。見出しが `sound "音源/その名前"` になる。HALion Sonic は自分の音色を VST3 の一覧（Program List）に出さず、`VST3 Presets`
  にも置かない（調べた: Program List は空・スロットごとの Program Change だけ）＝**窓で選んで Save Sound した音色を送りキーで回す**形。
- **CodeLens**（パートの見出しの上）: `sound` があれば「Show 音源」（窓を開く・ホストが無ければ起こす）と「Change…」（別の音源・
  「Lily#'s sound font」で `sound` を消す・今の音源を選ぶと音色はそのまま窓を開く＝オーナーの報告 2026-12-01「一度 HALion を選ぶと違う
  音源を選べない、行を手で消すしかない」）、無ければ「VST Instrument…」（選ぶと見出しに `sound "音源"` を書く・ホストはそこで起きる。
  初めはホストが動いている間だけ出していたが、Reload Window の後に入口ごと消えた＝オーナーの報告 2026-12-01 → いつも出す）。
  「Save Sound…」は**状態から音色名を読めない音源のときだけ**（オーナーと決めた 2026-12-01）: 読めるか（`stateNamesSounds`＝状態に
  `programs` がある・Init でも分かる）は音源を初めて読んだときに状態を訊いて覚える（globalState `soundNamesReadable`）。読める音源で
  音色をいじって別の名前で残すのはパレットの「Save the Part's Sound As…」。
- **ドラムの音源はドラムのパートに**（オーナーの報告 2026-12-01「Groove Agent SE の音を選ぶと鳴らない。clef が percussion のパートに限り
  出すべき」）: 測ると Brush Kit CD はキーの 35〜57 で −6〜−15 dB、60 で −36 dB、67 で −65 dB、72 で無音（Lab `keys.ts`）＝旋律は聞こえない。
  音源の VST3 の分類（`categories`: Groove Agent SE は `Instrument|Drum`・HALion Sonic は `Instrument|Synth|Sampler`）で、ドラムのパート
  （`isDrumPart`: チャンネル 10、または音符がみな 10＝Lily# の `clef percussion` のパートはどちらも 10）にはドラムの音源を先に、他のパート
  には出さない（`instrumentsFor`）。手で書いたときは一度だけ知らせる。E2E（Lab `go-drums.ps1`）: キットで −7.6 dB、旋律で無音。
- **和音の行も見出しを持つ**（Lily# の依頼 12、2026-12-03・オーナーの決定「chords {} の中にも sound を書けるようにする」）: `chords NAME { … }`
  の先頭（和音記号より前）に `sound` を書ける＝その行のトラック `NAME (chords)` のパートの見出しとして読む（`sounds.ts` `partHeaders`）。
  行のブロックはいくつもあり得るので、1 行に見出しは 1 つ: `sound` を書いた最初のブロック、無ければ最初のブロック（Lily# も最初の値を取る）。
  書くときはブロックの頭、`{` の後ろ（パートの見出しのように `}` の前だと和音記号の後ろになる）。読み込み・鳴らすこと・ミキサーの行・試聴は
  パートと同じ（`LinkSong` のその行の `Sound` に値が入る・名前で引くだけ）。
- E2E（Lab `go-sound.ps1`）: テキストの `sound "Omnivocal"` で起動時に鳴る・Save Sound を 2 回（見出しが後の名前に）・Lily# の Up で前の音色へ
  （テキストとホストの両方）・端で止まる・Down で戻る・音源を外すと `sound` が消える。最初の E2E（`go.ps1`）も選んだ音源が見出しに書かれ、
  開き直すとそこから戻る。⚠️ この PC の Documents は OneDrive（`C:\Users\…\OneDrive\Documents\VST3 Presets`）。Cubase が作った空の
  フォルダーがある＝テストの後片付けはファイルだけ。

## 4.3 窓で選んだ音色の名前をテキストへ（2026-12-01）

オーナー「VST の固有の窓で音色を選んだら、それをどのように lys に反映するの？」「正しい音色の名前を書く方法はないの？」

- VST3 には「今の音色の名前」を訊く決まった道が無い。HALion Sonic は Program List が空、Program Change のパラメーターの表示は数字だけ。
- **状態の中にある**: HALion Sonic の component の状態は、16 バイトの頭のあと zlib（ほどくと約 1.2 MB の木）。オーナーが窓で選んだ状態
  （bench）に、`name` / `[GM 001] Acoustic Grand Piano` と、元のプリセット
  `vstsound:\\982796EF…\VST3 Presets\Steinberg Media Technologies\HALion Sonic\Program\[GM 001] Acoustic Grand Piano.vstpreset`、
  ライブラリ `HALion Sonic SE Factory Library` があった（まっさらのは `name` が `Init` だけ）。controller の状態には名前が無い。
- **窓を閉じると**: ホストが状態を保存して `editorClosed`（状態のファイル）→ 拡張が名前を読み（`stateName.ts`: `\Program\NAME.vstpreset`、
  無ければ `programs` の下の最初の `name`）、テキストの音色と違えば、その名前で `.vstpreset` に保存して見出しを
  `sound "HALion Sonic/[GM 001] Acoustic Grand Piano"` に（送りキーで回せるのは「一度選んだ音色」になる）。名前が読めない音源で、見出しが
  音色を言っていなければ「Save Sound…」を通知で訊く。⚠️ Steinberg の非公開の形＝版で変わりうる。他社の音源は別に読む必要がある。
- E2E（Lab `go-window.ps1`: オーナーの状態を rig に置いて開き、窓を開いて閉じる）: 見出しが上の名前になり、`.vstpreset` ができる。
  ⚠️ **HALion Sonic は初めてサンプルを読むとき数秒鳴らない**（1 回目の E2E は再生の 2.5 秒が無音、2 回目は −16 dB）。窓は初回約 15 秒、
  2 回目から約 1 秒。
- 逆（窓を開かずに、保存していないメーカーの音色を送りキーで回す）は**できない**と分かった（2026-12-01・オーナー「一度保存した音色で
  ないと選べないの？」）: ⑴ Program List は空。⑵ 「S1 Program Change」（id 4）を 0・40・72 と送っても音色は変わらない（Lab
  `progchange.ts`: 状態の名前は Acoustic Grand Piano のまま）。⑶ 音色の入れ物 `C:\ProgramData\Steinberg\Content\…\*.vstsound` は
  頭に `SyncrosoftContentHeader`＝Steinberg のコピー保護の形 → **開けない・開かない**（解読はしない）。状態の音色は層やゾーンまで丸ごと
  入っている（1.3 MB）ので、パスだけ書き換えても読み直さないと見込む。⇒ 回せるのは「窓で一度選んだ音色」（閉じるたびに保存）。
  Program List を出す他社の音源なら、保存なしでその一覧を回せる（未実装）。
- **窓で聴いた音色は全部残す（オーナーの決定 2026-12-01・案 A）**: 窓を開いている間、ホストが 2 秒おきに状態を見て（`Editor::TickMs`・
  ハッシュで比べる）、変われば `<パート>.heard` に書いて `stateChanged` → 拡張が名前を読み、その名前の音色がまだどこにも無ければ
  `savePreset heard` で **`…\VST3 Presets\<会社>\<音源>\Heard\`** に保存（テキストはそのまま）。窓を閉じた音色は上の階に保存し、Heard の
  同じ名前のものは消す。送りキーは上の階も Heard も回す。
- **読み方の直し（オーナーの報告 2026-12-01「音色を選ばずに閉じると sound "HALion Sonic/attributes" が出て鳴らない」）**: Init の
  最初のプログラムは `name` の値が空で、次の鍵 `attributes` がすぐ続き、`Category` が `Empty`。前の読み方は `programs` の後の最初の
  `name` の次の語を名前にしていた＝鍵を名前と取り違えた。いま（`soundOfState`）: 最初のプログラムのノードの `name` の値（1 文字の
  長さの印は飛ばす）、それが鍵か空か `Category Empty` なら「音色なし」＝窓を閉じても何もしない（訊きもしない）。実物で確かめた:
  Init・ピアノ・オーナーの `.vstpreset` 5 つ（HALion Sonic 3・Groove Agent SE 2）。誤って作られた `HALion Sonic\attributes.vstpreset`
  （中身は Init）は消した。E2E（Lab `go-window.ps1 -Run run-init.js`）: Init のまま開いて閉じる → 見出しもフォルダーもそのまま。保存先はいつも同じ（`.lys` の隣ではない＝オーナーと確かめた）。E2E（Lab
  `go-window.ps1 -Run run-heard.js`）: Init の窓を開いたままピアノを読む → Heard に入る → 閉じると見出しがその名前・ファイルは上の階へ。

## 4.4 歌うパートとミキサー（2026-12-01）

オーナー「sound と singer の両方を指定したパートは、どちらを鳴らすべき？」→ Claude の答え: 声（プレビューも DAW の準備も声が楽器の代わり）。
オーナー「良い。ミキサーの設定に沿うように鳴らさないといけない。既定では、singer を指定したトラックは singer の声を鳴らさないといけない」。

- Lily# の song に `LinkNote.Sung`（声が歌う音符）と `Mix`（スコアのミックスの線）を足した（Lily# `daw-link-design.md` §4）。
- ホスト（`songMessage`）: 歌う音符のあるパートに声のトラック `NAME (voice)`（Suonatore.vst3 が歌声の WAV を鳴らす＝DAW と同じ仕組み）。
  トラックごとに線の音量（dB）とパン（Lily# の mixCore と同じバランス）、オンオフ（楽器は `Muted`・声は `voice NAME off`）、スコアの線
  （`score`）を全体に。楽器を選んでいない声以外のトラックは今まで通りサウンドフォント。
- ハブ: 自前のプレーヤーの楽器のトラック（`OWN_HOST`）には、そのパートの声が届いてから、歌う音符を外して渡す。届くまでは全部（楽器が
  代わり）、声が無くなればまた全部。DAW のトラックには全部（DAW では準備が楽器のトラックをミュートし、DAW のミキサーが主）。
- E2E（Lab `go-voice.ps1`: Cantoria を開発版の道で読み、オーナーのエンジンの設定とサウンドフォント）: 声は約 6 秒で届く。歌う節 A＝楽器
  −82 dB（ほぼ無音）・声 −13.9 dB／歌詞の無い節 B＝楽器 −16.5 dB・声無し。ミックス `voice melody volume -12dB  bass off` で声 −26.8 dB・
  ベース無音。
- まだ: `voice NAME off` のとき楽器が代わりに歌う音符を鳴らすか（今は鳴らさない＝声の線を切れば無音）。歌い手が複数の行（`SungBy`）の
  機械に無い声の節。

## 4.5 他の楽譜ソフトとの比べ（2026-12-01・オーナーが渡した調べ `Notation-VST-Support-Report.md`）

- MuseScore 4・Dorico 6.2・Sibelius 2026.5 はみな VST3 の音源・エフェクトを鳴らせる＝**VST3 を鳴らせること自体は差にならない**。
- 差になりうるのは: 音色の選択がテキストにあり（`sound "音源/音色"`）、送りキーで回して聴ける／直した音がすぐ鳴る／歌声がミキサーの
  一部／同じ `.lys` を DAW にも渡せる。報告の段取りの P0〜P1（検出・音源の窓・複数パート・音量とパン・状態の保存と復元）はここまでで
  ほぼ済み（エフェクトの差し込みは無い）。
- **次に効くのは P2＝奏法と強弱の対応表**（Dorico の Expression Maps・Sibelius の Sound Set／Sound ID・Lily# の設計の L5）: 楽譜の意味
  （スタッカート・ピチカート・強弱・クレッシェンド）と、音源ごとの操作（キースイッチ・CC・Program Change）を分ける。報告の示す形と同じく
  「音源・プリセットごとの対応表」をテキストで持ち、補完・検証・試聴で扱う（GUI の表は作らない）。音色の属性（MediaBay の Category
  など・§4.2 で読めた）を既定の対応の手がかりにできる。ドラムは GM の鍵（Lily# のドラムの名前）に合わない キット用の対応表が要る。
- Cubase の Expression Map（`.expressionmap`）を取り込めれば HALion 向けの表を作らずに済むかと探したが、この PC にはファイルとして
  無かった（Cubase の付属は `.vstsound` の中か）。
- 報告の `.lys` の案（`instrument X { vst: … profile: … volume: … pan: … }` のブロック）は採らない: 音色は `sound`、音量・パンは Lily# の
  既存の `mix` の行、状態は rig と `.vstpreset`＝Lily# の文法の今の形のまま。
- 報告の検証の案（同じ短い曲で、編集から試聴までの時間・音源の入れ替えの手間・復元の正確さを測る）は、ホストの `trace` と Lab の
  道具で測れる。

## 4.6 付属の音色を窓なしで選べるか（2026-12-01 の調べと実験）

オーナー「いちどは HALion の画面で音を鳴らさないと、楽譜上でその音色を選択できないのがかなり不便」→ 調べた。

- **名前は取れる**: MediaBay のデータベース `%LOCALAPPDATA%\Steinberg\Steinberg MediaBay Server\mediabay3.db`（SQLite、表 `media`）に
  付属の音色が全部ある（HALion Sonic SE 1,535・Groove Agent SE 260）。列: `url`（`vstsound://<GUID>/VST3 Presets/…/Program/<名前>.vstpreset`）・
  `PlugInName`・`VST3UniqueID`（HALion Sonic は `5B6D6402…`）・`MusicalCategory`・`MusicalInstrument`・`MusicalCharacter`・`MusicalGmSound`・
  `MediaLibraryName`・`MediaRating`。
- **中身は読めない**: `.vstsound` はファイルごと Syncrosoft で暗号化（音色の `.vstpreset` も平文では無い）。
- **HALion の状態の形**（分かったこと・`scratchpad` の `tree.py`）: 16 バイトの頭（12 から 4 バイトが圧縮後の長さ）→ zlib → 木。項目＝
  [int32 鍵の長さ][鍵 NUL][uint16 型]: 8 文字列（[int32 長さ][文字 NUL BOM]）・1 int64・4 double・2 の後に uint16: 6 ノード（[int32 子の数]）・
  7 塊（[int32 長さ]）・20 オブジェクト（[int32 クラス名の長さ][名前][8 バイト][int32 数][項目…]）・201 その配列。入れ子は**子の数**で数える
  （バイト数ではない）＝値の長さだけ直せば書き換えられる。`bank.programs` に 16 スロットの音色（中身ごと）、`slots` に各スロットの
  `FilePath` と音色の ID。
- **実験**（ホストで HALion Sonic に読ませ、保存し直した状態を見た）: ① 詰め直しただけ＝受け付ける。② 場所だけ別の音色＝場所は変わるが
  中身はそのまま。③ 名前も＝名前だけ変わる。④ 中身を空の音色の枠に入れ替え、場所だけ残す＝空のまま（場所からは読まない）。
  **HALion は状態の中身だけを使い、場所から読み直さない**。プログラムテーブル（プログラムチェンジで読む表）も状態・設定に無い。
- 結論: 付属の音色を名前だけで読ませる道は見つからない。HALion が自分で読む（窓で選ぶ）ほかない。

## 4.7 音色の取り込み（Keep Every Sound）の位置づけ（2026-12-01）

コマンド「Keep Every Sound of an Instrument」: オーナーが窓の一覧の最初の音色をクリックして Enter、あとはホストが「↓、0.25 秒後に
Enter」を窓に送り（`scanStep`・`PostMessage`）、読み込まれた音色を Heard に保存する。終わり＝↓ と Enter のあとも同じ名前（一番下では
同じ音色を読み直し、状態は ID が振り直されて変わる）。HALion Sonic で 1,386 個取れた（オーナー 2026-12-01「とても便利」）。

2026-12-02、Groove Agent SE で始まらなかった（オーナー「先頭の行でダブルクリックしたり Enter を押したけど、下＋Enter が始まらない」）:
最初の音色の読み込みを「状態が変わった」で待っていたが、同じキットの読み直しでは状態が変わらない。プラグインの窓は 1 つの HWND
なので「キーボードが窓にある」もクリックの印にならない。→ 開始はオーナーが言う: 知らせの **Start** を押す（`scanReady`: 今の状態を
1 つ目として取る。窓を離れるときのフォーカスを `WM_ACTIVATE` で覚える）。一歩ごとの答えは、状態が 0.7 秒落ち着いてから
（`SettleMs`: 一覧の選択を状態に持つ音源は ↓ で状態が変わり、読み込み前に「同じ名前」で終わっていた、と見た手当て）。
止まった理由（キーで進まない・一覧の終わり・キャンセル）をログと知らせに出す。
続けて試すと「同じ名前のまま」（キーが読み込みを起こさない）。手で ↓ と Enter を押せば読み込む（オーナー回答）→ キーは PostMessage でなく SendInput（キーボードと同じ）で打つ。SendInput は前面の窓へ行くので、打つ前に毎回その窓が前面か確かめ、違えば打たずに 
otInFront を返し、拡張は「窓（タイトルバー）をクリックすると続く」と待つ。窓が前面に戻るとき（WM_ACTIVATE）キーボードをクリックされた一覧へ戻す。
続き（同日）: タイトルバー・Alt+Tab・タスクバーで前面に戻すと、キーは窓には行くが Groove Agent SE の一覧が受けない。一覧の行をクリックすれば受ける（ログの keysTo: フォーカスは同じ子窓）→ 知らせは「一覧の今の行をクリック」。それで動いたが 30 個目で止まった: 「Brush Kit CD」の行が 2 つ並び（オーナー確認）、同じ名前＝一覧の終わりと見た。Groove Agent SE の状態の名前はキットの名前。→ 同じ名前が 4 回続いたら終わり（REPEATS_AT_END）。「No Worlds」が 2 つ並ぶ所では、2 つ目の状態がまったく同じで「状態が変わらない」で止まった → それも同じものの繰り返しとして数え、1 歩の待ちは 5 秒（キットの読み込みは 0.1〜1.2 秒）。同じ名前の 2 つ目は「取り込み済み」になり、別には残らない（名前で保存するため）。

- **していないこと**: サンプルの取り出し・暗号の解除・HALion の中身の書き換え。保存するのは音色の設定（`.vstpreset`）で、音は
  暗号化された `.vstsound` に残る＝HALion のライセンスなしでは鳴らない。利用者の PC の中に保存するだけ。**取り込んだ `.vstpreset`
  を他人に配ることはしない・させない**（付属の音色の設定データの配布になる）。
- **Steinberg の対処の可能性**（オーナーの懸念）: 今の `PostMessage` は人の操作と区別できる（前面でない窓へのキーを無視する、キー
  ボードの実際の状態を見る、で効かなくなる）。そうなったら `SendInput`（Windows の本物の入力・入力補助と同じ仕組み、取り込み中は
  窓を前面に）に替える。**それより先（HALion の中の解析など）には進まない**。HALion の更新で画面の操作が変わることのほうが起こりやすい。
- **本筋は取り込みではない**: 窓で聴いた音色の自動保存（§4.3）と送りキー・補完。取り込みが動かなくなってもそれは残る。
- VST3 の標準のプログラムの一覧に HALion が対応すれば自動操作は要らないが、返さないのは Steinberg の意図だろうから期待薄
  （オーナーの見方 2026-12-01）。

## 4.8 Lily# の試聴をパートの音源で（2026-12-02）

オーナー「lys テキストの音符をクリックするとその音が鳴るけど、sound 行を指定しているときは VST で鳴らせるかな」→ 鳴らす。
**ホストが起きているときだけ**（オーナーの選択「A」: 試聴でホストは起こさない）。

- **いつ起こすか**（Lily# オーナーの決定 2026-12-02、Lily# の知らせ 5。前の「起こすのは ▶ と音色の選択」を置き換える）: score で VST が
  使われていれば、**プレビューを開いた時点で**起こす（歌声のマイクがプレビューを開くとすぐ準備を始めるのと同じ）。Lily# がプレビューを描いて
  `wants(lys)` が true なら、そのプレビューで 1 回 `start(lys, progress)` を呼ぶ。ほかに起こすのは音色の選択と、手で閉じたあとの ▶。
  **準備中の ▶ は待たない**: プレビューはサウンドフォントで鳴らし始め、`setDawPlayer` が来た瞬間に自分の再生を止めて、その位置から
  `play(q, to, repeat)` を頼む＝途中の位置からの `play` が来る。
- **Lily# の入口**（Lily# の依頼 3、2026-12-02。`docs/repro/REQUESTS.md`）: Lily# の `setPlayerStarter` に `{ name: 'Suonatore', wants, start }`。
  `wants(lys)`＝その `.lys` のパートに `sound` がある（テキストだけ・すぐ答える）。`start(lys)`＝ホストを起こし、**音色を読み込み終えてから**
  `setDawPlayer`（そこでプレビューが鳴らし始める。先に渡すと、Groove Agent SE のキットの 7 秒の読み込み中に最初の音が来た）。
  起こしている最中に同じ `.lys` でもう一度頼まれたら、その起動を待つ。起こせなければ利用者向けの文で reject。
  `start(lys, progress)` の `progress({ done, total })`（Lily# の依頼 4）: 読み込む音色の数が分かった時点で `done: 0`、1 つ済むたびに
  （読めなかったものも）1 つ進める。サウンドフォントに戻すパートは数えない（`applySounds`）。
- **パートごとに準備ができ次第 VST に替わる**（Lily# の問い 7 とオーナーの選択、2026-12-02。答えは `docs/repro/lilysharp-reply-2026-12-02-per-part-switch.md`）:
  - `start` はホストが開いたらすぐ `setDawPlayer`、音色は裏で 1 つずつ読む（`Running.loads`）。読み込み前のパートは Suonatore のサウンドフォント。
  - `progress` にパートを足した: `{ done, total, part, state: 'loading' | 'ready' | 'failed' }`。
  - 再生中に音源が来たら、すぐには替えず**受け渡す**（`Track::handing`）: 音源にも同じノートを送るが聞かせず、サウンドフォントが鳴り続ける。
    音源の出力が −80 dB を超えたら（読み込み直後の HALion は 0.4〜0.5 秒鳴らない）、または再生で 5 秒たったら、止まったら、そのブロックから音源を聞かせ、
    サウンドフォントはオフにする。
  - **伸ばしている音はサウンドフォントのまま最後まで、次の音から VST**（オーナーの決定）: Suonatore の Sound をオフにしても、鳴っている音は
    鳴り終わるまで鳴らし、新しい音は受けない（`plugin.cpp` `draining`）。音源が裏で受けていた同じ音は受け渡しで離す（`handedOffs`）。
    ホストは音源のある トラックでは音源と Suonatore の両方を混ぜる（Suonatore は鳴り終われば無音。ホストは各ブロックの前に出力を 0 にする）。
  - 再生の命令（play・loop・pause・stop）は stdin を読むスレッドで即座に処理する（読み込みの後ろで待たない）。
  - 入れ替えのロックは、取れなければ少し待つ（前は 1 ブロック全トラックが抜けた）。
- **止めたら全部の音を離す**（Lily# の依頼 9、2026-12-02。オーナーの報告「再生を停止したら、VST の音が鳴りっぱなしになって止まらなくなってしまった」）:
  - play・pause・stop を受けたとき、または再生が自分で止まったとき、次のブロックで各音源が鳴らしている音（チャンネルごとに覚えている）を
    ノートオフで離し、サステインを上げる（`Engine::letGoAll`）。止まったときはさらに All Notes Off・All Sounds Off（CC 123・120）を送る。
    途中の位置からの play では送らない（パラメータの変化と同じ時刻のノートの順は決まっておらず、新しい音が切れうる）。
    Suonatore のサウンドフォントは、鳴らし終え中も含めて、プレーヤーが自分で全部離す（`Player::silence`）。
  - プラグインとのイベントの受け渡しの上限を 1024 にした（VST3 SDK の `EventList` は既定で 1 ブロック 50 件までで、超えた分は捨てられ、
    そこにノートオフがあればその音は鳴り続けた）。
  - 拡張のログの各行に時刻（ミリ秒まで）を付け、Lily# からの play・loop・pause・stop を `player: …` と出す。
- **起きてすぐサウンドフォントで鳴る**（Lily# の依頼 10、2026-12-02。オーナーの報告「VST を準備中に再生開始するとサウンドフォントの音で鳴るのが期待値だが、鳴らない」）:
  - 原因: Lily# Sound Font の MuseScore_General.sf3（38 MB）を読むのに 4 秒かかり、その間ホストのトラックのサウンドフォントは無音だった
    （ホストを起こすたびに、プラグインがハブからフォントを教わってから読む）。4 秒のうち 3 秒は、ほどいた音を並べる配列を 2 MB ずつ伸ばすたびに
    全体をコピーしていたため。残りの 1 秒は 1 コアでほどいていたため。
  - `third_party/tsf.h`（SUONATORE の手直し）: 圧縮された音を全コアで並べてほどき、配列は全体の大きさで 1 回だけ取る。4039 ms → 161 ms、
    最大のメモリ 455 MB → 307 MB（`suonatore-tests` の計測、24 コアの PC）。
  - 確かめた: 再生中に別のパートへ HALion を冷えた状態で読み込ませても（6.5 秒）、オーディオのスレッドは止まらない（ブロックの間隔は最長 11 ms）。
  - ログ: 音色の読み込みの始まり（`host: vn — loading …`）と、再生中に渡したパートには「答えるまでサウンドフォント」を出す。
- **録音のある譜面は録音の小節の上で鳴らし、録音も鳴らす**（Lily# の依頼 11、2026-12-03。オーナーの報告「`04 カブトムシ.lys` で、ミキサーで Audio を
  オンにしても Audio が鳴らない」、オーナーの決定「Suonatore が録音に合わせて鳴らす」）:
  - Lily# の `recording(lys, { score })` が `{ File, On, Gain, Volume, Pan, Bars }` を返す間、ホストのテンポを `Bars` から作る（`host.ts`
    `recordingTiming`）。小節線と小節線の間を直線で結ぶ＝その小節の中は一定のテンポなので、小節ごとの四分音符の数を秒で割ればテンポになる。
    最初の小節より前・最後の小節より後は、その小節のテンポのまま。ノートの Q はそのままで、ホストの再生位置もプラグインのテンポも
    録音の秒に合う。Lily# に返す位置も Q のまま（逆に移す必要がない）。
  - `shift`＝テンポの 0 の位置が録音の何秒目か。録音の秒＝テンポ上の秒＋`shift`。
  - 録音は専用のトラック `(recording)` で鳴らす。ハブがそのトラックの Suonatore に WAV を、`at: -shift` で渡す（声と同じ仕組み）。
    `On`・`Volume`（null は無音）・`Pan` がトラックのミュートと音量と位置になる。`File: null` のときはミュートし、テンポはそのまま。
  - 自前のプレーヤーの声は、録音込みの stems（`withoutRecording` を付けない＝録音の秒の上で来る）を頼み、`at` から `shift` を引く。
    DAW のトラックは今まで通り譜面のテンポで、声も録音なしで頼む。
  - 録音が変わると `onDidChangeHeard` で知らされるので、そのときにテンポと録音のトラックを送り直す。`shift`・テンポが変わったら、声も頼み直す。
  - `recording()` が undefined なら、今まで通り譜面のテンポ。
- **`sound` が 1 つも無くなったらプレーヤーを降りる**（同じ依頼）: 曲が変わったときに `sound` のあるパートが無ければ、ホストを閉じて
  `setDawPlayer(lys, undefined)`。プレビューが全部を鳴らす。また `sound` を書けば、次の ▶ で起きる。
- **試し弾きが一瞬で切れたら弾き直す**（オーナーの報告 2026-12-03「`60s Drawbars Organ` から送りキーで `80s Piano Layer` にすると、一瞬だけ
  発声してすぐ止まることがある」）:
  - 原因は HALion Sonic。音色を渡すと、サンプルを読み終える前から鳴らし始め（ホストの「答えた」の判定もそこで通る）、読み終えたところで
    鳴っている音を止める。`assign` の `loaded` は 80 ms で返るが、サンプルの読み込みは裏で続いている。
  - 再現（スクラッチの `flip.ps1`。ホストに直接、送りキーと同じ assign → すぐ audition を、1.2〜1.5 秒おきに繰り返す）: `[GM 003] Electric Grand
    Piano` が 0.76 から 120 ms で 0.005 になってそのまま無音、`60s Drawbars Organ` が 0.10 → 0.016 → 0.001、`[GM 041] Violin` が 0.48 から
    1 ブロックで 0。どれも 1.2 秒押さえている間のことで、離したときにオルガンの離鍵音だけ鳴った。同じ音色でも、読み終えていれば
    最初の 400 ms で 10 dB 以上は下がらない。冷えた音色を初めて読んだときに起きやすい（2 度目からは起きないことが多い）。
  - 手当て（`engine.cpp`、`Track::steady`）: 音を押さえる試し弾き（VS Code が `steady: true` を付ける。ドラムと鉄琴の類は付けない＝自分で
    すぐ減衰する）で、最初の音を押さえている間（最初の 400 ms まで）に出力が一番大きかったところから 30 dB 下がったら、切られたとみて
    離し、聞こえない打鍵からやり直す（2 回まで）。試聴: Violin は 2 回、Alto Sax は 1 回切られ、そのたびに弾き直して鳴った。減衰する音
    （Dulcimer・ギター・エレピ）では起きなかった。最初の短い音（40 ms 前後）は聞こえる。
  - もう 1 つの形は手当てしていない: 冷えた弦・合唱・チャーチオルガンは、読み込みが終わるまで「答え」が来ず、2.7 秒以上鳴らないことがある
    （聞こえない打鍵を繰り返して待っている。5 秒で諦めて鳴らす）。
- **音色を変えたら、そのパートの CC を送り直す**（オーナーの報告 2026-12-03「繰り返し再生すると、二回目に chords が Overdrive とは違う
  音で鳴ってしまう」）:
  - 原因: 対応表 `expression "HALion Sonic" { dynamics cc 11 … }` は音源名だけの表なので、chords を含む HALion のパートすべてにかかり、
    chords には CC11 = 63 が届いている。HALion は音色を読み直すと CC を戻す（CC11 は 127）。再生中に送りキーで音色を変えると、その周の
    終わりまでは 127 で鳴り、ループの戻りで Suonatore が CC を送り直す（状態の追いつき・`expression-design.md` §5）と 63 になる。
    −12 dB で、こもった音に聞こえる。
  - 再現（スクラッチの `loop.ps1`。ホストに直接、その .lys の chords だけを開き、ハブから曲をもらって 0〜8 拍をくり返し、2 秒目に
    `[GM 030] Overdrive Guitar` を渡す）: 渡した後のその周は 0.28〜0.35、2 周目からは 0.07〜0.09。
  - 手当て（`engine.cpp`、`Track::ccLast`）: ホストは Suonatore が音源に渡した CC の最後の値をチャンネルごとに覚えておき、`assign` の後は
    5 秒の間、ブロックごとにそれを送り直す。1 回だけでは効かなかった: 渡した直後に送った 63 は、HALion がサンプルを読み終えたところで
    また戻され、0.3 秒後の和音は 127 で鳴った。停止で上げたペダルは覚えから消す（新しい音色に踏んだままのペダルを送らない）。
    プログラムチェンジは送り直さない（読み直した音色がそのプログラム）。直した後: 渡した後のその周も 0.07〜0.09 で、2 周目からと同じ。
  - 試し弾きも、前に再生した CC の値で鳴る（再生したことのないパートは音色のままの値）。
  - 残ること: 音源名だけの表のキースイッチ `natural key C0`（MIDI 24）は、キースイッチの無い音色（Overdrive Guitar など）では低い音として
    鳴る（ループの頭で 0.3 ほど・約 0.2 秒）。表を音色名まで書く（`expression "HALion Sonic/…"`）か、chords に合う表を分ければ鳴らない。
- **MP4 にホストの音を入れる**（オーナーの報告 2026-12-03「mp4 への書き出しに VST の音が入らない」）: Lily# の MP4 は、そのファイルを
  鳴らしているプレーヤーが `capture` を持っていればその音で、無ければ Lily# のサウンドフォントで作る。Cubase・REAPER には `capture` が
  あった（Suonatore Capture）が、ホストのプレーヤーには無かった。
  - ホスト（`main.cpp` `record`・`recordState`・`recordCancel`、`Engine::recorder`）: 拍 0 から `to` まで再生し、出力（全トラックとマスターを
    通した後）をそのまま録る。Suonatore Capture の `Recorder` を使う（停止・途中からの再生・ジャンプで失敗、書きかけの WAV は消す）。
    ブロックを諦めた（ロックが取れない）ときも無音を録って時刻をずらさない。リングは 40 秒分で、VS Code が 0.2 秒ごとに `recordState` で
    聞くたびに抜いて WAV（32 bit float・ステレオ）に書く。
  - 拡張（`capture.ts` `recordHost`、`instruments.ts` の `setDawPlayer` の `capture`）: 音色の読み込みを待ってから、曲の終わり＋2 秒
    （`captureEnd`）まで録り、小節で進み具合を言う。失敗の言葉は DAW と同じ（`captureFailure`、名前は Suonatore）。キャンセルは `recordCancel`。
  - 実時間で鳴らしながら録る（DAW と同じ。スピーカーからも聞こえる）。プレビューのミキサーのとおりに鳴る（再生と同じ）。
  - 確かめた（スクラッチの `rec.ps1`。ホストに直接、その .lys の chords を Overdrive Guitar で 0〜8 拍）: 4.800 秒の WAV（予定どおり）で、
    音が入っていた。途中で Play を送ると `jumped` で失敗し、WAV は残らなかった。Lily# の書き出しから通しては、まだ試していない。
- **プレビューが出している score で鳴らす**（Lily# の依頼 6、2026-12-02。オーナーの報告「english の score で日本語を歌う問題が再発した」）:
  ホストは Lily# の `shownScore(lys)` の score で `song`・`heard` を頼み、`open` に渡す（`''` と `undefined` は最初の score＝null）。
  トラックの Suonatore はその score で hello するので、ハブの `song`・`renderStems({ score, voicesOnly })` もその score になる。
  `onDidChangeShownScore` で score が変わったら、ホストに `open` をもう一度送る。ホストは今あるトラックの Suonatore に新しい score の
  状態を渡し（音源のあるトラックはサウンドフォントをオフのまま）、hello し直させる。音源はそのまま。新しい score にしかないパートの
  トラックはそこで作り、無いパートのトラックはミュートで残す（`main.cpp` `open`）。

- Lily# 側: `lilysharp/auditionAt` の答えに音のパートとその `sound`。拡張の exports の `setAuditioner`（Lily# `link.ts` `Auditioner`）に
  試聴の 3 つの入口（カーソルが音符に乗る・打ち込む・送りキー）が先に訊き、`false` ならその場でサウンドフォント。
- ここ（`instruments.ts`）: `has(lys)`＝ホストがその `.lys` で起きている。`audition(lys, part, sound, notes)`＝そのパートに**テキストのその
  `sound` を渡し済み**（`applied`）なら、ホストの `audition` に Lily# の音（和音・ポロロン・1 本ずつは Lily# の `auditionNotes`）を送って
  `true`。ドラムのパートは聞こえない打音を弱く（`probeVelocity`）。ホストは打音で音源の答えを待ってから鳴らす＝読み込み済みならすぐ。
- 網: `host.test.ts`（ホストを起こさないこと）・Lily# の `auditionCore.test.ts`・`StepRequestTests.TheAudition_NamesThePartAndItsVst3Sound`。
- **カーソルが `sound "…"` に乗ると、その音色を鳴らす**（同日・オーナー「midiInstrument と sound にカーソルが移ったときは、その現在設定
  されている音を鳴らして」）: Lily# の `hearSound(lys, part, sound)`。条件は `audition` と同じ（ホストが起きていて、その音色を渡し済み）。
  鳴らし方は送りキーの試し弾きと同じ（`soundKind`・`auditionNotes`）だが、読み込み済みなので `AFTER_LOAD_MS` を待たない。だめなら何も鳴らさない
  （オーナー「ホストが起きていないときに midiInstrument の音が鳴るのは不自然」→「鳴らさない」）。
- まだ: オーナーの耳（遅れ・HALion の最初の音）。プレビューを開いていないときは今までどおり鳴らない（Lily# の試聴はプレビューが要る）。

## 4.9 パートの stem をオフラインで描く（2026-12-13）

オーナーの依頼（Hanamichi が中継）「Lily# の renderStems が `sound` のあるパートを VST の音で返せるように」。Lily# との口
（`setStemRenderer`）はまだ決まっていない（Lily# 0.20.0 の後）。ここはホストと、それを動かす拡張の関数まで。

- **ホスト** `suonatore-host <Suonatore.vst3> --offline`: サウンドカードを開かない（48 kHz、`ready` に `offline: true`）。読み込む
  プラグインには `kOffline` と言う（`Plug::processMode`、`ProcessSetup` と `ProcessData`）。命令は今までと同じ（open・assign・shift…）。
- **`render {dir, parts, tailS = 2, realtime}`**（`main.cpp` `render`）: 主スレッドでエンジンを回す（デバイスのスレッドは無い）。
  1. 各パートの Suonatore が VS Code のハブから音符をもらうまで待つ（Suonatore の状態の `snapshot` が入るまで、最大 20 秒）。
     もらえなければそのパートは `failed`（先に描くと無音の stem になる）。
  2. 各音源が答えるまで、試し弾きの探り（`Track::audition` の聞こえない打鍵）を実時間で鳴らす。Windows のメッセージも回す
     （HALion は読み込みを主スレッドのメッセージで終える）。キット（チャンネル 10）は 36・38・42、ほかは 48。最大 12 秒。
     そのあと全部離し、0.5 秒鳴らして余韻を消す。
  3. 拍 0 から曲の終わり＋`tailS` 秒（終わりのテンポで）まで、できるだけ速く回す。各パートのトラックが**自分の音だけ**を
     `dir/PART.wav`（32 bit float・ステレオ）に書く（`Track::stem`）。フェーダー・パン・ミュート・score の行・リミッターは
     かけない（Lily# の答え: パートの stem はシンセのまま、混ぜるのは使い手）。標本 0 が q 0。
  - 進み具合: `rendering` の `stage` が `waiting`・`warming`（パートごと）・`warmed`・`playing`（`q`／`of`、0.25 秒ごと）。
    終わり: `rendered {state: done|cancelled, files: {part: path}, failed: {part: 理由}, ms}`。`renderCancel`（読むスレッドで
    すぐ）でやめ、書きかけは消す。描いている間に来た命令は、描き終えてから処理する。
- **拡張**（`instruments.ts` `renderStemsWithHost`、試すための `suonatore._renderStems(lys, dir, score?, realtime?)`）:
  オフラインのホストを別に起こし、`sound` のあるパートだけのトラックで open（歌のトラックは作らない＝声を歌わせない）。
  音色は Play と同じに読む（オクターブの補正も）。rig は譜面の横のものを `dir/.rig` に写して使う（鳴っているホストの rig に書かない）。
- 確かめた（スクラッチの E2E。開発中の Lily# と Suonatore の VS Code、`Zunda-to-Metan-no-Jikoshokai.lys` の keys・gtr・bass・kit、
  HALion Sonic）: 4 本とも 110.752 秒（曲＋2 秒）。ホストの仕事は 5.6 秒（待ち・暖め込み、曲 108.8 秒＝約 20 倍速）、音色の読み込み
  込みで 13〜14 秒。同じものを実時間（`realtime`）で描いたものと 50 ms ごとの包絡を比べると、bass・gtr・kit は相関 1.000（0.9998）、
  keys は 0.983（6 dB 以上ずれる窓が 2,215 のうち 9、どちら向きもある。音色の揺れで、抜けた音は無い）。bass の高さは楽譜どおり
  （B♭1・F2・E♭2・G1＝Precision Flatwound に +1 オクターブがかかっている）。kit のピークは +1.3 dBFS（正規化しないので 0 dBFS を超えうる・float）。

## 5. まだ決めないこと

- `.lys` での書き方・音源の窓を VS Code から開く UI（試作はコマンド）・MP4 をオフラインで速く描く（stem は §4.9。MP4 は今は実時間で録る・§4.8）・内蔵のリバーブと `mix` の
  音量・パン（試作は 0 dB・中央）・macOS／Linux・音源を複数パートで共有する（マルチティンバー）。
