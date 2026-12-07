// 편집 모드: 큐브 접기
//
// 1. 큐브 면을 누르고 끌어 접는 선을 긋는다. 그냥 클릭하면 면의 긴 쪽에 수직인 선이 된다. 끝점은 격자에 맞추고,
//    가로·세로·45° 근처면 그 방향에 딱 맞춘다.
// 2. 선 한쪽을 누르고 끌면 그쪽이 선을 경첩 삼아 접힌다. 놓으면 확정, Esc 는 취소.
//
// - 선이 비스듬하면(두께 0 판을 종이접기처럼 접을 때 등) 큐브로는 삼각형을 만들 수 없으므로,
//   격자 칸마다 가운데가 선의 어느 쪽인지 보고 계단 모양 조각으로 나눈다.
// - 조각의 면 UV 는 원래 큐브 면에서 그 조각 자리만큼 잘라 준다 (박스 UV 큐브는 면별 UV 로 바꾼다).
// - 도구 막대 "접은 쪽"
//   큐브 돌리기: 접힌 조각 큐브에 회전을 준다. 경첩은 접히는 쪽(안쪽) 면이고, 두께가 있으면 바깥 모서리 틈을 계단 큐브로 채운다.
//   새 뼈에 넣기: 접는 선에 관절(그룹)을 만들어 접힌 조각을 넣고 각도는 그 뼈의 회전으로 준다. 경첩은 두께 가운데.
// - 고른 큐브를 누르면 고른 큐브가 모두 같은 선으로 접힌다 (같은 방향으로 놓인 큐브만).

import { desc, tr } from './lang';
import { FACE_AXES, WorldLines, gridStep } from './modeling';
import { createBoneGroup, worldDirectionToModel, worldToModel } from './rig';
import {
	type Cleanup,
	type RaycastResult,
	blockCameraWhile,
	deleteBarItem,
	deleteTool,
	dragAlong,
	getMouseRay,
	projectToScreen,
} from './util';

type Axis = 0 | 1 | 2;
type Sign = 1 | -1;
type Vec3 = [number, number, number];
type UV = [number, number, number, number];
type FaceKey = 'north' | 'east' | 'south' | 'west' | 'up' | 'down';
type FoldMode = 'rotate' | 'bone';

const FOLD_TOOL = 'mouse_rig_fold_tool';
const EPS = 1e-6;
/** 이만큼(px) 끌지 않으면 클릭으로 보고 긴 쪽에 수직인 선을 쓴다 */
const MIN_CREASE_PX = 5;
/** 접는 각도 감도의 하한 (px/라디안) */
const MIN_RATE = 80;
/** 두께 0 판을 접을 때 경첩을 띄우는 거리. 반 넘게 접어 겹친 면이 깜빡이지 않게 한다 */
const PLANE_GAP = 0.01;
/** 큐브 하나를 계단 조각으로 나눌 때 조각 수 상한. 넘으면 칸을 두 배로 키운다 */
const MAX_PIECES = 128;

const FACE_KEYS: FaceKey[] = ['north', 'east', 'south', 'west', 'up', 'down'];

/**
 * 면 UV 의 가로(s)·세로(t) 가 따라가는 큐브 축과, 그 축을 to → from 으로 가는지.
 * Blockbench 의 setShape 꼭짓점 순서(꼭짓점 0→1 이 UV 가로, 0→2 가 세로)에서 읽었다.
 */
const FACE_PARAMS: Record<FaceKey, [[Axis, boolean], [Axis, boolean]]> = {
	east: [[2, true], [1, true]],
	west: [[2, false], [1, true]],
	up: [[0, false], [2, false]],
	down: [[0, false], [2, true]],
	south: [[0, false], [1, true]],
	north: [[0, true], [1, true]],
};

// ---------- 수학 ----------

function inPlaneAxes(axis: Axis): [Axis, Axis] {
	return [((axis + 1) % 3) as Axis, ((axis + 2) % 3) as Axis];
}

function dominantAxis(v: THREE.Vector3): Axis {
	const x = Math.abs(v.x);
	const y = Math.abs(v.y);
	const z = Math.abs(v.z);
	return x >= y && x >= z ? 0 : y >= z ? 1 : 2;
}

function round4(value: number): number {
	const rounded = Math.roundTo(value, 4);
	return rounded === 0 ? 0 : rounded;
}

function lerp(a: number, b: number, f: number): number {
	return a + (b - a) * f;
}

function toVec3(v: THREE.Vector3): Vec3 {
	return [round4(v.x), round4(v.y), round4(v.z)];
}

function eulerOrder(): THREE.Euler['order'] {
	return (Format.euler_order || 'ZYX') as THREE.Euler['order'];
}

function quatFromDegrees(rotation: ArrayLike<number>): THREE.Quaternion {
	const euler = new THREE.Euler(
		Math.degToRad(rotation[0]),
		Math.degToRad(rotation[1]),
		Math.degToRad(rotation[2]),
		eulerOrder(),
	);
	return new THREE.Quaternion().setFromEuler(euler);
}

function degreesFromQuat(q: THREE.Quaternion): Vec3 {
	const e = new THREE.Euler().setFromQuaternion(q, eulerOrder());
	return [round4(Math.radToDeg(e.x)), round4(Math.radToDeg(e.y)), round4(Math.radToDeg(e.z))];
}

interface Box {
	min: THREE.Vector3;
	max: THREE.Vector3;
}

function boxOf(from: ArrayLike<number>, to: ArrayLike<number>): Box {
	return {
		min: new THREE.Vector3(Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.min(from[2], to[2])),
		max: new THREE.Vector3(Math.max(from[0], to[0]), Math.max(from[1], to[1]), Math.max(from[2], to[2])),
	};
}

function boxCenter(box: Box): THREE.Vector3 {
	return box.min.clone().add(box.max).multiplyScalar(0.5);
}

function boxVolume(box: Box): number {
	const size = box.max.clone().sub(box.min);
	return Math.max(size.x, EPS) * Math.max(size.y, EPS) * Math.max(size.z, EPS);
}

/** lo 부터 step 간격, 마지막은 hi 에서 자른 칸 경계 */
function gridEdges(lo: number, hi: number, step: number): number[] {
	const out = [lo];
	let x = lo;
	while (x + step < hi - EPS) {
		x += step;
		out.push(x);
	}
	out.push(hi);
	return out;
}

/** 큐브 뼈대: 회전·위치 계산의 기준 좌표계가 되는 부모 (뼈 리그가 아닌 형식은 루트) */
function frameOf(node: OutlinerNode): Group | null {
	return Format.bone_rig && node.parent instanceof Group ? node.parent : null;
}

// ---------- 큐브 좌표 (from/to 가 쓰는 좌표. 메시 로컬은 여기서 origin 을 뺀 것) ----------

function cubeOrigin(cube: Cube): THREE.Vector3 {
	return new THREE.Vector3(cube.origin[0], cube.origin[1], cube.origin[2]);
}

