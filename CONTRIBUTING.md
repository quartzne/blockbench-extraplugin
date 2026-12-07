<h1 align="center">Contributing</h1>

<p align="center">
  <b>English</b> | <a href="CONTRIBUTING.ko.md">한국어</a> | <a href="CONTRIBUTING.ja.md">日本語</a>
</p>

Thanks for your interest in Blockbench Extra Plugin! Bug reports, ideas and pull requests are all welcome. You can write in English, Korean or Japanese.

## Reporting bugs and suggesting features

Open an [issue](https://github.com/quartzne/blockbench-extraplugin/issues). For a bug, please include:

- Blockbench version and plugin version
- Model format (for example GeckoLib, Bedrock Entity or Generic Model)
- The tool you used and the steps to reproduce the bug
- What you expected and what happened, with a screenshot or a short video if you can

## Development setup

Requires [Node.js](https://nodejs.org/) and Blockbench 5.

```sh
git clone https://github.com/quartzne/blockbench-extraplugin.git
cd blockbench-extraplugin
npm install
npm run dev
```

While `npm run dev` is running, `dist/blockbench-extraplugin.js` is rebuilt every time you save.

1. In Blockbench, load `dist/blockbench-extraplugin.js` once: open the arrow next to **File > Plugins...** and choose **Load Plugin from File**. If you installed the plugin from Releases, remove it first.
2. After a change, reload it with **Help > Developer > Reload Plugins**.
3. To debug, use **Help > Developer > Open Dev Tools**.

Try your changes in a new project, not on models you care about.

## Code guidelines

- The entry point is `src/index.ts`. Each feature lives in its own module as `setupX(): Cleanup`, and the cleanup function removes everything the module created (actions, tools, toolbars, event listeners). Otherwise **Reload Plugins** registers them twice.
- Use the helpers in `src/util.ts`: `createToolbar` / `disposeToolbar` for toolbars, `deleteBarItem` for toolbar items and `deleteTool` for tools.
- UI text is bilingual. Write both languages where the text is used with `tr('English', '한국어')` from `src/lang.ts`; use `desc()` for tool and toolbar item descriptions and `plural()` for English counts. If you don't write Korean, put the English text in both places and mention it in your pull request.
- Don't rename the internal `mouse_rig_*` IDs, the `mouse_rig_follow` group property or the `mouse_rig.poses` storage key. Existing models, saved poses and keybindings depend on them.
- The plugin ID comes only from `name` in `package.json`.
- Don't edit or commit `dist/`.
- Run `npm run check` (type check + build) before you open a pull request.

## Pull requests

- Keep each pull request to one change, and describe what it changes and why.
- For UI changes, add a screenshot or a short video.
- Mention the Blockbench version you tested with.

By contributing, you agree that your contributions are licensed under the [GPL-3.0](LICENSE).
