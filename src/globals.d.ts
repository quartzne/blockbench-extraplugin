// build.mjs 가 빌드할 때 package.json 값으로 바꿔 넣는 상수
declare const __PLUGIN_ID__: string;
declare const __PLUGIN_VERSION__: string;

// Blockbench 런타임에는 있지만 blockbench-types 에 없는 전역 함수
declare function changeNodeLocalPosition(node: OutlinerNode, position: THREE.Vector3): void;
declare const TransformerModule: typeof import('blockbench-types/generated/modeling/transform/transform_modules').TransformerModule;

// follow.ts 가 등록하는 그룹 속성: 이 그룹이 따라가는 대상 그룹의 uuid ('' 이면 묶이지 않음)
interface Group {
	mouse_rig_follow?: string;
}