function cubeToWorld(cube: Cube, p: THREE.Vector3): THREE.Vector3 {
	return cube.mesh.localToWorld(p.clone().sub(cubeOrigin(cube)));
}

function worldToCube(cube: Cube, w: THREE.Vector3): THREE.Vector3 {
	return cube.mesh.worldToLocal(w.clone()).add(cubeOrigin(cube));
}

function cubeDirectionToWorld(cube: Cube, d: THREE.Vector3): THREE.Vector3 {
	return d.clone().applyQuaternion(cube.mesh.getWorldQuaternion(new THREE.Quaternion())).normalize();
}

function worldDirectionToCube(cube: Cube, d: THREE.Vector3): THREE.Vector3 {
	return d.clone().applyQuaternion(cube.mesh.getWorldQuaternion(new THREE.Quaternion()).invert()).normalize();
}

/** 마우스 광선과 큐브 좌표 평면(axis 좌표 = value)의 교점 */
function rayHitCubePlane(cube: Cube, ray: THREE.Ray, axis: Axis, value: number): THREE.Vector3 | null {
	const origin = worldToCube(cube, ray.origin);
	const direction = worldToCube(cube, ray.origin.clone().add(ray.direction)).sub(origin);
	const component = direction.getComponent(axis);
	if (Math.abs(component) < 1e-9) return null;
	const t = (value - origin.getComponent(axis)) / component;
	if (t < 0) return null;
	return origin.addScaledVector(direction, t);
}

// ---------- UV ----------

/**
 * 면 UV [a,b,c,d] 에서 면의 일부 [s0,s1]×[t0,t1] (면 가로·세로 비율) 에 해당하는 UV.
 * 면 UV 회전(90° 단위)은 Blockbench updateUV 가 꼭짓점 UV 를 돌리는 방식과 같게 푼다.
 */
function sliceUv(uv: ArrayLike<number>, rotation: number, s0: number, s1: number, t0: number, t1: number): UV {
	const [a, b, c, d] = [uv[0], uv[1], uv[2], uv[3]];
	switch ((((rotation || 0) % 360) + 360) % 360) {
		case 90:
			return [lerp(a, c, t0), lerp(d, b, s1), lerp(a, c, t1), lerp(d, b, s0)];
		case 180:
			return [lerp(c, a, s1), lerp(d, b, t1), lerp(c, a, s0), lerp(d, b, t0)];
		case 270:
			return [lerp(c, a, t1), lerp(b, d, s0), lerp(c, a, t0), lerp(b, d, s1)];
		default:
			return [lerp(a, c, s0), lerp(b, d, t0), lerp(a, c, s1), lerp(b, d, t1)];
	}
}

interface CubeSnapshot {
	name: string;
	from: Vec3;
	to: Vec3;
	faces: Record<FaceKey, { uv: number[]; rotation: number }>;
	copy: Record<string, any>;
}

function snapshotOf(cube: Cube): CubeSnapshot {
	const faces = {} as CubeSnapshot['faces'];
	for (const key of FACE_KEYS) {
		const face = cube.faces[key];
		faces[key] = { uv: face.uv.slice(0, 4), rotation: face.rotation || 0 };
	}
	return {
		name: cube.name,
		from: cube.from.slice() as Vec3,
		to: cube.to.slice() as Vec3,
		faces,
		copy: cube.getUndoCopy() as Record<string, any>,
	};
}

/** 조각 상자를 원래 큐브와 같은 방향(from > to 인 축 포함)의 from/to 로 */
function orient(snapshot: CubeSnapshot, box: Box): { from: Vec3; to: Vec3 } {
	const from: Vec3 = [0, 0, 0];
	const to: Vec3 = [0, 0, 0];
	for (let a = 0; a < 3; a++) {
		const lo = round4(box.min.getComponent(a));
		const hi = round4(box.max.getComponent(a));
		if (snapshot.from[a] <= snapshot.to[a]) {
			from[a] = lo;
			to[a] = hi;
		} else {
			from[a] = hi;
			to[a] = lo;
		}
	}
	return { from, to };
}

/** 원래 큐브의 각 면에서 조각(from/to) 자리만큼 잘라 낸 UV. 원래 큐브 밖(모서리 채우기)은 가장자리에 맞춘다 */
function sliceFaces(snapshot: CubeSnapshot, from: Vec3, to: Vec3): Record<FaceKey, UV> {
	const param = (axis: Axis, reversed: boolean, value: number): number | null => {
		const f = snapshot.from[axis];
		const t = snapshot.to[axis];
		if (Math.abs(t - f) < EPS) return null;
		return Math.clamp(reversed ? (t - value) / (t - f) : (value - f) / (t - f), 0, 1);
	};
	const out = {} as Record<FaceKey, UV>;
	for (const key of FACE_KEYS) {
		const [[sa, sr], [ta, tr]] = FACE_PARAMS[key];
		const s0 = param(sa, sr, sr ? to[sa] : from[sa]) ?? 0;
		const s1 = param(sa, sr, sr ? from[sa] : to[sa]) ?? 1;
		const t0 = param(ta, tr, tr ? to[ta] : from[ta]) ?? 0;
		const t1 = param(ta, tr, tr ? from[ta] : to[ta]) ?? 1;
		const face = snapshot.faces[key];
		out[key] = sliceUv(face.uv, face.rotation, s0, s1, t0, t1).map(round4) as UV;
	}
	return out;
}

// ---------- 접는 선 ----------

/** 접는 선 (누른 큐브의 큐브 좌표) */
interface Crease {
	cube: Cube;
	/** 누른 면의 법선 축과 방향 */
	axis: Axis;
	sign: Sign;
	/** 선 위의 한 점 (누른 면 위) */
	point: THREE.Vector3;
	/** 선 방향 */
	dir: THREE.Vector3;
	/** 자르는 면의 법선 = dir × 면 법선. 이 방향이 + 쪽이다 */
	cut: THREE.Vector3;
	targets: Cube[];
}

/** 같은 선의 월드 좌표 (큐브를 고치기 전에 구해 둔다) */
interface CreaseWorld {
	point: THREE.Vector3;
	dir: THREE.Vector3;
	cut: THREE.Vector3;
	normal: THREE.Vector3;
}

function facePlane(cube: Cube, axis: Axis, sign: Sign): number {
	return sign > 0 ? Math.max(cube.from[axis], cube.to[axis]) : Math.min(cube.from[axis], cube.to[axis]);
}

function faceCorners(cube: Cube, axis: Axis, sign: Sign): THREE.Vector3[] {
	const [u, v] = inPlaneAxes(axis);
	const { min, max } = boxOf(cube.from, cube.to);
	const plane = facePlane(cube, axis, sign);
	return [
		[0, 0],
		[1, 0],
		[1, 1],
		[0, 1],
	].map(([a, b]) => {
		const p = new THREE.Vector3();
		p.setComponent(axis, plane);
		p.setComponent(u, (a ? max : min).getComponent(u));
		p.setComponent(v, (b ? max : min).getComponent(v));
		return p;
	});
}

