// 여러 기능이 같이 쓰는 도우미: 마우스 광선, 오일러 각 연속성, 키프레임 쓰기

export type Cleanup = () => void;
export type { RaycastResult } from 'blockbench-types/generated/preview/preview';

const TAU = Math.PI * 2;
const AXES = ['x', 'y', 'z'] as const;
type Axis = (typeof AXES)[number];

/** blockbench-types 에 빠져 있거나 이름이 다른 런타임 속성들 */
export interface BoneMesh extends THREE.Object3D {
	pre_rotation?: THREE.Euler;
	fix_rotation: THREE.Euler;
}
export type TransformChannel = 'rotation' | 'position';
export interface RuntimeKeyframe {
	uuid: string;
	time: number;
	channel: string;
	interpolation: string;
	calc(axis: Axis): number;
	set(axis: Axis, value: number): unknown;
	offset(axis: Axis, amount: number): unknown;
	remove(): void;
	select(): RuntimeKeyframe;
}
export interface RuntimeBoneAnimator {
	uuid: string;
	rotation: RuntimeKeyframe[];
	position: RuntimeKeyframe[];
	rotation_global?: boolean;
	quaternion_interpolation?: boolean;
	getOrMakeKeyframe(channel: TransformChannel): {
		before?: RuntimeKeyframe;
		result: RuntimeKeyframe;
		new_keyframe?: RuntimeKeyframe;
	};
	createKeyframe(
		value: object | null,
		time: number,
		channel: TransformChannel,
		undo?: boolean,
		select?: boolean,
	): RuntimeKeyframe;
	/** 현재 Timeline.time 에서 채널 값. 키프레임이 없으면 false */
	interpolate(channel: TransformChannel): [number, number, number] | false;
}

/** 같은 시간(스냅 반 칸 안)에 있는 키프레임 */
export function keyframeAt(list: RuntimeKeyframe[], time: number): RuntimeKeyframe | undefined {
	const epsilon = Timeline.getStep() / 2 || 0.01;
	return list.find((kf) => Math.abs(kf.time - time) <= epsilon);
}

/**
 * (after, upTo] 구간에 있는 키프레임 중 keep 에 없는 것을 지운다.
 * 녹화·궤적이 새 키프레임으로 덮어쓰는 구간을 비울 때 쓴다.
 */
export function clearKeyframesInRange(
	list: RuntimeKeyframe[],
	after: number,
	upTo: number,
	keep: Set<RuntimeKeyframe>,
): void {
	for (const kf of list.slice()) {
		if (!keep.has(kf) && kf.time > after + 1e-6 && kf.time <= upTo + 1e-6) kf.remove();
	}
}
interface RuntimePreview {
	canvas: HTMLCanvasElement;
	camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
	isOrtho?: boolean;
	camOrtho?: THREE.OrthographicCamera;
}

export function getPreview(): RuntimePreview {
	return Preview.selected as unknown as RuntimePreview;
}

const raycaster = new THREE.Raycaster();

/** 마우스 위치에서 카메라를 지나는 광선. Blockbench 의 Preview.raycast 와 같은 방식으로 계산한다. */
export function getMouseRay(event: { clientX: number; clientY: number }, preview = getPreview()): THREE.Ray {
	const rect = preview.canvas.getBoundingClientRect();
	const ndc = new THREE.Vector2(
		((event.clientX - rect.left) / rect.width) * 2 - 1,
		-((event.clientY - rect.top) / rect.height) * 2 + 1,
	);
	raycaster.setFromCamera(ndc, preview.camera);
	if (preview.isOrtho) {
		raycaster.ray.origin.set(ndc.x, ndc.y, -1).unproject(preview.camera);
	}
	return raycaster.ray.clone();
}

/** 화면 좌표(px)로 투영 */
export function projectToScreen(world: THREE.Vector3, preview = getPreview()): { x: number; y: number; behind: boolean } {
	const rect = preview.canvas.getBoundingClientRect();
	const v = world.clone().project(preview.camera);
	return {
		x: rect.left + ((v.x + 1) / 2) * rect.width,
		y: rect.top + ((1 - v.y) / 2) * rect.height,
		behind: v.z > 1,
	};
}

/** world 점에서 direction 쪽으로 1만큼 갈 때 화면에서 움직이는 픽셀 (끌기 감도 계산용) */
export function screenRate(world: THREE.Vector3, direction: THREE.Vector3): THREE.Vector2 {
	const a = projectToScreen(world);
	const b = projectToScreen(world.clone().add(direction.clone().normalize()));
	return new THREE.Vector2(b.x - a.x, b.y - a.y);
}

