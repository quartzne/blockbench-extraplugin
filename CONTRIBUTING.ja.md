<h1 align="center">コントリビューションガイド</h1>

<p align="center">
  <a href="CONTRIBUTING.md">English</a> | <a href="CONTRIBUTING.ko.md">한국어</a> | <b>日本語</b>
</p>

Blockbench Extra Plugin に興味を持っていただきありがとうございます。バグ報告、アイデア、プルリクエストはどれも歓迎です。英語・韓国語・日本語のどれで書いてもかまいません。

## バグ報告と機能の提案

[Issue](https://github.com/quartzne/blockbench-extraplugin/issues) を作成してください。バグの場合は次の内容を書いてください。

- Blockbench のバージョンとプラグインのバージョン
- モデル形式（例：GeckoLib、Bedrock Entity、Generic Model）
- 使ったツールと、バグを再現する手順
- 期待した結果と実際の結果（できればスクリーンショットや短い動画も）

## 開発環境

[Node.js](https://nodejs.org/) と Blockbench 5 が必要です。

```sh
git clone https://github.com/quartzne/blockbench-extraplugin.git
cd blockbench-extraplugin
npm install
npm run dev
```

`npm run dev` を実行している間は、保存するたびに `dist/blockbench-extraplugin.js` が再ビルドされます。

1. Blockbench で最初に一度だけ `dist/blockbench-extraplugin.js` を読み込みます。**File > プラグイン...** の横の矢印から **プラグインを開く** を選んでください。Releases からインストールしたプラグインがある場合は、先に削除してください。
2. 変更したら **Help > デベロッパー > プラグインをリロード** で読み込み直します。
3. デバッグは **Help > デベロッパー > 開発ツールを開く** から行います。

変更は大切なモデルではなく、新しいプロジェクトで試してください。

## コードのルール

- エントリーポイントは `src/index.ts` です。機能はモジュールごとに `setupX(): Cleanup` の形にし、クリーンアップ関数でそのモジュールが作ったもの（アクション、ツール、ツールバー、イベントリスナー）をすべて削除します。削除しないと **プラグインをリロード** のときに二重に登録されます。
- `src/util.ts` のヘルパーを使います。ツールバーは `createToolbar` / `disposeToolbar`、ツールバーの項目は `deleteBarItem`、ツールは `deleteTool` で作成・削除します。
- 画面の文言は二か国語です。使う場所で `src/lang.ts` の `tr('English', '한국어')` に両方を書き、ツールやツールバー項目の説明には `desc()`、英語の個数表記には `plural()` を使います。韓国語が書けない場合は両方に英語を入れ、プルリクエストにその旨を書いてください。
- 内部 ID の `mouse_rig_*`、グループのプロパティ `mouse_rig_follow`、保存キー `mouse_rig.poses` は名前を変えないでください。既存のモデル、保存したポーズ、ショートカットがこれらの名前に依存しています。
- プラグイン ID は `package.json` の `name` だけで決めます。
- `dist/` は編集もコミットもしません。
- プルリクエストを出す前に `npm run check`（型チェック + ビルド）を実行してください。

## プルリクエスト

- 1 つのプルリクエストには 1 つの変更だけを入れ、何をなぜ変えたかを書いてください。
- 画面が変わる場合は、スクリーンショットや短い動画を付けてください。
- テストした Blockbench のバージョンを書いてください。

コントリビューションは [GPL-3.0](LICENSE) ライセンスに従います。