function sideOf(crease: Crease, p: THREE.Vector3): number {
	return crease.cut.dot(p.clone().sub(crease.point));
}

/** 누른 면에서 선의 keep 쪽 다각형 (큐브 좌표) */
function clipFace(crease: Crease, keep: Sign): THREE.Vector3[] {
	const corners = faceCorners(crease.cube, crease.axis, crease.sign);
	const out: THREE.Vector3[] = [];
	corners.forEach((a, i) => {
		const b = corners[(i + 1) % corners.length];
		const sa = keep * sideOf(crease, a);
		const sb = keep * sideOf(crease, b);
		if (sa >= -EPS) out.push(a.clone());
		if ((sa > EPS && sb < -EPS) || (sa < -EPS && sb > EPS)) out.push(a.clone().lerp(b, sa / (sa - sb)));
	});
	return out;
}

/** 선이 면을 가로지르는 두 점 (큐브 좌표) */
function creaseEnds(crease: Crease): [THREE.Vector3, THREE.Vector3] | null {
	const corners = faceCorners(crease.cube, crease.axis, crease.sign);
	const points: THREE.Vector3[] = [];
	corners.forEach((a, i) => {
		const b = corners[(i + 1) % corners.length];
		const sa = sideOf(crease, a);
		const sb = sideOf(crease, b);
		if (Math.abs(sa) <= 1e-6) points.push(a.clone());
		else if (Math.abs(sb) > 1e-6 && sa * sb < 0) points.push(a.clone().lerp(b, sa / (sa - sb)));
	});
	let best: [THREE.Vector3, THREE.Vector3] | null = null;
	let bestDistance = 1e-6;
	for (let i = 0; i < points.length; i++) {
		for (let j = i + 1; j < points.length; j++) {
			const distance = points[i].distanceTo(points[j]);
			if (distance > bestDistance) {
				bestDistance = distance;
				best = [points[i], points[j]];
			}
		}
	}
	return best;
}

/** 면 위의 점을 큐브 모서리 기준 격자에 맞춘다 */
function snapOnFace(cube: Cube, axis: Axis, sign: Sign, p: THREE.Vector3): THREE.Vector3 {
	const step = gridStep();
	const { min } = boxOf(cube.from, cube.to);
	const out = p.clone();
	for (const i of inPlaneAxes(axis)) {
		const lo = min.getComponent(i);
		const value = p.getComponent(i);
		out.setComponent(i, step > 0 ? lo + Math.round((value - lo) / step) * step : Math.roundTo(value, 3));
	}
	out.setComponent(axis, facePlane(cube, axis, sign));
	return out;
}

/**
 * start → end 로 그은 선. end 가 없으면 면의 긴 쪽에 수직인 선.
 * axisOnly 면 가로·세로로만, 아니면 가로·세로·45° 근처(5° 안)를 그 방향에 맞춘다. 선이 면을 가로지르지 않으면 null.
 */
function makeCrease(
	cube: Cube,
	axis: Axis,
	sign: Sign,
	start: THREE.Vector3,
	end: THREE.Vector3 | null,
	axisOnly: boolean,
	targets: Cube[],
): Crease | null {
	const [u, v] = inPlaneAxes(axis);
	const { min, max } = boxOf(cube.from, cube.to);
	const dir = new THREE.Vector3();
	if (!end) {
		const uLonger = max.getComponent(u) - min.getComponent(u) >= max.getComponent(v) - min.getComponent(v);
		dir.setComponent(uLonger ? v : u, 1);
	} else {
		let angle = Math.atan2(end.getComponent(v) - start.getComponent(v), end.getComponent(u) - start.getComponent(u));
		const step = axisOnly ? Math.PI / 2 : Math.PI / 4;
		const snapped = Math.round(angle / step) * step;
		if (axisOnly || Math.abs(snapped - angle) < Math.degToRad(5)) angle = snapped;
		const cos = Math.cos(angle);
		const sin = Math.sin(angle);
		dir.setComponent(u, Math.abs(cos) < 1e-9 ? 0 : cos);
		dir.setComponent(v, Math.abs(sin) < 1e-9 ? 0 : sin);
		dir.normalize();
	}
	const normal = new THREE.Vector3().setComponent(axis, sign);
	const cut = new THREE.Vector3().crossVectors(dir, normal).normalize();
	const crease: Crease = { cube, axis, sign, point: start.clone(), dir, cut, targets };
	const sides = faceCorners(cube, axis, sign).map((corner) => sideOf(crease, corner));
	if (!sides.some((s) => s > 1e-4) || !sides.some((s) => s < -1e-4)) return null;
	return crease;
}

function creaseWorld(crease: Crease): CreaseWorld {
	const { cube } = crease;
	return {
		point: cubeToWorld(cube, crease.point),
		dir: cubeDirectionToWorld(cube, crease.dir),
		cut: cubeDirectionToWorld(cube, crease.cut),
		normal: cubeDirectionToWorld(cube, new THREE.Vector3().setComponent(crease.axis, crease.sign)),
	};
}

/**
 * 경첩 위치 (누른 큐브의 큐브 좌표). 새 뼈는 두께 가운데, 큐브 돌리기는 접히는 쪽(안쪽) 면.
 * θ>0 은 누른 면의 바깥쪽(법선 쪽)으로 접는다. 선 위에서 큐브 가운데에 가장 가까운 점을 쓴다 (관절이 부위 가운데에 오게).
 */
function hingeLocal(crease: Crease, mode: FoldMode, thetaSign: Sign): THREE.Vector3 {
	const { cube, axis } = crease;
	const box = boxOf(cube.from, cube.to);
	const lo = box.min.getComponent(axis);
	const hi = box.max.getComponent(axis);
	const hinge = crease.point.clone();
	if (mode === 'bone') {
		hinge.setComponent(axis, (lo + hi) / 2);
	} else {
		const toward = thetaSign * crease.sign;
		hinge.setComponent(axis, toward > 0 ? hi : lo);
		if (hi - lo < EPS) hinge.setComponent(axis, hinge.getComponent(axis) + toward * PLANE_GAP);
	}
	hinge.addScaledVector(crease.dir, crease.dir.dot(boxCenter(box).sub(hinge)));
	return hinge;
}

// ---------- 조각 나누기 ----------

/** 곧은 선(큐브 축에 수직)으로 자를 때. 모서리 채우기에 쓴다 */
interface StraightCut {
	cutAxis: Axis;
	at: number;
	thickAxis: Axis;
	/** 접히는 쪽이 cutAxis 의 + 쪽인지 */
	flapDir: Sign;
	/** 누른 면의 바깥쪽이 thickAxis 의 + 쪽인지 */
	faceDir: Sign;
}

interface TargetPlan {
	cube: Cube;
	parent: Group | null;
	origin: THREE.Vector3;
	quat: THREE.Quaternion;
	snapshot: CubeSnapshot;
	/** 조각에 면별 UV 를 줄 수 있는지 (박스 UV 만 되는 형식이면 false) */
	perFace: boolean;
	base: Box[];
	flap: Box[];
	straight: StraightCut | null;
	/** 계단으로 나눴으면 그 칸 크기 */
	step: number;
}

