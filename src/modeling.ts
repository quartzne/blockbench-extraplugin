// 편집 모드 마우스 모델링: 큐브 그리기, 면 밀고 당기기, 큐브 옮기기, 큐브 스탬프 (큐브 접기는 fold.ts)
//
// - 큐브 그리기: 면(또는 빈 곳이면 바닥 y=0)을 누르고 끌어 사각형을 그리고, 놓은 뒤 위아래로 움직여 두께를 정해 클릭
// - 면 밀고 당기기: 큐브 면을 잡고 끌면 그 면 쪽으로 늘어나거나 줄어든다. Shift: 양쪽, Ctrl: 통째로 옮기기
// - 큐브 옮기기: 큐브를 잡고 끌면 잡은 면과 나란히 아무 방향(대각선 포함)으로 옮긴다. Shift: 면 바깥쪽으로
// - 큐브 스탬프: 고른 큐브들을 도장으로 정하고, 표면을 클릭할 때마다 그 자리에 복사해 붙인다
// 새 큐브는 누른 큐브의 뼈(그룹) 안에 들어가므로 그 뼈와 함께 움직인다.

import { desc, plural, tr } from './lang';
import { modelToWorld, rayHitModelPlane, worldDirectionToModel, worldToModel } from './rig';
import {
	type Cleanup,
	type RaycastResult,
	blockCameraWhile,
	createToolbar,
	deleteBarItem,
	deleteTool,
	disposeToolbar,
	dragAlong,
	getCameraDirection,
	getMouseRay,
	screenRate,
} from './util';

type Axis = 0 | 1 | 2;
type Sign = 1 | -1;
type Vec3 = [number, number, number];

/** 큐브 면 이름 → [법선 축, 방향] (큐브 좌표) */
export const FACE_AXES: Record<string, [Axis, Sign]> = {
	east: [0, 1],
	west: [0, -1],
	up: [1, 1],
	down: [1, -1],
	south: [2, 1],
	north: [2, -1],
};
function faceKey(axis: Axis, sign: Sign): string {
	return Object.keys(FACE_AXES).find((key) => FACE_AXES[key][0] === axis && FACE_AXES[key][1] === sign)!;
}

const DRAW_TOOL = 'mouse_rig_draw_cube_tool';
const PUSH_TOOL = 'mouse_rig_push_pull_tool';
const MOVE_TOOL = 'mouse_rig_move_cube_tool';
const STAMP_TOOL = 'mouse_rig_stamp_tool';

/** 도구 막대 "격자" 값 (0 이면 맞춤 없음). 접기 도구도 같이 쓴다 */
export function gridStep(): number {
	const value = Number((BarItems.mouse_rig_model_snap as BarSelect | undefined)?.value);
	return Number.isFinite(value) ? value : 1;
}

function snapRelative(value: number, step: number): number {
	return step > 0 ? Math.round(value / step) * step : Math.roundTo(value, 3);
}

function snapAbsolute(value: number, step: number): number {
	return step > 0 ? Math.round(value / step) * step : Math.roundTo(value, 3);
}

// ---------- 미리보기 선 ----------

/** 뷰포트 맨 위에 그리는 선분 묶음 (가려지지 않는다) */
export class WorldLines {
	private readonly geometry = new THREE.BufferGeometry();
	private readonly material: THREE.LineBasicMaterial;
	private readonly lines: THREE.LineSegments;

	constructor(color: number) {
		this.material = new THREE.LineBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true });
		this.lines = new THREE.LineSegments(this.geometry, this.material);
		this.lines.renderOrder = 1100;
		this.lines.frustumCulled = false;
		this.lines.name = 'mouse_rig_model_preview';
	}

	/** 월드 좌표 선분들 (두 점씩) */
	show(points: THREE.Vector3[]) {
		if (!this.lines.parent) Canvas.scene.add(this.lines);
		Canvas.scene.updateMatrixWorld();
		const positions: number[] = [];
		for (const point of points) positions.push(...Canvas.scene.worldToLocal(point.clone()).toArray());
		this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
	}

	hide() {
		this.lines.parent?.remove(this.lines);
	}

	dispose() {
		this.hide();
		this.geometry.dispose();
		this.material.dispose();
	}
}

/** 모델 좌표 상자의 12개 모서리 (월드 좌표, 두 점씩) */
function boxEdges(toWorld: (model: THREE.Vector3) => THREE.Vector3, min: THREE.Vector3, max: THREE.Vector3) {
	const corner = (i: number) =>
		toWorld(new THREE.Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z));
	const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(corner);
	const pairs = [
		[0, 1], [2, 3], [4, 5], [6, 7],
		[0, 2], [1, 3], [4, 6], [5, 7],
		[0, 4], [1, 5], [2, 6], [3, 7],
	];
	return pairs.flatMap(([a, b]) => [corners[a], corners[b]]);
}

// ---------- 누른 면 ----------

interface Surface {
	cube: Cube | null;
	group: Group | null;
	axis: Axis;
	sign: Sign;
	/** 면이 놓인 축 좌표 (모델 좌표) */
	plane: number;
	/** 누른 점 (모델 좌표, 축 좌표는 plane) */
	point: THREE.Vector3;
}