/** 마우스가 rate 방향으로 움직인 거리를 단위 길이로. 너무 둔한 방향은 minRate 로 친다 */
export function dragAlong(
	rate: THREE.Vector2,
	start: { x: number; y: number },
	point: { clientX: number; clientY: number },
	minRate = 8,
): number {
	const length = rate.length();
	if (length < 1e-6) return 0;
	const drag = new THREE.Vector2(point.clientX - start.x, point.clientY - start.y);
	return drag.dot(rate) / length / Math.max(length, minRate);
}

export function getCameraDirection(preview = getPreview()): THREE.Vector3 {
	return preview.camera.getWorldDirection(new THREE.Vector3());
}

function wrapNear(angle: number, reference: number): number {
	return angle + TAU * Math.round((reference - angle) / TAU);
}

/**
 * 같은 방향을 나타내는 두 가지 오일러 표현 중 reference 에 더 가까운 것을 고른다.
 * 키프레임 값이 ±180° 근처에서 뒤집히는 것을 막는다.
 * 순서가 ABC 일 때 (a, b, c) 와 (a+π, π-b, c+π) 는 같은 회전이다.
 */
export function closestEuler(euler: THREE.Euler, reference: THREE.Euler): THREE.Euler {
	const [first, middle, last] = euler.order.toLowerCase().split('') as Axis[];
	const alternate = euler.clone();
	alternate[first] += Math.PI;
	alternate[middle] = Math.PI - alternate[middle];
	alternate[last] += Math.PI;

	let best = euler;
	let bestDistance = Infinity;
	for (const candidate of [euler.clone(), alternate]) {
		let distance = 0;
		for (const axis of AXES) {
			candidate[axis] = wrapNear(candidate[axis], reference[axis]);
			distance += Math.abs(candidate[axis] - reference[axis]);
		}
		if (distance < bestDistance) {
			bestDistance = distance;
			best = candidate;
		}
	}
	return best;
}

/**
 * 뼈가 target 회전(부모 기준 로컬, rotation_global 이면 월드)이 되도록 키프레임 값을 고친다.
 * Blockbench 회전 기즈모(animation_transform.js)의 updateRotationKeyframeFromMesh 와 같은 계산이다.
 */
export function writeRotationToKeyframe(
	group: Group,
	animator: RuntimeBoneAnimator,
	keyframe: RuntimeKeyframe,
	target: THREE.Quaternion,
): void {
	const mesh = group.mesh as unknown as BoneMesh;
	const order = mesh.rotation.order;

	const reference = animator.rotation_global
		? new THREE.Euler().setFromQuaternion(mesh.getWorldQuaternion(new THREE.Quaternion()), order)
		: mesh.rotation;
	const desired = closestEuler(new THREE.Euler().setFromQuaternion(target, order), reference);

	const base = mesh.pre_rotation ?? mesh.fix_rotation;
	let values: [number, number, number];
	if (animator.quaternion_interpolation) {
		const q = new THREE.Quaternion().setFromEuler(desired);
		q.premultiply(new THREE.Quaternion().setFromEuler(base).invert());
		const e = new THREE.Euler().setFromQuaternion(q, order);
		values = [e.x, e.y, e.z];
	} else {
		values = [desired.x - base.x, desired.y - base.y, desired.z - base.z];
	}

	AXES.forEach((axis, i) => {
		const difference = Math.trimDeg(Math.radToDeg(values[i]) - keyframe.calc(axis));
		keyframe.offset(axis, Math.roundTo(difference, 4));
	});
}