interface Rect {
	flap: boolean;
	q0: number;
	q1: number;
	r0: number;
	r1: number;
}

/**
 * 비스듬한 선으로 자른 면을 격자 칸 계단으로 나눈다. 칸 가운데가 어느 쪽인지로 칸을 가르고,
 * 줄마다 이어진 칸을 묶은 뒤 위아래로 같은 칸 묶음을 합친다. 가로줄·세로줄 중 조각이 적은 쪽을 쓴다.
 */
function rasterize(box: Box, i: Axis, j: Axis, isFlap: (p: THREE.Vector3) => boolean, startStep: number) {
	let step = startStep;
	for (let tries = 0; ; tries++) {
		let best: { r: Axis; q: Axis; rects: Rect[] } | null = null;
		for (const [r, q] of [
			[i, j],
			[j, i],
		] as [Axis, Axis][]) {
			const rows = gridEdges(box.min.getComponent(r), box.max.getComponent(r), step);
			const cols = gridEdges(box.min.getComponent(q), box.max.getComponent(q), step);
			const probe = boxCenter(box);
			const rects: Rect[] = [];
			let open = new Map<string, Rect>();
			for (let b = 0; b < rows.length - 1; b++) {
				probe.setComponent(r, (rows[b] + rows[b + 1]) / 2);
				const runs: { flap: boolean; q0: number; q1: number }[] = [];
				for (let c = 0; c < cols.length - 1; c++) {
					probe.setComponent(q, (cols[c] + cols[c + 1]) / 2);
					const flap = isFlap(probe);
					const last = runs[runs.length - 1];
					if (last && last.flap === flap) last.q1 = cols[c + 1];
					else runs.push({ flap, q0: cols[c], q1: cols[c + 1] });
				}
				const next = new Map<string, Rect>();
				for (const run of runs) {
					const key = `${run.flap}:${run.q0}:${run.q1}`;
					let rect = open.get(key);
					if (rect) {
						rect.r1 = rows[b + 1];
					} else {
						rect = { ...run, r0: rows[b], r1: rows[b + 1] };
						rects.push(rect);
					}
					next.set(key, rect);
				}
				open = next;
			}
			if (!best || rects.length < best.rects.length) best = { r, q, rects };
		}
		if (best!.rects.length <= MAX_PIECES || tries >= 6) {
			const base: Box[] = [];
			const flap: Box[] = [];
			for (const rect of best!.rects) {
				const piece = { min: box.min.clone(), max: box.max.clone() };
				piece.min.setComponent(best!.r, rect.r0);
				piece.max.setComponent(best!.r, rect.r1);
				piece.min.setComponent(best!.q, rect.q0);
				piece.max.setComponent(best!.q, rect.q1);
				(rect.flap ? flap : base).push(piece);
			}
			return { base, flap, step };
		}
		step *= 2;
	}
}

/** 한 큐브를 선으로 나눈 계획. 큐브가 누른 면과 같은 방향으로 놓여 있지 않으면 null */
function planTarget(cube: Cube, flapSign: Sign, world: CreaseWorld, startStep: number): TargetPlan | null {
	if (cube.stretch.some((value) => value !== 1)) return null;
	const point = worldToCube(cube, world.point);
	const cut = worldDirectionToCube(cube, world.cut);
	const normal = worldDirectionToCube(cube, world.normal);
	const k = dominantAxis(normal);
	if (Math.abs(normal.getComponent(k)) < 0.999 || Math.abs(cut.getComponent(k)) > 1e-3) return null;
	cut.setComponent(k, 0).normalize();

	const [i, j] = inPlaneAxes(k);
	const box = boxOf(cube.from, cube.to);
	const isFlap = (p: THREE.Vector3) => flapSign * cut.dot(p.clone().sub(point)) > 1e-5;
	let base: Box[] = [];
	let flap: Box[] = [];
	let straight: StraightCut | null = null;
	let step = 0;

	const straightAxis =
		Math.abs(cut.getComponent(i)) > 1 - 1e-6 ? i : Math.abs(cut.getComponent(j)) > 1 - 1e-6 ? j : null;
	if (straightAxis !== null) {
		const a = straightAxis;
		const at = point.getComponent(a);
		straight = {
			cutAxis: a,
			at,
			thickAxis: k,
			flapDir: (Math.sign(cut.getComponent(a)) * flapSign) as Sign,
			faceDir: normal.getComponent(k) > 0 ? 1 : -1,
		};
		const pieces: Box[] = [];
		if (at > box.min.getComponent(a) + EPS && at < box.max.getComponent(a) - EPS) {
			pieces.push({ min: box.min.clone(), max: box.max.clone().setComponent(a, at) });
			pieces.push({ min: box.min.clone().setComponent(a, at), max: box.max.clone() });
		} else {
			pieces.push(box);
		}
		for (const piece of pieces) (isFlap(boxCenter(piece)) ? flap : base).push(piece);
	} else {
		({ base, flap, step } = rasterize(box, i, j, isFlap, startStep));
	}

	return {
		cube,
		parent: frameOf(cube),
		origin: cubeOrigin(cube),
		quat: quatFromDegrees(cube.rotation),
		snapshot: snapshotOf(cube),
		perFace: !cube.box_uv || !!Format.optional_box_uv,
		base,
		flap,
		straight,
		step,
	};
}

/** 새 조각 큐브의 데이터 (원래 큐브를 바탕으로 자리와 UV 만 바꾼다) */
function pieceData(plan: TargetPlan, from: Vec3, to: Vec3, name: string): Record<string, any> {
	const copy = plan.snapshot.copy;
	const data: Record<string, any> = { ...copy, name, from, to };
	delete data.uuid;
	if (plan.perFace) {
		const uvs = sliceFaces(plan.snapshot, from, to);
		data.box_uv = false;
		data.faces = Object.fromEntries(FACE_KEYS.map((key) => [key, { ...copy.faces[key], uv: uvs[key] }]));
	}
	return data;
}

/** 원래 큐브를 조각 하나로 바꾼다 */
function reshapeInPlace(plan: TargetPlan, from: Vec3, to: Vec3) {
	const data: Record<string, any> = { from, to };
	if (plan.perFace) {
		const uvs = sliceFaces(plan.snapshot, from, to);
		data.box_uv = false;
		data.faces = Object.fromEntries(FACE_KEYS.map((key) => [key, { uv: uvs[key] }]));
	}
	plan.cube.extend(data);
}

function foldBoneName(cube: Cube): string {
	const parent = cube.parent instanceof Group ? cube.parent : null;
	const base = (parent ? parent.name : cube.name).replace(/_fold\d*$/, '') || 'bone';
	return `${base}_fold`;
}

function polygonEdges(points: THREE.Vector3[]): THREE.Vector3[] {
	return points.flatMap((p, i) => [p, points[(i + 1) % points.length]]);
}

