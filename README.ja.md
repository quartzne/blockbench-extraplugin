<h1 align="center">Blockbench Extra Plugin</h1>

<p align="center">
  <a href="README.md">English</a> | <a href="README.ko.md">한국어</a> | <b>日本語</b>
</p>

## インストール

1. [Releases](https://github.com/quartzne/blockbench-extraplugin/releases) から `blockbench-extraplugin.js` をダウンロードします。ファイル名は変えないでください。Blockbench はファイル名をプラグイン ID として使います。
2. Blockbench で **File > プラグイン...** の横の矢印から **プラグインを開く** を選び、ダウンロードしたファイルを開きます。
3. プラグインを許可するか聞かれたら許可します。次回からは自動で読み込まれます。

Blockbench 5.0 以降が必要です。プラグインの表示は英語です（Blockbench の言語が韓国語のときは韓国語）。

### ソースからビルドする

[Node.js](https://nodejs.org/) が必要です。

```sh
git clone https://github.com/quartzne/blockbench-extraplugin.git
cd blockbench-extraplugin
npm install
npm run build
```

できあがった `dist/blockbench-extraplugin.js` を上と同じ手順で読み込みます。

## 使い道

- **Minecraft のプレイヤーアニメーション（playerAnimator / PAL / Emotecraft）**：スタート画面の **新規作成 > Minecraft > PlayerAnimator Player** から、これらの MOD が読むボーン名とピボットを備えたプレイヤーモデルを作れます（曲げボーン・アイテムボーン・マントは選択式）。**Drag Pose** でポーズを付け、GeckoLib（または Bedrock）のアニメーション JSON として書き出します。これらの MOD は胴体の回転を腕や頭に伝えないので、**Link Parts** で頭・腕・マントを胴体にリンクしておくと、胴体を回したときに一緒に回ります。
- **数分でリギング**：**Place Bones** でモデルをクリックすると内側に関節ができます。**Bind Cubes** でキューブを塗るようにボーンへ割り当てるか、**Assign Cubes to Nearest Bone** ですべてのキューブを一度に近いボーンへ入れます。
- **ドラッグでポーズ付け**：回転値を入力する代わりに、腕をつかんでドラッグします。**Limb IK** なら、手先・足先がマウスを追うように腕や脚が曲がります。
- **動きを演じて記録**：**Record Motion** をオンにして部位をマウスで動かすと、その動きがそのままキーフレームになります。速い動きは 50% や 25% の速度で記録できます。
- **振り・ジャンプ・移動経路**：**Draw Trajectory** で剣の振りやジャンプの軌道を描くと、その軌道に沿ったキーフレームができます。
- **しっぽ・マント・翼**：**Curl Chain** で、つながったボーンの鎖を一度に巻くように曲げます。
- **ポーズの再利用**：**Pose Library** にポーズを保存しておけば、ワンクリックで現在の時間に適用できます。左右反転して適用することもできます。
- **すばやいモデリング**：**Draw Cube**、**Push/Pull Face**、**Move Cube**、**Cube Stamp** で、マウスだけでキューブを描く・伸ばす・動かす・スタンプできます。**Fold Cube** なら腕をひじで曲げたり、薄い板を折り紙のように折ったりできます。

---

コードは AI の助けを借りて作成しました。