/** 녹화로 생긴 촘촘한 키프레임 중 직선 보간으로 대신할 수 있는 것을 지운다. 허용 오차는 도(°) 단위. */
export function reduceKeyframes(keyframes: RuntimeKeyframe[], toleranceDeg: number): number {
	if (toleranceDeg <= 0 || keyframes.length < 3) return 0;
	const sorted = keyframes.slice().sort((a, b) => a.time - b.time);
	const value = (kf: RuntimeKeyframe) => AXES.map((axis) => kf.calc(axis));
	const values = sorted.map(value);

	const keep = new Set<number>([0, sorted.length - 1]);
	let anchor = 0;
	for (let i = 1; i < sorted.length - 1; i++) {
		const next = i + 1;
		const t0 = sorted[anchor].time;
		const t1 = sorted[next].time;
		let fits = true;
		for (let j = anchor + 1; j < next && fits; j++) {
			const alpha = t1 === t0 ? 0 : (sorted[j].time - t0) / (t1 - t0);
			for (let a = 0; a < 3; a++) {
				const lerp = values[anchor][a] + (values[next][a] - values[anchor][a]) * alpha;
				if (Math.abs(lerp - values[j][a]) > toleranceDeg) {
					fits = false;
					break;
				}
			}
		}
		if (!fits) {
			keep.add(i);
			anchor = i;
		}
	}

	let removed = 0;
	sorted.forEach((kf, i) => {
		if (!keep.has(i)) {
			kf.remove();
			removed++;
		}
	});
	return removed;
}

/**
 * 애니메이션 모드의 기본 변형 모듈은 transformerMode: 'hidden' 을 보지 않고 기즈모를 띄운다.
 * 기즈모가 보이면 그 위 클릭을 기즈모가 가져가므로, 우리 도구를 쓰는 동안에는 더 높은 우선순위로 숨긴다.
 */
export function hideGizmoForTools(toolIds: string[]): Cleanup {
	const blocker = new TransformerModule('mouse_rig_hide_gizmo', {
		priority: 100,
		condition: () => !!Toolbox.selected && toolIds.includes(Toolbox.selected.id),
		updateGizmo: () => false,
		calculateOffset: () => 0,
	});
	return () => blocker.delete();
}

/**
 * isActive() 동안 뷰포트 카메라 회전(OrbitControls 의 mousedown)을 막는다.
 * 우리 도구는 pointerdown 에서 끌기를 시작하고, mousedown 은 그 뒤에 오므로 여기서 멈추면 카메라가 따라 돌지 않는다.
 * 손잡이처럼 모델 밖을 잡을 때 필요하다 (모델 위를 잡으면 Blockbench 가 원래 카메라를 안 돌린다).
 */
export function blockCameraWhile(isActive: () => boolean): Cleanup {
	const handler = (event: MouseEvent) => {
		if (isActive()) event.stopPropagation();
	};
	document.addEventListener('mousedown', handler, true);
	return () => document.removeEventListener('mousedown', handler, true);
}

/**
 * 도구 상자에 넣은 도구를 지운다.
 * Toolbar.update() 는 조건이 맞지 않는 항목(다른 모드 전용 도구)의 toolbars 목록에서 막대를 빼 버려서,
 * tool.delete() 만 부르면 도구 상자에 버튼이 남는다. 그래서 먼저 직접 뺀다.
 */
export function deleteTool(tool: Tool): void {
	if (Toolbox.selected === tool) (BarItems.move_tool as Tool).select();
	Toolbox.remove(tool);
	tool.delete();
}

/**
 * 도구 막대를 기본 배치로 만든다.
 * BarItem.delete() 는 속한 막대에서 빠지면서 줄어든 배치를 BARS.stored(localStorage)에 저장하는데,
 * 다음에 막대를 만들 때 Blockbench 는 저장된 배치를 쓰고 이미 아는 항목은 다시 넣지 않아서 막대가 비거나 일부만 나온다.
 * 그래서 저장된 배치를 버린다 (이 플러그인 막대를 사용자가 고친 배치도 함께 버려진다).
 */
export function createToolbar(id: string, children: string[]): Toolbar {
	delete (BARS.stored as Record<string, unknown>)[id];
	return new Toolbar(id, { children });
}

/** 막대에서 저장 없이 뺀 뒤 BarItem 을 지운다 (BarItem.delete() 가 막대 배치를 저장하지 않게) */
export function deleteBarItem(item: BarItem): void {
	for (const bar of item.toolbars.slice()) bar.remove(item, false);
	item.delete();
}

/** 도구 막대를 지운다. 항목과의 연결을 먼저 끊어서, 나중에 항목을 지울 때 배치가 저장되지 않게 한다 */
export function disposeToolbar(toolbar: Toolbar): void {
	for (const child of toolbar.children) {
		if (child instanceof BarItem) child.toolbars.remove(toolbar);
	}
	toolbar.children.length = 0;
	toolbar.node.remove();
	delete Toolbars[toolbar.id];
}

/** 현재 선택된 애니메이션 (타입 이름 충돌 때문에 BBAnimation 으로 접근) */
export function selectedAnimation() {
	return BBAnimation.selected;
}
