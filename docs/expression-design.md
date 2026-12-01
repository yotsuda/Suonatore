# Suonatore — 奏法と強弱の対応表（L5・設計メモ）

2026-12-01 着手。オーナー「進めて」（他の楽譜ソフトの調べ `host-design.md` §4.5 の後: 次に効くのは奏法と強弱の対応表）。
Lily# の設計の L5（`daw-link-design.md` §9「アーティキュレーション→キースイッチ・強弱の CC」）と同じもの。

## 1. ねらい

楽譜に書いた意味（スタッカート・スラー・トレモロ・p〜ff・クレッシェンド）を、音源ごとの操作（キースイッチの音・CC・ベロシティ）に変える。
意味と操作を分ける（Dorico の Expression Maps・Sibelius の Sound Set と同じ考え方）。表を編集する画面は作らず、テキストで持つ。
自前のプレーヤー（ホスト）でも DAW の Suonatore でも同じに効く。

## 2. 今あるもの（Lily#・2026-12-01 に読んだ）

- 奏法: `ArticulationRegistry.ByName`（staccato・accent・tenuto・marcato・staccatissimo・portato・harmonic・upBow/downBow・snapPizz・
  trill など）。区間: palmMute・letRing。トレモロ `c2:32`（`note.Tremolo`）。スラー `( )`。**pizz.・arco・con sord. は文字（`@text`）だけで
  意味を持たない**。`.mid` への効きは長さとベロシティだけ（`ApplyArticulationType`）。音符（`MidiNote`）は奏法の名前を持たない。
- 強弱: 段階（ppp 53 … fff 108）・`Strike`／`Standing`・クレッシェンドは音符ごとのベロシティに補間（`SwellInstruments`）。**時間で変わる
  強弱の曲線（CC1・CC11）は作っていない**（伸ばした音は膨らまない）。

## 3. 形

```
 Lily#  song() ──┬─ 音符ごとの奏法の名前（LinkNote.Arts: "staccato" "legato"（スラーの中）"tremolo" "palmMute" …）
                 └─ 強弱の曲線（LinkPart.Dynamics: [q, 0–127]、書いた段階とクレッシェンドの両端・その間は線で）
 Suonatore 拡張  ── パートの `sound` に合う対応表を選び、キースイッチの音と CC の点に変えて part に入れる（ハブ）
 Suonatore.vst3  ── 渡された音と CC を鳴らす。途中から鳴らすとき（再生の始め・シーク・ループ）は、その時点の奏法のキースイッチと
                    CC の値を送り直す（状態の追いつき）
```

- 変換は拡張で（音源の数だけ C++ に知識を持たせない）。DAW のトラックにも同じものが渡る。
- 対応表が無いパートは今まで通り（ベロシティだけ。CC は送らない＝GM の CC1 はビブラート、送ると音が変わる）。

## 4. 対応表のテキスト（オーナーと決めた 2026-12-01）

Lily# の文法として `.lys` に書く（オーナー: 案 1「専用の .map」と案 3「.lys の中」のメリデメを比べて、**`using` で入れられる方が良い**）。

```
using "halion-sonic.lys"           // 共通の表（下の「置き場所」）

expression "HALion Sonic/Solo Violin" {   // どの音色に（"HALion Sonic" だけなら、その音源のすべての音色）
  dynamics cc 11                   // 強弱の曲線を CC11 で（cc 1・velocity（既定））
  natural key 24                   // 他の記号が無いところ: キースイッチ＝MIDI の音 24
  staccato key 26
  legato key 25                    // スラーの中
  tremolo key 29
}
```

- **置き場所**: 曲に直接書いても、共通の `.lys` に書いて `using` で入れてもよい。同じ音色の表が両方にあれば**曲に直接書いた方が勝つ**。
  音色の名前まで合うものが音源だけのものより勝つ。
