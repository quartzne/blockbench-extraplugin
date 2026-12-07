<h1 align="center">Blockbench Extra Plugin</h1>

<p align="center">
  <b>English</b> | <a href="README.ko.md">한국어</a> | <a href="README.ja.md">日本語</a>
</p>

## Installation

1. Download `blockbench-extraplugin.js` from [Releases](https://github.com/quartzne/blockbench-extraplugin/releases). Keep the file name as it is; Blockbench uses it as the plugin ID.
2. In Blockbench, open the arrow next to **File > Plugins...** and choose **Load Plugin from File**, then pick the downloaded file.
3. Allow the plugin when Blockbench asks. From then on it loads automatically.

Requires Blockbench 5.0 or later. The plugin's text is in English, or in Korean when Blockbench is set to Korean.

### Building from source

Requires [Node.js](https://nodejs.org/).

```sh
git clone https://github.com/quartzne/blockbench-extraplugin.git
cd blockbench-extraplugin
npm install
npm run build
```

Then load `dist/blockbench-extraplugin.js` the same way as above.

## Use cases

- **Minecraft player animations (playerAnimator / PAL / Emotecraft)**: start from **New > Minecraft > PlayerAnimator Player** on the start screen to get a player model with the bone names and pivots these mods read (bend bones, item bones and a cape are optional). Pose it with **Drag Pose** and export the animation as GeckoLib (or Bedrock) animation JSON. These mods don't pass torso rotation on to the arms and head, so link the head, arms and cape to the torso with **Link Parts** and they turn along with it.
- **Rig a model in minutes**: click the model with **Place Bones** to drop joints inside it, then paint cubes onto a bone with **Bind Cubes**, or put every cube in its nearest bone at once with **Assign Cubes to Nearest Bone**.
- **Pose by dragging**: grab an arm and drag it instead of typing rotation values. With **Limb IK**, the arm or leg bends so the hand or foot follows the mouse.
- **Act out motion**: turn on **Record Motion** and move a part with the mouse; the motion becomes keyframes. Record fast moves at 50% or 25% speed.
- **Swings, jumps and paths**: draw the path of a sword swing or a jump with **Draw Trajectory** to get keyframes that follow it.
- **Tails, capes and wings**: **Curl Chain** bends a whole chain of bones at once.
- **Reuse poses**: save poses in the **Pose Library** and stamp them at the current time with one click, mirrored left ↔ right if you like.
- **Quick modeling**: draw, stretch, move and stamp cubes with the mouse using **Draw Cube**, **Push/Pull Face**, **Move Cube** and **Cube Stamp**. **Fold Cube** bends an arm at the elbow or folds flat planes like origami.

---

The code was written with the help of AI.
