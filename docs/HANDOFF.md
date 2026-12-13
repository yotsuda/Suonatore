# Suonatore — 引き継ぎ

最終更新 2026-12-01。製品の絵と決定は Lily# の `docs/daw-link-design.md`、中身と経緯は `docs/DESIGN.md`（§3.x が段ごと、末尾に
2026-11-29 の各節）。DAW なしで VST の音源を鳴らす試作は `docs/host-design.md`。

## 今どこまで

- **Suonatore Host（試作・2026-12-01）**: オーナー「Lily# 単体で簡単に VST 音源を鳴らせるかどうかだ」→ `suonatore-host.exe`（小さな DAW:
  パートごとに Suonatore.vst3 → VST3 の音源、WASAPI へ）。プレビューの ▶ で鳴り、楽譜が付いて来て、直した音が次から鳴り、音源と状態は
  `.lys` の隣の `<名前>.suonatore/` に残る（E2E で確かめた・`host-design.md` §4.1）。オーナー「選ぶ操作は使える水準」。
  **音色はテキストに `sound "音源/音色"`（オーナーの決定）**: パートの上の CodeLens で窓（Show）と Save Sound、`sound` の上の
  Ctrl+Shift+Up / Down で保存した音色を回して鳴らす（`host-design.md` §4.2・Lily# 側も変えた＝Lily# のデプロイが要る）。
  窓で選んで閉じると、HALion Sonic は状態から音色の名前を読んで見出しに書き、`.vstpreset` にも保存する（§4.3）。
  **オーナーの確かめ待ち**: HALion Sonic で選んで Save Sound → 送りキーで回す流れ。製品にするかはオーナーが決める。
- **音色のオクターブ**（2026-12-13・オーナーの依頼を Hanamichi が中継、作りはオーナーが決めた）: HALion Sonic の一部の音色
  （Fingered Music Man・Precision Roundwound など）は鍵盤が 1 オクターブずれて割り当ててあり、ベースの G1 が鳴らなかった。ずれは
  非公開の `.vstsound` の中＝読めない。**測る**: `suonatore-host --measure <音源> <uid>`（`measure.cpp`）が音色を読み、C2〜C6 を
  聞こえないように鳴らし、YIN（`pitch.h`）で基本の高さを測る。HALion は読み込みを主スレッドのメッセージで終える＝測る間も
  メッセージを回す（回さないと 10 秒無音だった）。オクターブに丸めるのは `octaves.ts` の `octavesOf`（2 音以上が一致・3 音一致なら
  外れ 1 つは許す・オクターブの段から外れる音があれば null＝ずらさない）。**鍵は音色の束の中のパス**（`vstsound:\\<GUID>\…\Program\名前`。
  GUID は束＝ライブラリーごとで、音色ごとではない）。**順**: 手で決めた値 → この PC で測った値（globalStorage `octaves.json`）→
  同梱の表（`extension/octaves.json`、`tools/measure-octaves.ps1` でこの PC の HALion Sonic の音色を全部測った）。無ければ初めて
  使うときに測る。ずらすのはホストが音源に送るときだけ（`Track::shift`、`assign` の `shift`・`shift` コマンド）＝楽譜・PDF・MIDI は
  そのまま。**自動でずらすのはベース系統の +1 だけ**（`octavesMoved`。オーナー決定 2026-12-13：全 1,384 音色を測ると 333 がずれて
  いたが、オルガンの 16'・シンセのサブオシレーター・シンセベースの +2 は作り手の意図）。初めて使うときに測るのもベースだけ。手で
  決めた値は系統によらず効く。ずらした音色はパートの上の CodeLens に「+1 octave (measured)」、ずれているがずらさない音色は
  「Sounds an octave low (not moved)」、押すと手で直す／測り直す。ドラムの音源・キットは測らない。