/** 큐브를 누른 곳의 면. 새 큐브가 들어갈 그룹(누른 큐브의 뼈)의 좌표로 돌려준다 */
function surfaceFromRaycast(data: RaycastResult | false): Surface | null {
	if (!data || data.type !== 'element' || !(data.element instanceof Cube) || !data.intersects?.length) return null;
	const cube = data.element;
	const group = cube.parent instanceof Group ? cube.parent : null;
	const intersect = data.intersects[0];
	const normalWorld = intersect.face
		? intersect.face.normal.clone().transformDirection(intersect.object.matrixWorld)
		: getCameraDirection().negate();
	const normal = worldDirectionToModel(group, normalWorld);
	const size = [Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z)];
	const axis = (size[0] >= size[1] && size[0] >= size[2] ? 0 : size[1] >= size[2] ? 1 : 2) as Axis;
	const sign: Sign = normal.getComponent(axis) >= 0 ? 1 : -1;
	const point = worldToModel(group, intersect.point);
	const unrotated = !cube.rotation || cube.rotation.every((value) => !value);
	const plane = unrotated
		? sign > 0
			? Math.max(cube.from[axis], cube.to[axis])
			: Math.min(cube.from[axis], cube.to[axis])
		: point.getComponent(axis);
	point.setComponent(axis, plane);
	return { cube, group, axis, sign, plane, point };
}

/** 빈 곳: 바닥(y=0, 루트) */
function groundSurface(event: { clientX: number; clientY: number }): Surface | null {
	const point = rayHitModelPlane(null, getMouseRay(event), 1, 0);
	if (!point) return null;
	return { cube: null, group: null, axis: 1, sign: 1, plane: 0, point };
}

function applyDefaultTexture(cube: Cube) {
	if (!Texture.all.length || !Format.single_texture) return;
	const texture = Texture.getDefault();
	if (!texture) return;
	for (const key in cube.faces) {
		if (cube.faces[key as keyof typeof cube.faces].texture !== null) {
			cube.faces[key as keyof typeof cube.faces].texture = texture.uuid;
		}
	}
}

