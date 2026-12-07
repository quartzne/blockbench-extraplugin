# Blockbench 플러그인 프로젝트 (blockbench-extraplugin)

README 는 README.md(영어, 기본)·README.ko.md(한국어)·README.ja.md(일본어) 세 파일이다. 예전 기능·사용법 설명은 `readme-draft/` 에 있다 (git 에 올리지 않음). 여기에는 작업할 때 지켜야 할 것만 적는다.

## 규칙

- 진입점 `src/index.ts`, 출력 `dist/<package.json name>.js` (esbuild, IIFE). `dist/` 는 직접 고치지 않는다.
- 플러그인 ID는 `package.json` 의 `name` 에서만 정한다. 코드에서는 `__PLUGIN_ID__`, `__PLUGIN_VERSION__` (`build.mjs` 가 채움). Blockbench는 파일 이름을 ID로 쓴다.
- 플러그인 ID 는 `blockbench-extraplugin` 이다 (예전 이름 mouse_rig). 내부 ID 의 `mouse_rig_` 접두사, 그룹 속성 `mouse_rig_follow`, 포즈 저장 키 `mouse_rig.poses` 는 바꾸지 않는다. 바꾸면 사용자의 단축키·막대 배치, .bbmodel 에 저장된 묶음, 저장해 둔 포즈가 끊긴다.
- 화면에 보이는 문구(이름, 메시지, 되돌리기 이름, 창·패널 문구)는 `src/lang.ts` 의 `tr('English', '한국어')` 로 두 언어를 함께 적는다. Blockbench 언어가 한국어면 한국어, 아니면 영어가 나온다. 도구·막대 항목의 `description` 은 `desc()`, 영어 개수 표기는 `plural()` 을 쓴다. 주석은 한국어로 쓴다.
- 기능 모듈은 `setupX(): Cleanup` 형태로, 만든 Action/Tool/Toolbar/리스너를 정리 함수에서 모두 지운다. 안 지우면 Reload Plugins 때 중복 등록된다.
- 도구 막대는 `util.ts` 의 `createToolbar` 로 만들고 `disposeToolbar` 로, 막대 항목은 `deleteBarItem` 으로 지운다. `BarItem.delete()` 는 막대에서 빠지면서 줄어든 배치를 `BARS.stored`(localStorage)에 저장하고, 다음에 막대를 만들 때 Blockbench 는 그 배치를 쓰며 이미 아는 항목은 다시 넣지 않아 막대가 비어 나온다.
- 선택 상자·슬라이더(`BarSelect`, `NumSlider`)는 막대 하나에만 들어간다 (`uniqueNode`). 다른 막대에 넣으면 원래 막대에서 빠진다. 여러 도구가 같은 설정을 쓰려면 막대를 같이 쓰고 `condition` 으로 도구별 항목을 숨긴다 (모델링 막대: 격자 + 스탬프·접기 항목).
- 고친 뒤에는 `npm run check` 를 돌린다.

## 타입

- `blockbench-types` 전역 선언을 쓴다. `Animation`, `Keyframe`, `Plugin` 은 DOM 타입과 겹치므로 `BBAnimation`, `BBKeyframe`, `BBPlugin` 을 쓴다 (런타임에도 같은 이름이 있다).
- 타입에 없거나 틀린 런타임 속성은 `src/util.ts` 의 `Runtime*` 인터페이스나 `src/globals.d.ts` 에 보완한다 (예: 회전 채널은 실제로 `animator.rotation`, 타입은 `rotations`).
- 모듈 안의 타입은 경로로 가져온다: `blockbench-types/generated/preview/preview` 의 `RaycastResult` 등.

## Blockbench 내부에서 확인한 것 (5.2.2 소스, 5.2.4 실행)