- **`using` のライブラリ（Lily# に実装済み・2026-12-01・コミット 269bb4986）**: `using "…"` はまずファイルの隣、無ければ
  `lilysharp.library.folders` の各フォルダー、最後に `Documents\Lily#\Library`（C の `#include "…"` と同じ順）。**パスは拡張子まで
  書く**（オーナーと検討 2026-12-01: 一度は省略を許したが外した。ファイルのパスは文字列で、何を指すかが見て分かる方がよい。引用符なしの
  `using halion-sonic` も検討して採らなかった＝Lily# では引用符なしの語は言語の中で宣言したもの、引用符の文字列は外のもの〔声・音源・
  ファイル〕という書き分けがあり、それを崩す）。打つ手間は補完で減らす（`using "` の中で隣とライブラリの `.lys` の一覧・
  `lilysharp/usingFiles`・コミット 87913a468）。`< >` の別の書き方も足さない。見つからないときの警告は探した場所を並べる。エディタで
  using のパスを Ctrl+クリック＝そのファイルをエクスプローラーで見せる（`lilysharp/usingTarget`・`usingLinks.ts`）。
- キースイッチは MIDI の番号で書く（C0／C1 の流儀の違いで取り違えない・調べの報告の勧め）。
- キースイッチの音は、その音符の少し前（1/64 拍）に短く鳴らす。同じ奏法が続く間は送らない。
- pizz.・arco・con sord. などの記号（`@pizz … @arco`）は**後で足す**（オーナー）。最初は今ある記号（staccato・スラー・トレモロ・palmMute
  など）だけ。

## 5. 段取り

| 段 | 中身 |
|---|---|
| E0 ✅ | Lily#: `using` のライブラリと Ctrl+クリック（上） |
| E1 ✅ | Lily# `dc655f922`: `expression "…" { }` の文法（読み・検証 LYS9212〜9214・色・補完・GRAMMAR §2.8）。song の `LinkPart.Expression`（その part の `sound` に合う表）・`LinkNote.Art`・`LinkPart.Dynamics` |
| E2 ✅ | Suonatore 拡張 `expression.ts`: part の伝言に `switches` [[q, key]] と `ccs` [[q, cc, value]] を足す（網 3） |
| E3 ✅ | Suonatore.vst3 `player.cpp`: キースイッチを短い音として、CC を鳴らす・途中からの再生で状態を送り直す（網 `testExpression`） |
| E4 ✅ | ホストで確かめた（2026-12-01・Lab `go-expr.ps1`／`run-expr.js`）: ホストの `trace` が音源に渡した事象も記録する（`traceGet` の `events`）。HALion Sonic に、キースイッチ（強さも）・CC11 の曲線・組み合わせの CC32 とチャンネル 2・`@tech` のプログラムチェンジが、表のとおりの場所に届いた。途中（`@tech` の中）からの再生では、プログラムと CC11 の値を頭で送り直した。キースイッチのある音色での聞こえ方はオーナー（Lily# のデプロイが要る） |

- **ホストのチャンネル**（E4 で直した）: ホストは part の音を全部音源の 1 番チャンネルにそろえていた＝表の `channel` が効かなかった。今は part 自身のチャンネルの音だけを 1 番に、表が移した音はそのチャンネルのまま渡す（song の伝言の各 part に `channel`）。CC とプログラムチェンジも、届いたチャンネルの割り当て（IMidiMapping をチャンネルごとに引く）で渡す。
- プログラムチェンジは VST3 の `kCtrlProgramChange` として音源のパラメーターに渡る（ホストはその段数で割る）。HALion がそれで音色を変えるかは確かめていない（届くところまで）。

### 実装で決めたこと（2026-12-01）

- **表を選ぶのは Lily#**（§3 の図では拡張だった）: part の `sound` を知っているのは Lily# なので、song に「その part の表」だけを載せる。
  音色の名前まで合うもの → 音源だけのもの、同じものが 2 つなら先に書いた方（`using` の中身は本の後ろに足されるので、本に書いた方が勝つ）。
- **音符の奏法は 1 つ**: 表にキースイッチがあるものから、書いた記号（スタッカートなど・書いた順）→ トレモロ → スラーの中なら legato →
  natural。表に無い記号は無いものとして扱う（例: 表に staccato が無ければ、スタッカートの音は natural＝長さとベロシティだけ今まで通り）。
