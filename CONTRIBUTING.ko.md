<h1 align="center">기여 안내</h1>

<p align="center">
  <a href="CONTRIBUTING.md">English</a> | <b>한국어</b> | <a href="CONTRIBUTING.ja.md">日本語</a>
</p>

Blockbench Extra Plugin에 관심 가져 주셔서 고맙습니다. 버그 제보, 아이디어, 풀 리퀘스트 모두 환영합니다. 영어·한국어·일본어 어느 것으로 써도 됩니다.

## 버그 제보와 기능 제안

[이슈](https://github.com/quartzne/blockbench-extraplugin/issues)를 열어 주세요. 버그라면 다음을 적어 주세요.

- Blockbench 버전과 플러그인 버전
- 모델 형식 (예: GeckoLib, 베드락 모델, 자유 모델)
- 쓴 도구와 버그가 다시 나는 순서
- 기대한 결과와 실제 결과 (되도록 스크린샷이나 짧은 영상과 함께)

## 개발 환경

[Node.js](https://nodejs.org/)와 Blockbench 5가 필요합니다.

```sh
git clone https://github.com/quartzne/blockbench-extraplugin.git
cd blockbench-extraplugin
npm install
npm run dev
```

`npm run dev`를 켜 두면 저장할 때마다 `dist/blockbench-extraplugin.js`를 다시 빌드합니다.

1. Blockbench에서 처음 한 번 `dist/blockbench-extraplugin.js`를 불러옵니다. **파일 > 플러그인** 옆 화살표를 눌러 **파일에서 플러그인 로드**를 고르면 됩니다. Releases에서 받은 플러그인이 설치돼 있으면 먼저 지웁니다.
2. 고친 뒤에는 **도움 > 개발진 > 플러그인 새로고침**으로 다시 불러옵니다.
3. 디버깅은 **도움 > 개발진 > 개발 도구 열기**에서 합니다.

변경은 아끼는 모델이 아니라 새 프로젝트에서 시험해 주세요.

## 코드 규칙

- 진입점은 `src/index.ts`입니다. 기능은 모듈마다 `setupX(): Cleanup` 형태로 두고, 정리 함수에서 그 모듈이 만든 것(동작, 도구, 도구 막대, 이벤트 리스너)을 모두 지웁니다. 안 지우면 **플러그인 새로고침** 때 두 번 등록됩니다.
- `src/util.ts`의 도우미를 씁니다. 도구 막대는 `createToolbar` / `disposeToolbar`, 막대 항목은 `deleteBarItem`, 도구는 `deleteTool`로 만들고 지웁니다.
- 화면 문구는 두 언어로 씁니다. 쓰는 자리에서 `src/lang.ts`의 `tr('English', '한국어')`로 함께 적고, 도구·막대 항목 설명은 `desc()`, 영어 개수 표기는 `plural()`을 씁니다. 한국어를 못 쓰면 두 자리 모두 영어로 두고 PR에 적어 주세요.
- 내부 ID `mouse_rig_*`, 그룹 속성 `mouse_rig_follow`, 저장 키 `mouse_rig.poses`는 이름을 바꾸지 마세요. 기존 모델, 저장한 포즈, 단축키가 이 이름에 묶여 있습니다.
- 플러그인 ID는 `package.json`의 `name`에서만 정합니다.
- `dist/`는 고치지도, 커밋하지도 않습니다.
- PR을 열기 전에 `npm run check`(타입 검사 + 빌드)를 돌려 주세요.

## 풀 리퀘스트

- PR 하나에는 변경 하나만 담고, 무엇을 왜 바꿨는지 적어 주세요.
- 화면이 바뀌면 스크린샷이나 짧은 영상을 붙여 주세요.
- 시험한 Blockbench 버전을 적어 주세요.

기여한 내용은 [GPL-3.0](LICENSE) 라이선스를 따릅니다.