- 회전 키프레임 값(도)은 메시 회전(라디안)에 부호 반전 없이 더해진다. 키프레임 쓰기는 회전 기즈모(`js/animations/animation_transform.js`)와 같은 방식으로 `pre_rotation` 차이를 `offset` 한다.
- 그룹 `origin` 은 모델 공간 절대 좌표, 메시 위치는 `origin - 부모.origin`.
- 애니메이션 모드의 기본 변형 모듈은 `transformerMode: 'hidden'` 을 무시한다. 그래서 `util.ts` 의 `hideGizmoForTools` 가 우선순위 높은 `TransformerModule` 로 우리 애니메이션 도구를 쓸 때 기즈모를 숨긴다. 애니메이션 모드 도구를 새로 만들면 `index.ts` 의 목록에 넣는다.
- `Toolbar.update()` 는 조건이 안 맞는 항목의 `toolbars` 목록에서 막대를 빼 버려서 `tool.delete()` 만으로는 도구 상자에 버튼이 남는다. 도구는 `deleteTool()` 로 지운다.
- 키프레임을 같은 시간에 두 번 `createKeyframe` 하면 앞의 것이 `replaceOthers` 로 지워지면서 Undo 의 "편집 전" 기록에 들어가, 되돌리기 때 없던 키프레임이 살아난다. 녹화처럼 한 샘플을 여러 번 고칠 때는 만든 키프레임을 다시 쓴다 (`FollowSession.applyAtSample`).
- 되돌리기 `keyframes` 측면은 uuid 로 비교하므로, 채널의 키프레임 목록을 전후로 넘기면 생성·삭제가 모두 되돌려진다.
- `Undo.cancelEdit(true)` 는 편집 중에 새로 만든 요소·그룹을 지우지 않는다 (`initEdit` 때 넘긴 목록만 되돌림). 만든 것을 직접 `remove()` 한 뒤 부른다. `Group.remove()` 는 자식도 지우므로, 그룹에 옮겨 넣은 기존 큐브는 먼저 원래 부모로 빼낸다 (`fold.ts` 의 `revertFold`).
- 큐브 면 UV: `setShape`(`js/util/three_custom.js`)의 면별 꼭짓점 0→1 이 UV 가로, 0→2 가 세로다. 축·방향표는 `fold.ts` 의 `FACE_PARAMS`. 면 `rotation` 은 꼭짓점 UV 를 90° 씩 돌린다 (`Cube` 미리보기 `updateUV`). 박스 UV 큐브도 `face.uv` 는 `updateUV` 가 채워 둔다.
- 큐브·그룹 메시 회전 순서는 `Format.euler_order` (기본 ZYX), 값은 도 → 라디안 그대로다. 뼈 리그가 아닌 형식은 큐브 메시가 그룹이 아니라 루트(`Project.model_3d`)에 붙는다.
- `Format.rotation_limit` 은 java_block 에서 프로젝트 버전이 1.21.11 미만일 때만 참이다 (게터).
- `BarSelect.set()` 은 `onChange` 를 부르지 않는다. 설정은 쓸 때 `.value` 로 읽는다.
- BarItem(도구·동작·선택 상자 등) 설명은 `tl(description, [], '')` 로 읽혀서, 번역 키가 아니고 100자 이하인 글은 빈 글이 된다 (`js/interface/actions.ts`). `lang.ts` 의 `desc()` 가 문구 자체를 `Language.data` 의 키로 넣어 피한다.
- 플러그인 아이콘 이미지·about.md 는 플러그인 경로의 `/\w+\.js$/` 를 바꿔 찾는다 (`js/plugin_loader.ts`). 파일 이름에 `-` 가 있으면 못 찾으므로 이 플러그인은 Material 아이콘 이름과 코드 안의 `about` 을 쓴다.
- 새 모델을 만드는 기능은 메뉴가 아니라 시작 화면에 `ModelLoader` 로 넣는다 (사용자 요청. File > New 에도 같이 나온다). 시작 화면 만들기 버튼(`confirmSetupScreen`)은 로더의 `onStart()` 와 `new()` 를 둘 다 불러 `onStart` 가 두 번 돈다. 창을 여는 쪽에서 `Dialog.open?.id` 로 막는다.
- 앱 번들(`%LOCALAPPDATA%\Programs\Blockbench\resources\app.asar`, 약 35MB)은 grep 정규식이 느리다. 원본 소스를 보려면 GitHub `JannisX11/blockbench` 의 같은 버전 태그를 얕게 받아 읽는다.

## PlayerAnimator 템플릿의 근거

- 뼈 이름·피벗·큐브·UV: KosmX/emotes `blender/model_item.bbmodel` (GeckoLib 형식). `body` 아래에 `torso`, `head`, 팔, 다리가 형제로 붙는다.
- 굽힘: KosmX `GeckoLibSerializer` 가 `*_bend` 뼈의 회전 [X=굽힘, Y=방향] 을 읽고, `torso_bend` 는 내부 `body` 로 바꾼다. 배치는 kltyton/Pal-bend-player-tools `models/player_model.geo.bbmodel` 을 따른다.
- KosmX·PAL 모두 몸통 회전을 팔·머리에 전하지 않는다 (굽힘만). 그래서 "부위 묶기"가 팔·머리 키프레임을 만든다.
- 키프레임 시간은 `(int)(time*20)` 틱으로 잘리므로 템플릿 애니메이션은 20fps 스냅.

## 실행 중인 Blockbench로 확인하기

- Blockbench MCP 플러그인이 `http://127.0.0.1:3000/bb-mcp` 에서 돈다. `node scripts/bb-mcp.mjs eval <파일.js>` 로 Blockbench 안에서 코드를 돌릴 수 있다 (플러그인 다시 불러오기: `Plugins.registered['blockbench-extraplugin'].reload()`).
- 다른 언어 문구 확인: 같은 동기 블록 안에서 플러그인을 `unload()` 하고 `Language.code = 'en'` 으로 바꾼 뒤 `dist` 파일 내용을 `new Function(코드)()` 로 다시 돌려 보고, 다시 `unload()` → 언어 되돌리기 → 코드 다시 돌리기 순으로 되돌린다 (`tr` 은 문구를 만들 때 언어를 읽는다).
- 테스트는 새 프로젝트(`create_project` 나 템플릿)에서만 한다. 사용자 프로젝트는 건드리지 않는다. 끝나면 `project.close(true)` 로 닫는다.
- 사용자가 Blockbench를 동시에 쓰고 있을 수 있다. 가짜 포인터 이벤트나 `Undo.undo()` 를 보내기 전에 되돌리기 기록 시간으로 최근 조작이 있는지 보고, 있으면 묻는다. 섞이면 결과도 사용자 작업도 꼬인다.
- MCP 서버가 도는 창이 최소화돼 있을 수 있다 (`document.visibilityState == 'hidden'`). 그러면 `setTimeout` 이 분 단위로 늦어지고 `requestAnimationFrame` 은 멈춘다. 테스트는 기다림 없이 동기로 쓰고(마이크로태스크 `await null` 은 된다), 녹화처럼 rAF 가 필요하면 같은 동기 블록 안에서 `requestAnimationFrame`·`cancelAnimationFrame`·`performance.now` 를 바꿔 돌리고 바로 되돌린다.
- `capture_app_screenshot` 은 다른(보이는) 창을 찍을 수 있다. 모델 확인은 `create_offscreen_view` → `set_camera_angle` → `capture_screenshot {view}` 로 하고 끝나면 지운다.
- 가짜 클릭 전에 `Preview.selected.raycast()` 로 그 자리에 무엇이 맞는지 먼저 본다. 기본 카메라(왼쪽 앞)에서는 오른팔이 몸통에, 오른다리가 왼손 아이템 판에 가린다.