- **トレモロ**: 表に tremolo があれば、.mid が刻む同じ音の連打を 1 つの長い音につなぐ（音源が自分で刻む）。無ければ今まで通り連打。
- **キースイッチの置き場所**: 音符の 1/64 拍前。ただし前の音符の打鍵より前には置かない（前の音に効いてしまうので）。和音は 1 つ目の奏法。
  同じ奏法が続く間は送らない。プラグインは短い音（1/64 拍）として鳴らす。同じ場所の音より先（伝言の中で前に並べる）。
- **強弱の曲線**: その音符の「立っている強さ」（ベロシティ − アクセント分）が変わるところに点（書いた段階・クレッシェンドの 1 音ごと）。
  CC は同じ場所の音より先に送る（打鍵が新しい値を聞く）。`dynamics velocity`（既定）なら CC は送らない。
- **状態の追いつき**: 再生の始め・シーク・ループの戻りで、その場所より前の最後のキースイッチと、各 CC の最後の値を、ブロックの頭で送り直す。
- 書き方の名前は記号の正式名（`@harmonic` は `flageolet` と同じ）。パームミュート・pizz. などは後で。

## 5.5 Cubase の `.expressionmap` の調べ（2026-12-01）

オーナー「`.expressionmap` を直接読めるのはとても良い」「ほかの VST にも使える汎用の仕組みに」→ 実物を調べた。
この PC には 1 つも無い（Cubase 16 も工場出荷の表を入れていない・VST Sound の束の中にも無い）。GitHub の公開の表 76 個で調べた
（alex-fortunato/Expression-Maps 13・tpoots/cubase-expression-maps 52・mvy/symseries-exprmap 11、BBC・VSL・Symphony Series など。
置き場所は scratchpad、**リポジトリには入れない**＝許諾が分からない。試験の材料は自分で書く）。

- **形**: XML。`<InstrumentMap>` の下に `slotvisuals`（奏法の一覧 `USlotVisuals`: 名前 `description`・`articulationtype` 0 属性
  〔1 音だけ〕／1 方向〔続く〕・`group` 0〜）と `slots`（`PSoundSlot`: どの奏法の組み合わせか `sv`、送るもの `PSlotMidiAction` の
  `midiMessages` の `POutputEvent` status/data1/data2・`channel`・`velocityFact`・`lengthFact`・`transpose`、名前 `name`）。どの音源にも
  縛られない（送る MIDI だけ）＝汎用。
- **新旧 2 つの版**: 旧（action version 600・72 個）と Cubase 15 の新（`fileVersion` 2・version 1500・4 個）。新は奏法に Dorico と同じ
  **標準の ID**（`techniqueID` `pt.staccato`・`pt.pizzicato`・`pt.tremolo`・`pt.detache`・`pt.trill`、自前は `pt.user.…`）、
  `offMidiMessages`（奏法を抜けるとき送る）・`preDelayMs`・`techniqueGroups`（グループの名前）を足した。旧の項目はそのまま。
- **数えたこと**: 送るものは 5,845 個**すべてキースイッチ**（status 144）。CC・プログラムチェンジの例はこの 76 個には無い（形式は
  持てる）。チャンネルを変える slot 84。**1 つの slot が複数のキースイッチ**を送るのは 1,478／2,050。**複数の奏法の組み合わせ**の slot が
  1,356／2,050（例: 奏法 × ビブラート × 弱音器をグループで重ねる）。velocityFact・lengthFact を変えた例は 0。
- **奏法の名前は自由な文字**: 多い順に Staccato 19・Long 19・Marcato 15・Legato 15・…、残りは「Leg Agile (Vel E R)」「Trem 160 (T)」
  「Spic/Stac (XF A)」のようなライブラリ固有の名前が大半。標準の ID は新しい版の一部だけ。

### 分かったことからの設計の向き（案）

