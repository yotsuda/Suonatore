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
| E1 | Lily#: `expression` の文法（読み・検証・補完）と song への受け渡し（曲の表が `using` の表に勝つ）・`LinkNote.Arts`・`LinkPart.Dynamics`（`MidiNote` に奏法の名前を持たせる・強弱の点を MidiTrack に） |
| E2 | Suonatore 拡張: 対応表を読む・選ぶ・変換（網） |
| E3 | Suonatore.vst3: CC とキースイッチを鳴らす・状態の追いつき（網） |
| E4 | ホストで確かめる（音源に届く事象を記録して見る）。キースイッチのある音色での実機はオーナー |

## 6. 決めたこと

1. 対応表は Lily# の文法（`expression "…" { }`）・曲に直接か `using` で（§4）。
2. pizz.・arco などの記号は後で。