// ---------- 도구 ----------

interface FlapCube {
	cube: Cube;
	parent: Group | null;
	from: Vec3;
	to: Vec3;
	origin: THREE.Vector3;
	quat: THREE.Quaternion;
}

interface CreaseDrag {
	phase: 'crease';
	cube: Cube;
	axis: Axis;
	sign: Sign;
	start: THREE.Vector3;
	end: THREE.Vector3 | null;
	screen: { x: number; y: number };
	targets: Cube[];
}

interface Picking {
	phase: 'pick';
	crease: Crease;
	world: CreaseWorld;
	/** 선분 (월드 좌표, 미리보기) */
	segment: THREE.Vector3[];
	hoverSide: Sign | 0;
}

interface Folding {
	phase: 'fold';
	crease: Crease;
	world: CreaseWorld;
	segment: THREE.Vector3[];
	mode: FoldMode;
	plans: TargetPlan[];
	created: Cube[];
	results: Cube[];
	flaps: FlapCube[];
	/** 새 뼈로 옮긴 원래 큐브와 원래 부모 (취소할 때 되돌린다) */
	moved: { cube: Cube; parent: Group | null }[];
	group: Group | null;
	axisWorld: THREE.Vector3;
	/** 경첩 (월드). θ>0, θ<0 일 때 */
	hinges: { pos: THREE.Vector3; neg: THREE.Vector3 };
	start: { x: number; y: number };
	rate: THREE.Vector2;
	theta: number;
}

type FoldState = CreaseDrag | Picking | Folding;

