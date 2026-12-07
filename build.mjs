// Blockbench 플러그인 빌드 스크립트
// - src/index.ts 를 하나의 IIFE 파일로 묶어 dist/<플러그인 ID>.js 로 낸다.
// - 플러그인 ID 는 package.json 의 name 이다. Blockbench 는 파일 이름을 ID 로 쓰므로
//   (`pathToName(path)`) 출력 파일 이름과 BBPlugin.register 의 ID 가 반드시 같아야 한다.
// - `--watch` 를 주면 저장할 때마다 다시 빌드한다.

import * as esbuild from 'esbuild';
import { readFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const id = pkg.name;

// ID 에는 '-' 도 쓸 수 있다. 다만 Blockbench 는 .js 옆의 아이콘 이미지·about.md 를 경로의 /\w+\.js$/ 를 바꿔 찾으므로
// ID 에 '-' 가 있으면 그 파일들을 못 찾는다. 아이콘은 Material 아이콘 이름으로, about 은 코드 안에 둔다.
if (!/^[a-z0-9_-]+$/.test(id)) {
	console.error(`The package.json name "${id}" cannot be used as a plugin ID. Use only lowercase letters, digits, _ and -.`);
	process.exit(1);
}

const watch = process.argv.includes('--watch');

/** @type {import('esbuild').BuildOptions} */
const options = {
	entryPoints: ['src/index.ts'],
	outfile: `dist/${id}.js`,
	bundle: true,
	format: 'iife',
	platform: 'browser',
	target: 'es2022',
	charset: 'utf8',
	define: {
		__PLUGIN_ID__: JSON.stringify(id),
		__PLUGIN_VERSION__: JSON.stringify(pkg.version),
	},
	// 개발 중에는 DevTools 에서 원본 TS 로 디버깅할 수 있게 인라인 소스맵을 붙인다.
	sourcemap: watch ? 'inline' : false,
	logLevel: 'info',
};

// icon 을 이미지 파일로 쓸 때: Blockbench 는 .js 옆에서 아이콘 파일을 찾는다.
function copyAssets() {
	mkdirSync('dist', { recursive: true });
	for (const file of ['icon.png', 'icon.svg', 'about.md']) {
		if (existsSync(file)) copyFileSync(file, `dist/${file}`);
	}
}

copyAssets();

if (watch) {
	const ctx = await esbuild.context(options);
	await ctx.watch();
	console.log(`Watching: dist/${id}.js is rebuilt on every save. Reload it in Blockbench with Help > Developer > Reload Plugins.`);
} else {
	await esbuild.build(options);
}