export function setupModelingTools(): Cleanup {
	// ---------- 공통 도구 막대 ----------

	const snapSelect = new BarSelect('mouse_rig_model_snap', {
		name: tr('Grid', '격자'),
		description: desc(
			'Snaps sizes and positions for Draw Cube, Push/Pull Face and Cube Stamp to this step',
			'큐브 그리기·밀고 당기기·스탬프의 크기와 위치를 이 간격에 맞춥니다',
		),
		category: 'edit',
		condition: { modes: ['edit'] },
		value: '1',
		options: {
			'1': tr('1 unit', '1칸'),
			'0.5': tr('0.5 units', '0.5칸'),
			'0.25': tr('0.25 units', '0.25칸'),
			'0': tr('No Snap', '맞춤 없음'),
		},
	});

	const stampPick = new Action('mouse_rig_stamp_pick', {
		name: tr('Use Selection as Stamp', '선택을 도장으로'),
		description: desc(
			'Sets the selected cubes (including cubes in selected groups) as the stamp',
			'지금 고른 큐브들(고른 그룹 안의 큐브 포함)을 도장으로 정합니다',
		),
		icon: 'playlist_add_check',
		category: 'edit',
		condition: () => Modes.edit && Toolbox.selected?.id === STAMP_TOOL,
		click() {
			captureStamp(true);
		},
	});

	const stampAlign = new Toggle('mouse_rig_stamp_align', {
		name: tr('Align to Face', '면 방향 맞추기'),
		description: desc(
			'When on, the stamp is tipped over so its top (+Y) points out of the face it is stamped on (e.g. spikes on a side face)',
			'켜면 도장의 위쪽(+Y)이 찍는 면의 바깥쪽을 향하도록 눕혀서 찍습니다 (옆면에 가시 박기 등)',
		),
		icon: 'screen_rotation',
		category: 'edit',
		condition: () => Modes.edit && Toolbox.selected?.id === STAMP_TOOL,
		default: true,
	});

	// 큐브 접기(fold.ts)도 이 막대를 쓴다. 접기 항목은 나중에 만들어지고, 막대가 갱신될 때 제자리에 들어간다.
	// (선택 상자·슬라이더는 막대 하나에만 들어갈 수 있어서 "격자"를 함께 쓰려면 막대를 같이 써야 한다)
	const toolbar = createToolbar('mouse_rig_model_toolbar', [
		'mouse_rig_model_snap',
		'mouse_rig_stamp_pick',
		'mouse_rig_stamp_align',
		'mouse_rig_fold_mode',
		'mouse_rig_fold_angle_snap',
		'mouse_rig_fold_fill',
	]);

	// ================= 큐브 그리기 =================

	interface DrawState {
		phase: 'rect' | 'height';
		surface: Surface;
		current: THREE.Vector3;
		lo: number[];
		hi: number[];
		thickness: number;
		mouseStart: { x: number; y: number };
		rate: THREE.Vector2;
	}
	let draw: DrawState | null = null;
	const drawPreview = new WorldLines(0x33ccff);

	function inPlaneAxes(axis: Axis): [Axis, Axis] {
		return [((axis + 1) % 3) as Axis, ((axis + 2) % 3) as Axis];
	}

	function rectBounds(s: DrawState) {
		const step = gridStep() || 0;
		const lo = [0, 0, 0];
		const hi = [0, 0, 0];
		for (const i of inPlaneAxes(s.surface.axis)) {
			const a = s.surface.point.getComponent(i);
			const b = s.current.getComponent(i);
			if (step > 0) {
				lo[i] = Math.floor(Math.min(a, b) / step + 1e-6) * step;
				hi[i] = Math.ceil(Math.max(a, b) / step - 1e-6) * step;
				if (hi[i] - lo[i] < step - 1e-6) hi[i] = lo[i] + step;
			} else {
				lo[i] = Math.roundTo(Math.min(a, b), 3);
				hi[i] = Math.roundTo(Math.max(a, b), 3);
				if (hi[i] - lo[i] < 0.01) hi[i] = lo[i] + 1;
			}
		}
		return { lo, hi };
	}

	function drawBox(s: DrawState) {
		const { axis, sign, plane } = s.surface;
		const min = new THREE.Vector3(s.lo[0], s.lo[1], s.lo[2]);
		const max = new THREE.Vector3(s.hi[0], s.hi[1], s.hi[2]);
		min.setComponent(axis, sign > 0 ? plane : plane - s.thickness);
		max.setComponent(axis, sign > 0 ? plane + s.thickness : plane);
		return { min, max };
	}

	function showDrawPreview(s: DrawState) {
		const { min, max } = drawBox(s);
		drawPreview.show(boxEdges((p) => modelToWorld(s.surface.group, p), min, max));
	}

	function startDraw(data: RaycastResult) {
		if (draw?.phase === 'height') {
			finishDraw(false);
			return;
		}
		if (draw) return;
		const event = data.event as MouseEvent;
		const surface = surfaceFromRaycast(data) ?? groundSurface(event);
		if (!surface) return;
		const step = gridStep() || 1;
		draw = {
			phase: 'rect',
			surface,
			current: surface.point.clone(),
			lo: [0, 0, 0],
			hi: [0, 0, 0],
			thickness: step,
			mouseStart: { x: event.clientX, y: event.clientY },
			rate: new THREE.Vector2(),
		};
		Object.assign(draw, rectBounds(draw));
		showDrawPreview(draw);
		document.addEventListener('pointermove', onDrawMove);
		document.addEventListener('pointerup', onDrawUp);
		document.addEventListener('keydown', onDrawKey, true);
	}

	function onDrawMove(event: PointerEvent) {
		const s = draw;
		if (!s) return;
		if (s.phase === 'rect') {
			const hit = rayHitModelPlane(s.surface.group, getMouseRay(event), s.surface.axis, s.surface.plane);
			if (!hit) return;
			s.current = hit;
			Object.assign(s, rectBounds(s));
			const [u, v] = inPlaneAxes(s.surface.axis);
			Blockbench.setCursorTooltip(`${Math.roundTo(s.hi[u] - s.lo[u], 3)} × ${Math.roundTo(s.hi[v] - s.lo[v], 3)}`);
		} else {
			const step = gridStep();
			const raw = (step || 1) + dragAlong(s.rate, s.mouseStart, event);
			s.thickness = Math.max(step || 0.25, snapRelative(raw, step));
			Blockbench.setCursorTooltip(tr(`Thickness ${Math.roundTo(s.thickness, 3)}`, `두께 ${Math.roundTo(s.thickness, 3)}`));
		}
		showDrawPreview(s);
	}

	function onDrawUp(event: PointerEvent) {
		const s = draw;
		if (!s || s.phase !== 'rect') return;
		s.phase = 'height';
		s.mouseStart = { x: event.clientX, y: event.clientY };
		const { axis, sign, plane, group } = s.surface;
		const center = new THREE.Vector3((s.lo[0] + s.hi[0]) / 2, (s.lo[1] + s.hi[1]) / 2, (s.lo[2] + s.hi[2]) / 2);
		center.setComponent(axis, plane);
		const outward = center.clone();
		outward.setComponent(axis, plane + sign);
		const centerWorld = modelToWorld(group, center);
		s.rate = screenRate(centerWorld, modelToWorld(group, outward).sub(centerWorld));
		Blockbench.setCursorTooltip(tr(`Thickness ${Math.roundTo(s.thickness, 3)}`, `두께 ${Math.roundTo(s.thickness, 3)}`));
		Blockbench.showQuickMessage(
			tr('Move the mouse to set the thickness, then click (Enter: confirm, Esc: cancel)', '마우스를 움직여 두께를 정하고 클릭하세요 (Enter: 확정, Esc: 취소)'),
			2500,
		);
	}

	function onDrawKey(event: KeyboardEvent) {
		if (!draw) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			finishDraw(true);
		} else if (event.key === 'Enter' && draw.phase === 'height') {
			event.preventDefault();
			event.stopPropagation();
			finishDraw(false);
		}
	}

	function finishDraw(cancel: boolean) {
		const s = draw;
		if (!s) return;
		draw = null;
		document.removeEventListener('pointermove', onDrawMove);
		document.removeEventListener('pointerup', onDrawUp);
		document.removeEventListener('keydown', onDrawKey, true);
		drawPreview.hide();
		Blockbench.setCursorTooltip();
		if (cancel || s.phase !== 'height') return;

		const { min, max } = drawBox(s);
		const group = s.surface.group;
		Undo.initEdit({ outliner: true, elements: [], selection: true });
		const cube = new Cube({
			name: 'cube',
			from: min.toArray() as Vec3,
			to: max.toArray() as Vec3,
			origin: group ? (group.origin.slice() as Vec3) : [0, 0, 0],
			autouv: Settings.get('autouv') ? 1 : 0,
		} as any).init();
		if (group) cube.addTo(group);
		if (!cube.box_uv) cube.mapAutoUV();
		applyDefaultTexture(cube);
		unselectAllElements();
		cube.select();
		Canvas.updateView({ elements: [cube], element_aspects: { transform: true, geometry: true, faces: true }, selection: true });
		Undo.finishEdit(tr('Draw Cube', '큐브 그리기'), { outliner: true, elements: [cube], selection: true });
	}

	// ================= 면 밀고 당기기 =================

	interface PushState {
		cube: Cube;
		axis: Axis;
		sign: Sign;
		mode: 'resize' | 'both' | 'move';
		start: { x: number; y: number };
		rate: THREE.Vector2;
		last: number;
		oldFrom: number[];
		oldTo: number[];
		oldOrigin: number[];
	}
	let push: PushState | null = null;
	const facePreview = new WorldLines(0xffe14d);

	function cubeModelToWorld(cube: Cube, model: THREE.Vector3) {
		return cube.mesh.localToWorld(model.clone().sub(new THREE.Vector3(cube.origin[0], cube.origin[1], cube.origin[2])));
	}

	/** 큐브 한 면의 네 모서리 (월드 좌표, 선분 두 점씩) */
	function faceOutline(cube: Cube, axis: Axis, sign: Sign) {
		const plane = sign > 0 ? Math.max(cube.from[axis], cube.to[axis]) : Math.min(cube.from[axis], cube.to[axis]);
		const [u, v] = inPlaneAxes(axis);
		const corner = (a: number, b: number) => {
			const p = new THREE.Vector3();
			p.setComponent(axis, plane);
			p.setComponent(u, a ? cube.to[u] : cube.from[u]);
			p.setComponent(v, b ? cube.to[v] : cube.from[v]);
			return cubeModelToWorld(cube, p);
		};
		const c = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
		return [c[0], c[1], c[1], c[2], c[2], c[3], c[3], c[0]];
	}

	function startPush(data: RaycastResult) {
		if (push) return;
		if (data.type !== 'element' || !(data.element instanceof Cube) || !data.face || !FACE_AXES[data.face]) return;
		const event = data.event as MouseEvent;
		const cube = data.element;
		const [axis, sign] = FACE_AXES[data.face];
		const mode = event.ctrlKey || event.metaKey ? 'move' : event.shiftKey ? 'both' : 'resize';

		Undo.initEdit({ elements: [cube] });
		const temp = cube.temp_data as Record<string, unknown>;
		temp.old_size = cube.size();
		temp.oldUVOffset = cube.uv_offset.slice();
		temp.oldCenter = cube.from.map((from, i) => (from + cube.to[i]) / 2);

		const center = new THREE.Vector3(
			(cube.from[0] + cube.to[0]) / 2,
			(cube.from[1] + cube.to[1]) / 2,
			(cube.from[2] + cube.to[2]) / 2,
		);
		center.setComponent(axis, sign > 0 ? Math.max(cube.from[axis], cube.to[axis]) : Math.min(cube.from[axis], cube.to[axis]));
		const outward = center.clone();
		outward.setComponent(axis, center.getComponent(axis) + sign);
		const centerWorld = cubeModelToWorld(cube, center);

		push = {
			cube,
			axis,
			sign,
			mode,
			start: { x: event.clientX, y: event.clientY },
			rate: screenRate(centerWorld, cubeModelToWorld(cube, outward).sub(centerWorld)),
			last: 0,
			oldFrom: cube.from.slice(),
			oldTo: cube.to.slice(),
			oldOrigin: cube.origin.slice(),
		};
		facePreview.show(faceOutline(cube, axis, sign));
		document.addEventListener('pointermove', onPushMove);
		document.addEventListener('pointerup', onPushUp);
		document.addEventListener('keydown', onPushKey, true);
	}

	function onPushMove(event: PointerEvent) {
		const s = push;
		if (!s) return;
		const amount = snapRelative(dragAlong(s.rate, s.start, event), gridStep());
		if (amount === s.last) return;
		s.last = amount;
		const { cube, axis, sign } = s;
		if (s.mode === 'move') {
			cube.from[axis] = s.oldFrom[axis] + amount * sign;
			cube.to[axis] = s.oldTo[axis] + amount * sign;
			cube.origin[axis] = s.oldOrigin[axis] + amount * sign;
			Canvas.updateView({ elements: [cube], element_aspects: { transform: true, geometry: true }, selection: true });
			Blockbench.setCursorTooltip(tr(`Move ${Math.roundTo(amount, 3)}`, `이동 ${Math.roundTo(amount, 3)}`));
		} else {
			cube.resize(amount, axis, s.mode === 'resize' && sign < 0, undefined, s.mode === 'both');
			Blockbench.setCursorTooltip(tr(`Size ${Math.roundTo(cube.size(axis), 3)}`, `크기 ${Math.roundTo(cube.size(axis), 3)}`));
		}
		facePreview.show(faceOutline(cube, axis, sign));
	}

	function onPushUp() {
		finishPush(false);
	}

	function onPushKey(event: KeyboardEvent) {
		if (push && event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			finishPush(true);
		}
	}

	function finishPush(cancel: boolean) {
		const s = push;
		if (!s) return;
		push = null;
		document.removeEventListener('pointermove', onPushMove);
		document.removeEventListener('pointerup', onPushUp);
		document.removeEventListener('keydown', onPushKey, true);
		const temp = s.cube.temp_data as Record<string, unknown>;
		delete temp.old_size;
		delete temp.oldUVOffset;
		delete temp.oldCenter;
		Blockbench.setCursorTooltip();
		if (cancel || s.last === 0) {
			Undo.cancelEdit(true);
		} else {
			Undo.finishEdit(s.mode === 'move' ? tr('Move Cube', '큐브 옮기기') : tr('Push/Pull Face', '면 밀고 당기기'), { elements: [s.cube] });
		}
		Canvas.updateView({ elements: [s.cube], element_aspects: { transform: true, geometry: true }, selection: true });
	}

	/** 밀고 당기기·옮기기 도구: 마우스를 올린 면을 노랗게 표시한다 */
	function hoverFace(event: PointerEvent) {
		const id = Toolbox.selected?.id;
		if (push || moving || (id !== PUSH_TOOL && id !== MOVE_TOOL) || !Project || !Preview.selected) return;
		const hit = Preview.selected.raycast(event);
		if (hit && hit.type === 'element' && hit.element instanceof Cube && hit.face && FACE_AXES[hit.face]) {
			const [axis, sign] = FACE_AXES[hit.face];
			facePreview.show(faceOutline(hit.element, axis, sign));
		} else {
			facePreview.hide();
		}
	}

	// ================= 큐브 옮기기 =================
	// 잡은 면과 나란한 평면(부모 뼈 좌표에서 그 면 법선에 가장 가까운 축의 평면) 위에서 마우스를 따라 옮긴다.
	// 두 축을 한꺼번에 격자에 맞추므로 대각선으로도 옮겨진다. Shift 를 누르고 잡으면 면 바깥쪽 한 축으로 옮긴다.

	interface MoveState {
		cubes: Cube[];
		grabbed: Cube;
		face: [Axis, Sign];
		group: Group | null;
		axis: Axis;
		sign: Sign;
		plane: number;
		start: THREE.Vector3;
		along: boolean;
		mouseStart: { x: number; y: number };
		rate: THREE.Vector2;
		last: THREE.Vector3;
		old: { from: number[]; to: number[]; origin: number[] }[];
	}
	let moving: MoveState | null = null;

	function startMove(data: RaycastResult) {
		if (moving) return;
		if (data.type !== 'element' || !(data.element instanceof Cube) || !data.face || !FACE_AXES[data.face]) return;
		const grabbed = data.element;
		const surface = surfaceFromRaycast(data);
		if (!surface || grabbed.locked) return;
		const event = data.event as MouseEvent;
		// 고른 큐브를 잡으면 고른 큐브가 모두 같이 옮겨진다
		const cubes = (grabbed.selected ? Cube.selected : [grabbed]).filter((cube) => !cube.locked);
		if (!cubes.includes(grabbed)) cubes.push(grabbed);

		Undo.initEdit({ elements: cubes });
		const { group, axis, sign, point } = surface;
		const outward = point.clone();
		outward.setComponent(axis, point.getComponent(axis) + sign);
		const pointWorld = modelToWorld(group, point);
		moving = {
			cubes,
			grabbed,
			face: FACE_AXES[data.face],
			group,
			axis,
			sign,
			plane: point.getComponent(axis),
			start: point.clone(),
			along: event.shiftKey,
			mouseStart: { x: event.clientX, y: event.clientY },
			rate: screenRate(pointWorld, modelToWorld(group, outward).sub(pointWorld)),
			last: new THREE.Vector3(),
			old: cubes.map((cube) => ({ from: cube.from.slice(), to: cube.to.slice(), origin: cube.origin.slice() })),
		};
		facePreview.show(faceOutline(grabbed, moving.face[0], moving.face[1]));
		document.addEventListener('pointermove', onMoveMove);
		document.addEventListener('pointerup', onMoveUp);
		document.addEventListener('keydown', onMoveKey, true);
		window.addEventListener('blur', onMoveUp);
	}

	function onMoveMove(event: PointerEvent) {
		const s = moving;
		if (!s) return;
		const step = gridStep();
		const delta = new THREE.Vector3();
		if (s.along) {
			delta.setComponent(s.axis, snapRelative(dragAlong(s.rate, s.mouseStart, event), step) * s.sign);
		} else {
			const hit = rayHitModelPlane(s.group, getMouseRay(event), s.axis, s.plane);
			if (!hit) return;
			hit.sub(s.start);
			for (const i of inPlaneAxes(s.axis)) delta.setComponent(i, snapRelative(hit.getComponent(i), step));
		}
		if (delta.equals(s.last)) return;
		s.last.copy(delta);

		const limiter = Format.cube_size_limiter && !Settings.get('deactivate_size_limit') ? Format.cube_size_limiter : null;
		s.cubes.forEach((cube, index) => {
			const old = s.old[index];
			for (let i = 0; i < 3; i++) {
				const d = delta.getComponent(i);
				cube.from[i] = old.from[i] + d;
				cube.to[i] = old.to[i] + d;
				cube.origin[i] = old.origin[i] + d;
			}
			limiter?.move(cube);
		});
		Canvas.updateView({ elements: s.cubes, element_aspects: { transform: true, geometry: true }, selection: true });
		facePreview.show(faceOutline(s.grabbed, s.face[0], s.face[1]));
		const amounts = [0, 1, 2].map((i) => Math.roundTo(delta.getComponent(i), 3)).join(', ');
		Blockbench.setCursorTooltip(tr(`Move ${amounts}`, `이동 ${amounts}`));
	}

	function onMoveUp() {
		finishMove(false);
	}

	function onMoveKey(event: KeyboardEvent) {
		if (moving && event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			finishMove(true);
		}
	}

	function finishMove(cancel: boolean) {
		const s = moving;
		if (!s) return;
		moving = null;
		document.removeEventListener('pointermove', onMoveMove);
		document.removeEventListener('pointerup', onMoveUp);
		document.removeEventListener('keydown', onMoveKey, true);
		window.removeEventListener('blur', onMoveUp);
		Blockbench.setCursorTooltip();
		if (cancel || s.last.lengthSq() === 0) {
			Undo.cancelEdit(true);
		} else {
			Undo.finishEdit(tr('Move Cube', '큐브 옮기기'), { elements: s.cubes });
		}
		Canvas.updateView({ elements: s.cubes, element_aspects: { transform: true, geometry: true }, selection: true });
	}

	// ================= 큐브 스탬프 =================

	interface StampData {
		cubes: Record<string, any>[];
		min: THREE.Vector3;
		max: THREE.Vector3;
		rotatable: boolean;
	}
	let stamp: StampData | null = null;
	const stampPreview = new WorldLines(0x5ce65c);

	function copyCube(cube: Cube): Record<string, any> {
		const faces: Record<string, any> = {};
		for (const key in cube.faces) {
			const face = cube.faces[key as keyof typeof cube.faces] as any;
			const copy: Record<string, unknown> = { uv: face.uv.slice(), texture: face.texture };
			for (const property of ['rotation', 'tint', 'cullface']) {
				if (face[property] !== undefined) copy[property] = face[property];
			}
			faces[key] = copy;
		}
		return {
			name: cube.name,
			from: cube.from.slice(),
			to: cube.to.slice(),
			origin: cube.origin.slice(),
			rotation: cube.rotation.slice(),
			inflate: cube.inflate,
			box_uv: cube.box_uv,
			uv_offset: cube.uv_offset.slice(),
			mirror_uv: cube.mirror_uv,
			color: cube.color,
			shade: cube.shade,
			autouv: cube.autouv,
			faces,
		};
	}

	function captureStamp(announce: boolean): boolean {
		const selected = new Set<Cube>(Cube.selected);
		const walk = (group: Group) => {
			for (const child of group.children) {
				if (child instanceof Cube) selected.add(child);
				else if (child instanceof Group) walk(child);
			}
		};
		for (const group of Group.multi_selected ?? []) walk(group);
		if (!selected.size) {
			if (announce) Blockbench.showQuickMessage(tr('Select the cubes to use as the stamp first', '먼저 도장으로 쓸 큐브를 고르세요'), 2000);
			return false;
		}
		const cubes = [...selected];
		const min = new THREE.Vector3(Infinity, Infinity, Infinity);
		const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
		for (const cube of cubes) {
			for (let i = 0; i < 3; i++) {
				min.setComponent(i, Math.min(min.getComponent(i), cube.from[i], cube.to[i]));
				max.setComponent(i, Math.max(max.getComponent(i), cube.from[i], cube.to[i]));
			}
		}
		stamp = {
			cubes: cubes.map(copyCube),
			min,
			max,
			rotatable: cubes.every((cube) => !cube.rotation || cube.rotation.every((value) => !value)),
		};
		Blockbench.showQuickMessage(
			tr(`Stamp: ${plural(cubes.length, 'cube')}. Click a surface to stamp it`, `도장: 큐브 ${cubes.length}개. 표면을 클릭하면 찍힙니다`),
			2000,
		);
		return true;
	}

	/** 도장의 위(+Y)를 면의 바깥쪽(sign·axis)으로 돌리는 90° 단위 회전 */
	function orientation(axis: Axis, sign: Sign): (v: THREE.Vector3) => THREE.Vector3 {
		if (axis === 1) return sign > 0 ? (v) => v.clone() : (v) => new THREE.Vector3(v.x, -v.y, -v.z);
		if (axis === 0) return sign > 0 ? (v) => new THREE.Vector3(v.y, -v.x, v.z) : (v) => new THREE.Vector3(-v.y, v.x, v.z);
		return sign > 0 ? (v) => new THREE.Vector3(v.x, -v.z, v.y) : (v) => new THREE.Vector3(v.x, v.z, -v.y);
	}

	/** 그 면에 찍을 큐브들 (모델 좌표) */
	function planStamp(surface: Surface) {
		const s = stamp;
		if (!s) return null;
		const step = gridStep();
		const rotate = stampAlign.value && s.rotatable ? orientation(surface.axis, surface.sign) : (v: THREE.Vector3) => v.clone();
		const identity = !(stampAlign.value && s.rotatable) || (surface.axis === 1 && surface.sign > 0);
		const center = s.min.clone().add(s.max).multiplyScalar(0.5);

		const transformed = s.cubes.map((data) => {
			const a = rotate(new THREE.Vector3(...(data.from as Vec3)).sub(center));
			const b = rotate(new THREE.Vector3(...(data.to as Vec3)).sub(center));
			return { data, min: a.clone().min(b), max: a.clone().max(b), origin: rotate(new THREE.Vector3(...(data.origin as Vec3)).sub(center)) };
		});
		const totalMin = new THREE.Vector3(Infinity, Infinity, Infinity);
		const totalMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
		for (const t of transformed) {
			totalMin.min(t.min);
			totalMax.max(t.max);
		}

		const offset = new THREE.Vector3();
		for (const i of inPlaneAxes(surface.axis)) {
			const width = totalMax.getComponent(i) - totalMin.getComponent(i);
			const start = snapAbsolute(surface.point.getComponent(i) - width / 2, step);
			offset.setComponent(i, start - totalMin.getComponent(i));
		}
		offset.setComponent(
			surface.axis,
			surface.sign > 0 ? surface.plane - totalMin.getComponent(surface.axis) : surface.plane - totalMax.getComponent(surface.axis),
		);

		const cubes = transformed.map(({ data, min, max, origin }) => {
			const result: Record<string, any> = { ...data, from: min.clone().add(offset).toArray(), to: max.clone().add(offset).toArray(), origin: origin.add(offset).toArray() };
			if (!identity && !data.box_uv) {
				// 면 방향이 바뀌므로 면 UV 도 따라 옮긴다
				const faces: Record<string, any> = {};
				for (const [key, face] of Object.entries(data.faces as Record<string, any>)) {
					const [axis, sign] = FACE_AXES[key];
					const normal = new THREE.Vector3().setComponent(axis, sign);
					const moved = rotate(normal);
					const size = [Math.abs(moved.x), Math.abs(moved.y), Math.abs(moved.z)];
					const newAxis = (size[0] > 0.5 ? 0 : size[1] > 0.5 ? 1 : 2) as Axis;
					faces[faceKey(newAxis, moved.getComponent(newAxis) > 0 ? 1 : -1)] = face;
				}
				result.faces = faces;
			}
			return result;
		});
		return {
			group: surface.group,
			cubes,
			min: totalMin.clone().add(offset),
			max: totalMax.clone().add(offset),
		};
	}

	function stampSurface(data: RaycastResult | false, event: { clientX: number; clientY: number }) {
		return surfaceFromRaycast(data) ?? groundSurface(event);
	}

	function placeStamp(data: RaycastResult) {
		if (!stamp && !captureStamp(false)) {
			Blockbench.showQuickMessage(
				tr(
					'Select the cubes to use as the stamp, then press "Use Selection as Stamp" in the toolbar',
					'도장으로 쓸 큐브를 고른 뒤 도구 막대의 "선택을 도장으로"를 누르세요',
				),
				2500,
			);
			return;
		}
		const event = data.event as MouseEvent;
		const surface = stampSurface(data, event);
		const plan = surface && planStamp(surface);
		if (!plan) return;

		Undo.initEdit({ outliner: true, elements: [], selection: true });
		const textures = new Set(Texture.all.map((texture) => texture.uuid));
		const created = plan.cubes.map((cubeData) => {
			const cube = new Cube(cubeData as any).init();
			if (plan.group) cube.addTo(plan.group);
			for (const key in cube.faces) {
				const face = cube.faces[key as keyof typeof cube.faces];
				if (typeof face.texture === 'string' && !textures.has(face.texture)) face.texture = Texture.getDefault()?.uuid ?? false;
			}
			return cube;
		});
		unselectAllElements();
		for (const cube of created) cube.markAsSelected();
		Canvas.updateView({ elements: created, element_aspects: { transform: true, geometry: true, faces: true, uv: true }, selection: true });
		updateSelection();
		Undo.finishEdit(tr('Cube Stamp', '큐브 스탬프'), { outliner: true, elements: created, selection: true });
	}

	function hoverStamp(event: PointerEvent) {
		if (Toolbox.selected?.id !== STAMP_TOOL || !stamp || !Project || !Preview.selected) {
			stampPreview.hide();
			return;
		}
		const surface = stampSurface(Preview.selected.raycast(event), event);
		const plan = surface && planStamp(surface);
		if (!plan) {
			stampPreview.hide();
			return;
		}
		stampPreview.show(boxEdges((p) => modelToWorld(plan.group, p), plan.min, plan.max));
	}

	// ================= 도구 =================

	const onHover = (event: PointerEvent) => {
		hoverFace(event);
		hoverStamp(event);
	};
	Interface.preview.addEventListener('pointermove', onHover);
	const unblockCamera = blockCameraWhile(() => !!draw || !!push || !!moving);

	const common = {
		category: 'tools',
		modes: ['edit'],
		selectElements: false,
		transformerMode: 'hidden' as const,
		toolbar: 'mouse_rig_model_toolbar',
	};

	const drawTool = new Tool(DRAW_TOOL, {
		...common,
		name: tr('Draw Cube', '큐브 그리기'),
		description: desc(
			'Press and drag on a cube face (or the ground in empty space) to draw a rectangle, release, move the mouse up or down to set the thickness, then click. Esc: cancel',
			'큐브 면(빈 곳이면 바닥)을 누르고 끌어 사각형을 그리고, 놓은 뒤 위아래로 움직여 두께를 정해 클릭합니다. Esc: 취소',
		),
		icon: 'add_box',
		cursor: 'crosshair',
		onCanvasClick: startDraw,
		onUnselect() {
			finishDraw(true);
		},
	});

	const pushTool = new Tool(PUSH_TOOL, {
		...common,
		name: tr('Push/Pull Face', '면 밀고 당기기'),
		description: desc(
			'Grab a cube face and drag to extend or shrink the cube on that side. Shift: both sides, Ctrl: move the whole cube, Esc: cancel',
			'큐브 면을 잡고 끌면 그 면 쪽으로 늘어나거나 줄어듭니다. Shift: 양쪽으로, Ctrl: 통째로 옮기기, Esc: 취소',
		),
		icon: 'unfold_more',
		cursor: 'ns-resize',
		onCanvasClick: startPush,
		onUnselect() {
			finishPush(true);
			facePreview.hide();
		},
	});

	const moveTool = new Tool(MOVE_TOOL, {
		...common,
		name: tr('Move Cube', '큐브 옮기기'),
		description: desc(
			'Grab a cube and drag to move it on the grid in any direction parallel to the grabbed face (diagonals included). Grabbing a selected cube moves all selected cubes. Shift: only out from the face, Esc: cancel',
			'큐브를 잡고 끌면 잡은 면과 나란히 아무 방향(대각선 포함)으로 격자에 맞춰 옮깁니다. 고른 큐브를 잡으면 고른 큐브가 모두 같이 옮겨집니다. Shift: 면 바깥쪽으로, Esc: 취소',
		),
		icon: 'open_with',
		cursor: 'move',
		onCanvasClick: startMove,
		onUnselect() {
			finishMove(true);
			facePreview.hide();
		},
	});

	const stampTool = new Tool(STAMP_TOOL, {
		...common,
		name: tr('Cube Stamp', '큐브 스탬프'),
		description: desc(
			'Set the selected cubes as the stamp (toolbar), then click surfaces to paste a copy at each spot',
			'고른 큐브들을 도장으로 정하고(도구 막대), 표면을 클릭할 때마다 그 자리에 복사해 붙입니다',
		),
		icon: 'library_add',
		cursor: 'copy',
		onCanvasClick: placeStamp,
		onSelect() {
			if (!stamp) captureStamp(false);
		},
		onUnselect() {
			stampPreview.hide();
		},
	});

	const tools = [drawTool, pushTool, moveTool, stampTool];
	for (const tool of tools) Toolbox.add(tool);

	return () => {
		finishDraw(true);
		finishPush(true);
		finishMove(true);
		Interface.preview.removeEventListener('pointermove', onHover);
		unblockCamera();
		for (const tool of tools) deleteTool(tool);
		drawPreview.dispose();
		facePreview.dispose();
		stampPreview.dispose();
		disposeToolbar(toolbar);
		deleteBarItem(snapSelect);
		deleteBarItem(stampPick);
		deleteBarItem(stampAlign);
	};
}