1. 中の型を「奏法の**組み合わせ**（グループごとに 1 つ）→ 送る MIDI（キースイッチの音と強さ・CC・PC・チャンネル、抜けるときのもの）」
   にする。今の「1 音に 1 奏法・キースイッチ 1 つ」では表の 2/3 が表せない。
2. Lily# の記号との結び付け: 標準の ID（新）→ よくある名前（Staccato・Legato・Marcato・Tremolo・Pizz…・旧）→ `.lys` で名指し。
3. ライブラリ固有の奏法（Leg Agile・Spiccato・Col legno・ビブラートの種類）を楽譜でどう書くか＝**オーナーに決めてもらう**（下の問い）。
   `articulationtype` 0（1 音）は `@staccato` のような記号、1（続く）は `@pizz … @arco` のような区間に当たる。

## 5.6 案 C で作った形（2026-12-01・オーナー「C にして」）

- **楽譜（Lily# `85934635e`）**: 標準の奏法の語 `@pizz` `@arco` `@colLegno` `@sulPont` `@sulTasto` `@flautando` `@conSord` `@senzaSord`
  `@flz` `@ordinario`（`ord` は歌詞の表情の語とぶつかるので `ordinario`・印刷は「ord.」）。語を上に印刷し（ページ・LilyPond・MusicXML）、
  その線を終える語まで続く（`@arco` は弓の線、`@senzaSord` は弱音器、`@ordinario` は弓と音色の線を終える）。ライブラリ固有のものは
  `@tech("Leg Agile")`（何も印刷しない・次の `@tech` か `@!tech` まで続く）。続く範囲は書いた順・パートごと（形式の繰り返しは見ない）。
- **表（Lily# `d11e3fc6d`）**: 1 行＝奏法の組み合わせ（`pizz + conSord`・ライブラリのものは `"Leg Agile"`）と送るもの
  （`key N|音名 [vel V]`・`cc N V`・`program P`・`channel C`）。音名は C3＝60（Steinberg の流儀）。`from "….expressionmap"` で Cubase の
  表を読み（新旧どちらも・隣 → ライブラリ）、ブロックの行が同じ組み合わせを上書き・足す。記号との結び付けは Cubase 15 の ID → 名前
  （大文字小文字・記号・括弧の尻尾を無視: "Legato (Vel E R)" は legato、"Long"・"Sustain" は natural）。残りはライブラリの名前で
  `@tech` から呼ぶ。公開の表 76 個は全部読めた（2,047 個の音のうち Lily# の記号に結び付いたのが 473、ライブラリの名前だけが 1,574）。
- **音符ごとの選び方**: その音符で「オン」の奏法（書いた記号・トレモロ・スラーの中の legato・続いている語・natural は常に）と、続いている
  `@tech` について、**含む奏法がすべてオンの音のうち、いちばん多く含むもの**（同じなら先）。表に無い奏法は無視。song の
  `LinkNote.Slot`、`channel` のある音では音符のチャンネルも Lily# が移す。
- **Suonatore（`expression.ts`・`player.cpp`）**: 音が変わるところで `switches` [q, [[status, d1, d2], …]]（キースイッチは短く・CC・
  プログラムチェンジ、その音のチャンネルで）。途中からの再生では、その前の最後の切り替えと各 CC の値を送り直す。プログラムチェンジは
  VST3 の `kCtrlProgramChange` で送り、ホストはそのパラメーターの段数で割って渡す。
- **読まないもの**: Cubase の remote key・note changer（76 個ではすべて 1）・グループ（組み合わせはグループを見ずに照合）・Cubase 15 の
  off-messages と pre-delay。`@tech` は 1 つずつなので、ライブラリの名前を 2 つ含む音は選べない。

## 6. 決めたこと

1. 対応表は Lily# の文法（`expression "…" { }`）・曲に直接か `using` で（§4）。
2. ~~pizz.・arco などの記号は後で。~~ → 案 C（2026-12-01）: Lily# に標準の奏法の語を持たせ、無いものだけ `@tech("…")`（§5.6）。
3. Cubase の `.expressionmap` を直接読む（2026-12-01・オーナー「とても良いアイデア」）。