- **VST の stems**（2026-12-13・オーナーの依頼を Hanamichi が中継）: Lily# の `renderStems` が `sound` のあるパートを Suonatore に頼む
  （Lily# の `setStemRenderer`、`instruments.ts`）。専用の `suonatore-host --offline` の `render`（host-design.md §4.9）が、頼まれた
  パートだけを約 20 倍速で描き、1 パート 1 本の素の WAV にする（48 kHz float・標本 0 が q 0・ミキサーも mix もかけない）。
  globalStorage/stems に置いて、song・パート・rig・ホストが同じあいだは使い回す。手で `suonatore._renderStems` でも描ける。
  E2E（Zunda-to-Metan）: 4 パートで 9.3 秒、2 回目は 0.4 秒。

- **REAPER**: プラグのボタン 1 つで準備（トラック・Suonatore・テンポの地図・マーカー・既定のミュート・歌声のトラック）。楽譜のテンポが
  変われば自動で書き直す（§3.9）。**プレビューの ▶ で REAPER が鳴る**（Lily# の `setDawPlayer`）: A のしるしの小節から・A-B と繰り返しボタンは
  プレビューと同じ（A-B だけ＝B で止める見張り、繰り返し＝REAPER のループ）・再生中の ▶ は止めずにシーク・■ で止まる・一時停止は REAPER の一時停止（もう一度で続きから、B の見張りは待つ）・
  再生中に繰り返しボタンを切り替えるとその場で伝える。B で止める見張りは ~33 ms おき＝次の小節の頭がわずかに鳴ることがある
  （50 ms 手前で止める・予測は効かず外した。オーナー「これくらいにしておこう」）。
- **Cubase**: LE は .mid と手順・Pro は DAWproject（新しい空のプロジェクトに読み込む）＋テンポの読み直しは .smt（ファイル > 読み込み >
  テンポトラック）。手順は Suonatore の専用画面（パスの横に Copy）。**DAWproject の状態にパートを書かない**＝トラック名がパート
  （Cubase が 2 つのトラックの状態を取り違えた）。Cubase の音源で鳴らす＝新しいトラックの入力を Suonatore の「The part」に・モニター
  オン（オーナーが鳴らせた）。**プレビューの ▶ で Cubase が鳴る**（2026-11-30、オーナーが確かめた）: MMC は Cubase 16 で効かず、
  自作の MIDI Remote スクリプト（`cubaseBridge.ts`、起動時に Documents の MIDI Remote に置く＝書き換えたら Cubase を開き直す）へ
  loopMIDI 経由で CC と SysEx（`midiOut.ts`＝PowerShell の常駐）。A-B だけ＝聞こえる位置が B に来たら停止を送る・繰り返し＝Cubase の
  サイクル・一時停止＝停止して位置を覚え、もう一度でそこから（Cubase は停止で開始位置へ戻ることがある）。前提: loopMIDI に専用のポート「Suonatore」と、
  スタジオ > MIDI Remote で「Suonatore - Bridge」が見えること。▶ のツールチップが「Play in Cubase」ならつながっている。
  **Export → MP4 に Cubase の音**（2026-11-30、オーナーが確かめた）: プラグインの 2 つ目のクラス **Suonatore Capture**（`capture.h`・
  Analyzer）を Stereo Out のインサートに挿す。拡張が `%LOCALAPPDATA%\Suonatore\capture\request.json` で頼み、Cubase を 1 小節目から
  鳴らす（`capture.ts`）。WAV の最初の標本＝q 0。途中の停止・飛び＝失敗、理由を文で（Lily# の `DawPlayer.capture`・`exportPreview.ts`）。
  Lab `sessions/p1426/cubase-capture/take.ps1` で 2 小節だけ録れる（拍の立ち上がりで 0〜18 ms＝合っている）。
  Cubase の音源でパートを鳴らす手順（入力を「The part」・**モニターをオン**・Sound オフ）は Cubase の手順の画面にある。
- **プラグイン**: サウンドフォント・16 bit・-11 dB・強さの付き方は Lily# のシンセと同じ（`tsf.h` の `SUONATORE`）・歌声のトラック（0 dB＝Lily# と同じ釣り合い・2026-12-04、DESIGN §3 の「音量」）。ループの終わりのブロックを分ける（`cycleSplit`）・巻き戻りで 1 ブロック
  前の音符も鳴らす・半拍以内の前への小さな飛びはシークにしない（`CatchUp`）・長さ 0 のブロックは何もしない・巻き戻りと停止で音源の
  全音を止める（`AllOff`）・止まって 1 秒鳴っていたらログ。位置に時刻（`at`）と先行時間（`lead`、`Ahead`）とループの範囲を付けて送る。
  歌声: DAW のループの終わりを 0.12 s 早くフェード・曲頭からのループは次の回の子音を前から（`VoiceTailS`）。