export function setupFoldTool(): Cleanup {
	let state: FoldState | null = null;
	const creaseLine = new WorldLines(0xffe14d);
	const sideLines = new WorldLines(0x33ccff);

	// 설정은 모델링 도구 막대(modeling.ts)에 들어가 "격자"를 같이 쓰고, 접기 도구를 골랐을 때만 보인다
	const onlyFold = () => Modes.edit && Toolbox.selected?.id === FOLD_TOOL;

	const modeSelect = new BarSelect('mouse_rig_fold_mode', {
		name: tr('Folded Side', '접은 쪽'),
		description: desc(
			'Rotate Cubes: rotates the folded piece cubes. Put in New Bone: creates a joint (group) on the fold line, puts the folded pieces in it and rotates that bone (so it can be folded and unfolded again in animations)',
			'큐브 돌리기: 접힌 조각 큐브를 돌립니다. 새 뼈에 넣기: 접는 선에 관절(그룹)을 만들어 접힌 조각을 넣고 그 뼈를 돌립니다 (애니메이션에서 다시 접었다 펼 수 있음)',
		),
		category: 'edit',
		condition: onlyFold,
		value: 'rotate',
		options: {
			rotate: tr('Rotate Cubes', '큐브 돌리기'),
			bone: tr('Put in New Bone', '새 뼈에 넣기'),
		},
	});

	const angleSelect = new BarSelect('mouse_rig_fold_angle_snap', {
		name: tr('Fold Angle', '접는 각도'),
		description: desc('Snaps the fold angle to this step', '접는 각도를 이 간격에 맞춥니다'),
		category: 'edit',
		condition: onlyFold,
		value: '15',
		options: {
			'0': tr('No Snap', '맞춤 없음'),
			'15': '15°',
			'22.5': '22.5°',
			'45': '45°',
			'90': '90°',
		},
	});

	const fillToggle = new Toggle('mouse_rig_fold_fill', {
		name: tr('Fill Corners', '모서리 채우기'),
		description: desc(
			'When a cube with thickness is folded along a straight line with "Rotate Cubes", fills the gap at the outer corner with stepped cubes',
			'두께 있는 큐브를 "큐브 돌리기"로 곧게 접을 때 바깥 모서리에 생기는 틈을 계단 큐브로 채웁니다',
		),
		icon: 'rounded_corner',
		category: 'edit',
		condition: onlyFold,
		default: true,
	});
	// 모델링 막대가 먼저 만들어져 이 항목들을 기다리고 있으므로, 갱신해서 바로 넣는다
	Toolbars.mouse_rig_model_toolbar?.update(true);

	const foldMode = (): FoldMode => (modeSelect.value === 'bone' ? 'bone' : 'rotate');
	const axisOnly = () => foldMode() === 'rotate' && !!Format.rotation_limit;

	// ---------- 상태 정리 ----------

	function removeListeners() {
		document.removeEventListener('pointermove', onCreaseMove);
		document.removeEventListener('pointerup', onCreaseUp);
		window.removeEventListener('blur', onCreaseUp);
		document.removeEventListener('pointermove', onFoldMove);
		document.removeEventListener('pointerup', onFoldUp);
		window.removeEventListener('blur', onFoldUp);
	}

	function clearState() {
		removeListeners();
		document.removeEventListener('keydown', onKey, true);
		state = null;
		creaseLine.hide();
		sideLines.hide();
		Blockbench.setCursorTooltip();
	}

	/** 접는 중이었으면 만든 것을 지우고 원래대로 */
	function cancelAll() {
		if (state?.phase === 'fold') revertFold(state);
		clearState();
	}

	function onKey(event: KeyboardEvent) {
		if (!state || event.key !== 'Escape') return;
		event.preventDefault();
		event.stopPropagation();
		cancelAll();
	}

	// ---------- 1. 접는 선 긋기 ----------

	function currentCrease(s: CreaseDrag): Crease | null {
		return makeCrease(s.cube, s.axis, s.sign, s.start, s.end, axisOnly(), s.targets);
	}

	function showCreaseDrag(s: CreaseDrag) {
		const crease = currentCrease(s);
		const ends = crease && creaseEnds(crease);
		if (ends) creaseLine.show(ends.map((p) => cubeToWorld(s.cube, p)));
		else creaseLine.hide();
		sideLines.hide();
	}

	function startCrease(data: RaycastResult) {
		if (data.type !== 'element' || !(data.element instanceof Cube) || !data.face || !FACE_AXES[data.face]) return;
		if (!data.intersects?.length || data.element.locked) return;
		const cube = data.element;
		const event = data.event as MouseEvent;
		const [axis, sign] = FACE_AXES[data.face];
		Canvas.scene.updateMatrixWorld();
		const start = snapOnFace(cube, axis, sign, worldToCube(cube, data.intersects[0].point));
		// 고른 큐브를 누르면 고른 큐브가 모두 같이 접힌다
		const targets = cube.selected ? Cube.selected.filter((other) => !other.locked) : [cube];
		if (!targets.includes(cube)) targets.unshift(cube);
		const s: CreaseDrag = {
			phase: 'crease',
			cube,
			axis,
			sign,
			start,
			end: null,
			screen: { x: event.clientX, y: event.clientY },
			targets,
		};
		state = s;
		showCreaseDrag(s);
		document.addEventListener('pointermove', onCreaseMove);
		document.addEventListener('pointerup', onCreaseUp);
		window.addEventListener('blur', onCreaseUp);
		document.addEventListener('keydown', onKey, true);
	}

	function onCreaseMove(event: PointerEvent) {
		const s = state;
		if (!s || s.phase !== 'crease') return;
		if (Math.hypot(event.clientX - s.screen.x, event.clientY - s.screen.y) < MIN_CREASE_PX) {
			s.end = null;
		} else {
			const hit = rayHitCubePlane(s.cube, getMouseRay(event), s.axis, facePlane(s.cube, s.axis, s.sign));
			if (hit) {
				const end = snapOnFace(s.cube, s.axis, s.sign, hit);
				s.end = end.distanceTo(s.start) > EPS ? end : null;
			}
		}
		showCreaseDrag(s);
	}

	function onCreaseUp() {
		const s = state;
		if (!s || s.phase !== 'crease') return;
		removeListeners();
		const crease = currentCrease(s);
		const ends = crease && creaseEnds(crease);
		if (!crease || !ends) {
			clearState();
			Blockbench.showQuickMessage(tr('The fold line must cross a cube face', '접는 선이 큐브 면을 가로질러야 합니다'), 2000);
			return;
		}
		Canvas.scene.updateMatrixWorld();
		const pick: Picking = {
			phase: 'pick',
			crease,
			world: creaseWorld(crease),
			segment: ends.map((p) => cubeToWorld(crease.cube, p)),
			hoverSide: 0,
		};
		state = pick;
		showPick(pick);
		Blockbench.showQuickMessage(tr('Press and drag the side to fold (Esc: cancel)', '접을 쪽을 누르고 끄세요 (Esc: 취소)'), 2000);
	}

	// ---------- 2. 접을 쪽 고르기 ----------

	function showPick(s: Picking) {
		creaseLine.show(s.segment);
		if (s.hoverSide) {
			const polygon = clipFace(s.crease, s.hoverSide).map((p) => cubeToWorld(s.crease.cube, p));
			sideLines.show(polygonEdges(polygon));
		} else {
			sideLines.hide();
		}
	}

	/** 그 점이 선의 어느 쪽인지. 선 위면 0 */
	function sideAt(s: Picking, world: THREE.Vector3): Sign | 0 {
		const value = s.world.cut.dot(world.clone().sub(s.world.point));
		return Math.abs(value) < 1e-4 ? 0 : value > 0 ? 1 : -1;
	}

	function onHover(event: PointerEvent) {
		if (Toolbox.selected?.id !== FOLD_TOOL || !Project || !Preview.selected) return;
		const s = state;
		if (s?.phase === 'pick') {
			const hit = Preview.selected.raycast(event);
			let side: Sign | 0 = 0;
			if (hit && hit.type === 'element' && hit.element instanceof Cube && s.crease.targets.includes(hit.element) && hit.intersects?.length) {
				side = sideAt(s, hit.intersects[0].point);
			}
			if (side !== s.hoverSide) {
				s.hoverSide = side;
				showPick(s);
			}
		} else if (!s) {
			// 그냥 클릭하면 생길 선을 미리 보여 준다
			const hit = Preview.selected.raycast(event);
			if (hit && hit.type === 'element' && hit.element instanceof Cube && hit.face && FACE_AXES[hit.face] && hit.intersects?.length) {
				const cube = hit.element;
				const [axis, sign] = FACE_AXES[hit.face];
				const point = snapOnFace(cube, axis, sign, worldToCube(cube, hit.intersects[0].point));
				const crease = makeCrease(cube, axis, sign, point, null, axisOnly(), [cube]);
				const ends = crease && creaseEnds(crease);
				if (ends) creaseLine.show(ends.map((p) => cubeToWorld(cube, p)));
				else creaseLine.hide();
			} else {
				creaseLine.hide();
			}
		}
	}

	function onCanvasClick(data: RaycastResult) {
		const s = state;
		if (s?.phase === 'pick') {
			if (data.type === 'element' && data.element instanceof Cube && data.intersects?.length) {
				if (s.crease.targets.includes(data.element)) {
					const side = sideAt(s, data.intersects[0].point);
					if (side) startFold(s, side, data.event as MouseEvent);
					return;
				}
				// 다른 큐브: 거기에 새 선을 긋는다
				clearState();
				startCrease(data);
				return;
			}
			clearState();
			Blockbench.showQuickMessage(tr('Fold canceled', '접기를 취소했습니다'), 1000);
			return;
		}
		if (!s) startCrease(data);
	}

	// ---------- 3. 접기 ----------

	function startFold(pick: Picking, flapSign: Sign, event: MouseEvent) {
		const mode = foldMode();
		const { crease, world } = pick;
		if (mode === 'bone' && !Format.bone_rig) {
			Blockbench.showQuickMessage(
				tr('This format has no bone (group) rig, so "Put in New Bone" is not available', '이 형식은 뼈(그룹) 리그가 없어 "새 뼈에 넣기"를 쓸 수 없습니다'),
				2500,
			);
			return;
		}
		if (mode === 'rotate' && !Format.rotate_cubes) {
			Blockbench.showQuickMessage(
				tr('This format cannot rotate cubes. Switch to "Put in New Bone" in the toolbar', '이 형식은 큐브를 돌릴 수 없습니다. 도구 막대에서 "새 뼈에 넣기"로 바꾸세요'),
				2500,
			);
			return;
		}
		const limited = mode === 'rotate' && !!Format.rotation_limit;
		Canvas.scene.updateMatrixWorld();

		const clickedFrame = frameOf(crease.cube);
		const startStep = gridStep() || 0.5;
		const plans: TargetPlan[] = [];
		let skipped = 0;
		for (const target of crease.targets) {
			if (mode === 'bone' && frameOf(target) !== clickedFrame) {
				skipped++;
				continue;
			}
			if (limited && !target.rotation.every((value: number) => !value)) {
				skipped++;
				continue;
			}
			const plan = planTarget(target, flapSign, world, startStep);
			if (!plan || (limited && plan.step)) {
				skipped++;
				continue;
			}
			if (plan.flap.length) plans.push(plan);
		}
		if (!plans.length) {
			Blockbench.showQuickMessage(
				skipped
					? tr(
							'No cubes can be folded (cubes oriented differently or with stretch applied are skipped)',
							'접을 수 있는 큐브가 없습니다 (다른 방향으로 놓였거나 늘이기가 적용된 큐브는 빠집니다)',
						)
					: tr('Nothing to fold on this side', '이쪽에는 접을 부분이 없습니다'),
				2500,
			);
			return;
		}

		// 경첩·축·끌기 감도는 큐브를 고치기 전에 월드 좌표로 구해 둔다
		const hinges = {
			pos: cubeToWorld(crease.cube, hingeLocal(crease, mode, 1)),
			neg: cubeToWorld(crease.cube, hingeLocal(crease, mode, -1)),
		};
		const axisWorld = world.dir.clone().multiplyScalar(-flapSign).normalize();
		const reach = Math.max(
			1,
			...faceCorners(crease.cube, crease.axis, crease.sign).map((corner) => flapSign * sideOf(crease, corner)),
		);
		const tip = cubeToWorld(
			crease.cube,
			hingeLocal(crease, mode, 1).addScaledVector(crease.cut, flapSign * reach),
		);
		const tip90 = tip.clone().sub(hinges.pos).applyAxisAngle(axisWorld, Math.PI / 2).add(hinges.pos);
		const a = projectToScreen(tip);
		const b = projectToScreen(tip90);
		const rate = new THREE.Vector2(b.x - a.x, b.y - a.y).divideScalar(Math.PI / 2);

		Undo.initEdit({ outliner: true, elements: plans.map((plan) => plan.cube), groups: [], selection: true });

		let group: Group | null = null;
		if (mode === 'bone') {
			group = createBoneGroup(foldBoneName(crease.cube), toVec3(worldToModel(clickedFrame, hinges.pos)), clickedFrame);
		}
		const created: Cube[] = [];
		const results: Cube[] = [];
		const flaps: FlapCube[] = [];
		const moved: { cube: Cube; parent: Group | null }[] = [];
		for (const plan of plans) {
			const entries = [
				...plan.base.map((box) => ({ box, flap: false })),
				...plan.flap.map((box) => ({ box, flap: true })),
			];
			// 원래 큐브는 가장 큰 바탕 조각(없으면 첫 접힌 조각)이 된다
			let reuse = 0;
			plan.base.forEach((box, index) => {
				if (boxVolume(box) > boxVolume(plan.base[reuse])) reuse = index;
			});
			entries.forEach((entry, index) => {
				const { from, to } = orient(plan.snapshot, entry.box);
				let cube: Cube;
				if (index === reuse) {
					reshapeInPlace(plan, from, to);
					cube = plan.cube;
				} else {
					const name = entry.flap ? `${plan.snapshot.name}_fold` : plan.snapshot.name;
					cube = new Cube(pieceData(plan, from, to, name)).addTo(plan.cube).init();
					created.push(cube);
				}
				results.push(cube);
				if (!entry.flap) return;
				flaps.push({ cube, parent: plan.parent, from, to, origin: plan.origin.clone(), quat: plan.quat.clone() });
				if (group) {
					if (cube === plan.cube) moved.push({ cube, parent: cube.parent instanceof Group ? cube.parent : null });
					cube.addTo(group);
				}
			});
		}
		Canvas.updateView({
			elements: results,
			element_aspects: { transform: true, geometry: true, faces: true, uv: true },
			selection: true,
		});
		if (group) Canvas.updateView({ groups: [group] });

		const s: Folding = {
			phase: 'fold',
			crease,
			world,
			segment: pick.segment,
			mode,
			plans,
			created,
			results,
			flaps,
			moved,
			group,
			axisWorld,
			hinges,
			start: { x: event.clientX, y: event.clientY },
			rate,
			theta: 0,
		};
		state = s;
		creaseLine.show(s.segment);
		sideLines.hide();
		Blockbench.setCursorTooltip(tr('Fold 0°', '접기 0°'));
		document.addEventListener('pointermove', onFoldMove);
		document.addEventListener('pointerup', onFoldUp);
		window.addEventListener('blur', onFoldUp);
	}

	function snapFoldAngle(theta: number, mode: FoldMode): number {
		const limited = mode === 'rotate' && !!Format.rotation_limit;
		let step = Number(angleSelect.value) || 0;
		if (limited && Format.rotation_snap) step = 22.5;
		const max = limited ? 45 : 180;
		const value = Math.clamp(step > 0 ? Math.round(theta / step) * step : Math.round(theta), -max, max);
		return value === 0 ? 0 : value;
	}

	/** 접힌 조각에 θ(도)를 준다 */
	function applyTheta(s: Folding, theta: number) {
		const radians = Math.degToRad(theta);
		if (s.group) {
			const frame = frameOf(s.group);
			const axis = worldDirectionToModel(frame, s.axisWorld).normalize();
			s.group.extend({ rotation: degreesFromQuat(new THREE.Quaternion().setFromAxisAngle(axis, radians)) });
			Canvas.updateView({ groups: [s.group] });
			return;
		}
		const hingeWorld = theta >= 0 ? s.hinges.pos : s.hinges.neg;
		const frames = new Map<Group | null, { hinge: THREE.Vector3; rotation: THREE.Quaternion }>();
		for (const flap of s.flaps) {
			let frame = frames.get(flap.parent);
			if (!frame) {
				const axis = worldDirectionToModel(flap.parent, s.axisWorld).normalize();
				frame = {
					hinge: worldToModel(flap.parent, hingeWorld),
					rotation: new THREE.Quaternion().setFromAxisAngle(axis, radians),
				};
				frames.set(flap.parent, frame);
			}
			// 큐브는 자기 origin 을 중심으로 돌므로, origin 을 경첩 둘레로 옮기고 상자도 같이 민다
			const origin = flap.origin.clone().sub(frame.hinge).applyQuaternion(frame.rotation).add(frame.hinge);
			const shift = origin.clone().sub(flap.origin);
			const moveBy = (corner: Vec3) => corner.map((value, i) => round4(value + shift.getComponent(i))) as Vec3;
			flap.cube.extend({
				origin: toVec3(origin),
				from: moveBy(flap.from),
				to: moveBy(flap.to),
				rotation: degreesFromQuat(frame.rotation.clone().multiply(flap.quat)),
			});
		}
		Canvas.updateView({ elements: s.flaps.map((flap) => flap.cube), element_aspects: { transform: true, geometry: true } });
	}

	function onFoldMove(event: PointerEvent) {
		const s = state;
		if (!s || s.phase !== 'fold') return;
		const theta = snapFoldAngle(Math.radToDeg(dragAlong(s.rate, s.start, event, MIN_RATE)), s.mode);
		if (theta === s.theta) return;
		s.theta = theta;
		applyTheta(s, theta);
		Blockbench.setCursorTooltip(tr(`Fold ${theta}°`, `접기 ${theta}°`));
	}

	/** 두께 있는 큐브를 곧게 접을 때 바깥 모서리 틈(경첩 둘레 부채꼴)을 계단 큐브로 채운다 */
	function makeFill(plan: TargetPlan, s: Folding): Cube[] {
		const cut = plan.straight;
		if (!cut || s.theta === 0) return [];
		const box = boxOf(plan.snapshot.from, plan.snapshot.to);
		const a = cut.cutAxis;
		const k = cut.thickAxis;
		const thickness = box.max.getComponent(k) - box.min.getComponent(k);
		if (thickness < EPS) return [];
		// 경첩을 이 큐브의 (돌리기 전) 큐브 좌표로
		const hingeWorld = s.theta > 0 ? s.hinges.pos : s.hinges.neg;
		const hinge = worldToModel(plan.parent, hingeWorld)
			.sub(plan.origin)
			.applyQuaternion(plan.quat.clone().invert())
			.add(plan.origin);
		const foldDir = cut.faceDir * Math.sign(s.theta);
		const sweep = Math.degToRad(Math.abs(s.theta));
		const step = gridStep() || 0.5;
		// x: 경첩에서 접히는 쪽으로, y: 경첩에서 접히는 방향으로. 바탕은 y ∈ [-두께, 0], 틈은 각도 [-90°, -90°+θ] 부채꼴
		const xs = gridEdges(0, thickness, step);
		const ys = gridEdges(-thickness, thickness, step);
		const cells: { x0: number; x1: number; y0: number; y1: number }[] = [];
		for (let c = 0; c < xs.length - 1; c++) {
			const xc = (xs[c] + xs[c + 1]) / 2;
			let run: (typeof cells)[number] | null = null;
			for (let r = 0; r < ys.length - 1; r++) {
				const yc = (ys[r] + ys[r + 1]) / 2;
				const angle = Math.atan2(yc, xc);
				const inside =
					Math.hypot(xc, yc) <= thickness + EPS && angle >= -Math.PI / 2 - EPS && angle <= -Math.PI / 2 + sweep + EPS;
				if (!inside) {
					run = null;
				} else if (run) {
					run.y1 = ys[r + 1];
				} else {
					run = { x0: xs[c], x1: xs[c + 1], y0: ys[r], y1: ys[r + 1] };
					cells.push(run);
				}
			}
		}
		return cells.map((cell) => {
			const piece = { min: box.min.clone(), max: box.max.clone() };
			const along = [hinge.getComponent(a) + cut.flapDir * cell.x0, hinge.getComponent(a) + cut.flapDir * cell.x1];
			const across = [hinge.getComponent(k) + foldDir * cell.y0, hinge.getComponent(k) + foldDir * cell.y1];
			piece.min.setComponent(a, Math.min(...along));
			piece.max.setComponent(a, Math.max(...along));
			piece.min.setComponent(k, Math.min(...across));
			piece.max.setComponent(k, Math.max(...across));
			const { from, to } = orient(plan.snapshot, piece);
			return new Cube(pieceData(plan, from, to, `${plan.snapshot.name}_fill`)).addTo(plan.cube).init();
		});
	}

	function onFoldUp() {
		const s = state;
		if (!s || s.phase !== 'fold') return;
		removeListeners();
		Blockbench.setCursorTooltip();

		if (s.mode === 'rotate' && s.theta === 0) {
			// 안 접었으면 나눈 것도 되돌리고, 같은 선에서 다시 고를 수 있게 둔다
			revertFold(s);
			const pick: Picking = { phase: 'pick', crease: s.crease, world: s.world, segment: s.segment, hoverSide: 0 };
			state = pick;
			showPick(pick);
			Blockbench.showQuickMessage(
				tr('The angle was 0, so nothing was folded. Drag the side to fold again', '각도가 0이라 접지 않았습니다. 접을 쪽을 다시 끄세요'),
				2000,
			);
			return;
		}

		const fills = s.mode === 'rotate' && fillToggle.value ? s.plans.flatMap((plan) => makeFill(plan, s)) : [];
		if (fills.length) {
			Canvas.updateView({ elements: fills, element_aspects: { transform: true, geometry: true, faces: true, uv: true } });
		}
		unselectAllElements();
		if (s.group) s.group.select();
		else for (const flap of s.flaps) flap.cube.markAsSelected();
		updateSelection();
		Undo.finishEdit(s.mode === 'bone' ? tr('Fold into Joint', '접어서 관절 만들기') : tr('Fold Cube', '큐브 접기'), {
			outliner: true,
			elements: [...s.results, ...fills],
			groups: s.group ? [s.group] : [],
			selection: true,
		});

		const pieces = s.results.length + fills.length;
		const steps = s.plans.map((plan) => plan.step).filter((step) => step > 0);
		let message = s.group
			? tr(`Created joint '${s.group.name}' and folded ${s.theta}°`, `'${s.group.name}' 관절을 만들고 ${s.theta}° 접었습니다`)
			: tr(`Folded ${s.theta}°`, `${s.theta}° 접었습니다`);
		message += tr(` (cubes: ${s.plans.length} → ${pieces})`, ` (큐브 ${s.plans.length}개 → ${pieces}개)`);
		const coarse = Math.max(0, ...steps);
		if (coarse > (gridStep() || 0.5)) {
			message += tr(
				`. Too many pieces, so the staircase cell size was raised to ${coarse}`,
				`. 조각이 많아 계단 칸을 ${coarse}로 키웠습니다`,
			);
		}
		if (s.plans.some((plan) => !plan.perFace)) {
			message += tr(
				'. This format only supports box UV, so the piece textures may be misaligned',
				'. 박스 UV 전용 형식이라 조각 텍스처가 어긋날 수 있습니다',
			);
		}
		clearState();
		Blockbench.showQuickMessage(message, 2500);
	}

	/** 접는 중에 나누고 만든 것을 지우고 원래 큐브로 되돌린다 */
	function revertFold(s: Folding) {
		// 그룹을 지우면 안의 큐브도 지워지므로, 옮겨 넣은 원래 큐브를 먼저 빼낸다
		for (const { cube, parent } of s.moved) cube.addTo(parent ?? undefined);
		// Undo.cancelEdit 는 편집 중에 새로 만든 요소를 지우지 않는다
		for (const cube of s.created) cube.remove();
		s.group?.remove();
		Undo.cancelEdit(true);
	}

	// ---------- 등록 ----------

	Interface.preview.addEventListener('pointermove', onHover);
	const unblockCamera = blockCameraWhile(() => state?.phase === 'crease' || state?.phase === 'fold');

	const tool = new Tool(FOLD_TOOL, {
		name: tr('Fold Cube', '큐브 접기'),
		description: desc(
			'Press and drag on a cube face to draw a fold line (click: a line across the long side), then press and drag one side of the line to fold it. Zero-thickness planes also fold along diagonal lines. Pressing a selected cube folds all selected cubes together. Esc: cancel',
			'큐브 면을 누르고 끌어 접는 선을 긋고(클릭: 긴 쪽에 수직인 선), 선 한쪽을 누르고 끌면 그쪽이 접힙니다. 두께 0 판은 비스듬히도 접힙니다. 고른 큐브를 누르면 함께 접힙니다. Esc: 취소',
		),
		icon: 'rotate_90_degrees_ccw',
		category: 'tools',
		modes: ['edit'],
		selectElements: false,
		transformerMode: 'hidden',
		cursor: 'crosshair',
		toolbar: 'mouse_rig_model_toolbar',
		onCanvasClick,
		onUnselect() {
			cancelAll();
		},
	});
	Toolbox.add(tool);

	return () => {
		cancelAll();
		Interface.preview.removeEventListener('pointermove', onHover);
		unblockCamera();
		deleteTool(tool);
		creaseLine.dispose();
		sideLines.dispose();
		for (const item of [modeSelect, angleSelect, fillToggle]) deleteBarItem(item);
	};
}