- **拡張**: 同梱のプラグインは**新しいときだけ**入れる（手で入れた新しいビルドを上書きしていた）。DAW の場所はレジストリも探す
  （`dawRegistry.ts`＝Lily# にも同じファイル、両方直す）。
- **プレビューの追従（Lily# 側）**: 位置は 1 トラックから（Leader、詰まった語と 2 拍より先は取らない）・`at` と `lead` で聞こえる位置に・
  ループの終わりで止める・追い始めは手元の音符で・ワーカーでも刻む・組み直すとき前のタイマーを止める（遅れの主因だった）・
  すべてのパートの音符が光る（鳴っているかによらない）。記録: `globalStorage/yotsuda.lilysharp/logs/daw-follow.jsonl`（Lily#）と
  `%LOCALAPPDATA%\Suonatore\logs\transport.log`・`plugin.log`（ここ）。

## 作り方・入れ方

- `tools/deploy-extension.ps1`（パック＝プラグインのビルドと検査・拡張の網と型検査 → この PC の VS Code へ）。**入れ直したら VS Code の
  Reload Window**（古い版が動き続ける＝今日何度もこれで「直っていない」に見えた）。DAW が開いているとプラグインは置き換えられない＝
  閉じてから `plugin/tools/install.ps1`。入った版は `Get-FileHash` で build・同梱と比べる。
- VS Code の窓がホストを動かしていると、古い版（2026-12-01 の 56a1832 より前）はパッケージの `suonatore-host.exe` をつかむ＝
  `code --install-extension` が失敗する。その窓で「Suonatore: Close the VST Instruments」を押してから入れる。56a1832 からは
  globalStorage の写しから動かす。⚠️ その失敗で拡張のフォルダーが消え、`~/.vscode/extensions/extensions.json` に行だけ残ると、VS Code を
  閉じても「Please restart VS Code before reinstalling」が続く＝VS Code を全部閉じて、その行を外してから入れ直す（2026-12-01 に直した・
  控え `extensions.json.bak-suonatore-20261201`）。
- **リリース**（2026-12-04 から全自動・オーナー「タグをプッシュしたら自動でリリース」）: タグ `v<version>` の push で
  `.github/workflows/release.yml` がビルド・テスト → ホストとプラグインの DLL に署名（`tools/sign.ps1`＝Azure Key Vault の自己署名の
  証明書・AzureSignTool）→ `.vsix` を GitHub リリース（ノートは CHANGELOG の一番上の節）と Marketplace に出す。承認は待たない。
  タグの前に: `package.json` の版と CHANGELOG の一番上の節をそろえる・その節の「Needs Lily# X.Y.Z」が Marketplace にあること
  （無ければビルドの job が止める）。**Marketplace は同じ版を二度受けない**＝タグの前にブランチの CI が緑か見る（ブランチへの push と
  workflow_dispatch はビルドとテストだけ＝CI。Lily# が Marketplace に無くても警告だけ）。署名と公開の job だけが environment `release`（タグ `v*` だけ）・Azure・`VSCE_PAT` を使う。手元で署名して詰めるなら
  `az login` のあと `tools/pack-extension.ps1 -Sign`。
- Lily# の拡張もデプロイが要る（オーナーの仕事・Deploy-Lsp）。入った版は `~/.vscode/extensions/yotsuda.lilysharp-*/out` を **その変更に
  固有の文字列**で grep して確かめる（似た文字列で「入っている」と誤った）。
- 網: `extension` で `npm test`（124）・プラグインは `plugin/build/bin/Release/suonatore-tests.exe`（219、validator 94＝2 クラス）。cmake は VS 2026 の
  `Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe`。
- 実機の確かめは Lily# の Lab `sessions/p1426/suonatore-*`（`go.ps1`）。**REAPER が開いていると走らない**。
  ⚠️ `go.ps1` を呼ぶ前に `plugin.log` を消すと、オーナーの REAPER のログまで消える＝REAPER が開いていないことを先に確かめてから消す。

## まだのこと（候補）

- **奏法と強弱の対応表（L5）**: E0〜E3 と案 C 済み（2026-12-01・`docs/expression-design.md` §5.6）。Lily# の
  `expression "PLUGIN[/SOUND]" [from "….expressionmap"] { … }`・奏法の語 `@pizz … @arco`・`@tech("…")` → part の伝言の `switches`
  [q, [[status, d1, d2]…]]・`ccs` → プラグインが鳴らす・途中からの再生で送り直す。E4 済み（ホストの `traceGet` の `events` で音源に
  届く事象を見る・Lab `go-expr.ps1`）。残り: キースイッチのある音色での実機（オーナー・Lily# のデプロイと Suonatore のデプロイが要る）・
  パームミュート（今は文字の線のまま）。
- ⚠️ 開発版の拡張（`--extensionDevelopmentPath`）はプラグインを同梱しないので、ホストは `%LOCALAPPDATA%\Programs\Common\VST3\Suonatore.vst3`
  の入っている版を読む。プラグインを変えたら、そこへ写してから E2E を走らせる（2026-12-01 の E4 で古い版を読み、キースイッチが届かなかった）。

- Cubase の手で送る道具は Lab `sessions/p1426/cubase-mmc/mmc.ps1`（`-Do cc`・`-Do set`）。
- 確認済み（2026-11-30、オーナー）: Cubase の `.smt` の読み込み・REAPER のループだけのボタン・曲の途中のループでの歌声。
- MP4 の DAW の音: Cubase も REAPER も済み（2026-11-30、オーナーが確かめた。REAPER は準備のスクリプトがマスターに Capture を挿す）。
  **Cubase は DAWproject のマスターのプラグインを読まない**（トラックのは読む・2026-11-30 に試した）＝Stereo Out へは手で挿す
  （DAWproject には書いたまま・害はない）。WAV／MP3 の書き出しは DAW の音を使わない。
- ⚠️ VST3 のフォルダに `Suonatore.vst3.new` が残っていると、DAW はそれを別の束として読み、古い版で鳴らす（2026-11-30 朝からの
  「止めたあと鳴り残る」の記録はこれだった・今の版では出ない）。拡張は差し替えに失敗したら消し、起動のたびにも消す（`plugin.ts`）。
  直っていないように見えたら、まず DAW のプロセスが読んでいる束を見る（`(Get-Process 'Cubase 16').Modules`）。
- **Cubase Pro は要るなら買ってよい**（オーナー 2026-12-01）＝体験版の期限（12-29）もライセンスも開発の制約ではない。
- loopMIDI が要る（作者のドライバーの同梱は許諾が要る・非公開の条件）。Windows MIDI Services が広まったら乗り換えを考える。
- 歌声の 2 つ目（`melody#2`）のトラック・`bend`（四分音）・プラグインの画面・macOS／Linux のビルド。
- **公開の準備（2026-12-01・オーナー「公開の準備をして」）**: GPL-3.0-or-later（Lily# と同じ・`LICENSE`・`package.json` の `license`）。
  **無償で配る**（オーナー決定 2026-12-03）。著作権をオーナー一人に保つため、**プルリクエストは受けない**（README の
  Contributing）。受けるなら CLA を先に。履歴を調べた（作者のメール以外に個人の情報・秘密の値なし）。Lily# のコードは取り込まない
  （両方にある `dawRegistry.ts` はオーナーの自作）。公開（GitHub のリポジトリを作って push）はオーナーがする。
  この文書は公開リポジトリにある＝事業の方針や提携の話は書かない（オーナー 2026-12-03）。
- **0.1.0 をリリースした**（2026-12-04、タグの workflow で GitHub リリースと Marketplace・署名つき）。ここから先、Lily# の song の形を
  互換なしに変えるときは `linkVersion` を上げる（オーナー 2026-12-01「上げるのはリリースの後」）。後方互換のコードは今も入れない。
- **メッセージは今は英語だけ**（オーナー決定 2026-11-29）。ローカライズはメッセージと実装が落ち着いてから全部まとめて。
