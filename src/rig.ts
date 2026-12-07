// 여러 도구가 같이 쓰는 리깅 도우미: 관절 고르기, 클릭 위치에서 관절 좌표 구하기, 보이는 위치를 지키며 부모 바꾸기

import { type RaycastResult, getMouseRay, projectToScreen } from './util';

export const JOINT_PICK_RADIUS_PX = 10;

type ScreenPoint = { clientX: number; clientY: number };

/**
 * 화면에서 관절(그룹 피벗)이 마우스 가까이 있으면 그 그룹.
 * 관절이 겹쳐 있으면(예: PlayerAnimator 의 torso 와 head 는 둘 다 (0,24,0)) 지금 선택된 뼈의 다음 것을 돌려줘서,
 * 같은 자리를 다시 클릭하면 겹친 관절을 차례로 고를 수 있다.
 */
export function findJointNear(point: ScreenPoint): Group | null {
	const world = new THREE.Vector3();
	const candidates: { group: Group; distance: number }[] = [];
	for (const group of Group.all) {
		if (group.visibility === false || !group.mesh) continue;
		const screen = projectToScreen(group.mesh.getWorldPosition(world));
		if (screen.behind) continue;
		const distance = Math.hypot(screen.x - point.clientX, screen.y - point.clientY);
		if (distance < JOINT_PICK_RADIUS_PX) candidates.push({ group, distance });
	}
	if (!candidates.length) return null;
	candidates.sort((a, b) => a.distance - b.distance);
	// 가장 가까운 관절과 거의 같은 자리(2px 안)에 있는 것들만 돌아가며 고른다
	const stack = candidates.filter((c) => c.distance - candidates[0].distance < 2).map((c) => c.group);
	const current = Group.first_selected;
	const index = current ? stack.indexOf(current) : -1;
	return index >= 0 ? stack[(index + 1) % stack.length] : stack[0];
}

/** 클릭한 부위가 든 뼈. oneUp 이면 한 단계 위 뼈 */
export function boneOfElement(element: OutlinerElement, oneUp: boolean): Group | null {
	const parent = element.parent;
	if (!(parent instanceof Group)) return null;
	if (oneUp && parent.parent instanceof Group) return parent.parent;
	return parent;
}

/** 큐브가 한쪽으로 길면(팔, 다리) 그 긴 축을 월드 좌표의 직선으로 돌려준다 */
function longAxisOf(element: OutlinerElement): { point: THREE.Vector3; direction: THREE.Vector3 } | null {
	if (!(element instanceof Cube)) return null;
	const sizes = [0, 1, 2].map((axis) => Math.abs(element.size(axis as 0 | 1 | 2)));
	const order = [0, 1, 2].sort((a, b) => sizes[b] - sizes[a]);
	if (sizes[order[0]] < sizes[order[1]] * 1.2) return null;
	const direction = new THREE.Vector3().setComponent(order[0], 1);
	direction.applyQuaternion(element.mesh.getWorldQuaternion(new THREE.Quaternion())).normalize();
	return { point: element.getWorldCenter(), direction };
}

/**
 * 클릭한 곳의 관절 위치(월드). 광선이 부위를 지나는 구간 안에서 고른다.
 * 긴 부위는 시선과 부위의 긴 축이 가장 가까운 점, 아니면 구간의 가운데. surface 면 클릭한 표면.
 */
export function jointPointFromClick(data: RaycastResult, event: MouseEvent, surface = false): THREE.Vector3 {
	const intersect = data.intersects![0];
	const entry = intersect.point.clone();
	if (surface) return entry;

	const direction = getMouseRay(event).direction.normalize();
	const far = entry.clone().addScaledVector(direction, 10000);
	const back = new THREE.Raycaster(far, direction.clone().negate());
	const hits = back.intersectObject(intersect.object, false);
	const exit = hits.length ? hits[0].point : entry.clone();
	const depth = exit.distanceTo(entry);

	let along = depth / 2;
	const axis = data.element ? longAxisOf(data.element) : null;
	if (axis) {
		// 두 직선(시선, 긴 축)의 최근접점: 시선 위의 매개변수 s
		const w0 = entry.clone().sub(axis.point);
		const b = direction.dot(axis.direction);
		const denominator = 1 - b * b;
		if (denominator > 1e-6) {
			const s = (b * axis.direction.dot(w0) - direction.dot(w0)) / denominator;
			along = Math.clamp(s, 0, depth);
		}
	}
	return entry.addScaledVector(direction, along);
}

/** 뼈 찍기 도구 막대의 "관절 위치 맞춤" 값으로 좌표를 맞춘다 */
export function snapJointValue(value: number): number {
	const snap = Number((BarItems.mouse_rig_joint_snap as BarSelect | undefined)?.value) || 0;
	return snap > 0 ? Math.round(value / snap) * snap : Math.roundTo(value, 4);
}

/** 월드 좌표의 점을, parent 아래에 새로 만들 그룹의 origin(모델 공간 절대 좌표)으로 바꾼다 */
export function worldToOrigin(worldPoint: THREE.Vector3, parent: Group | null): ArrayVector3 {
	Canvas.scene.updateMatrixWorld();
	let origin: ArrayVector3;
	if (parent) {
		const local = parent.mesh.worldToLocal(worldPoint.clone());
		origin = [parent.origin[0] + local.x, parent.origin[1] + local.y, parent.origin[2] + local.z];
	} else {
		origin = Project.model_3d.worldToLocal(worldPoint.clone()).toArray() as ArrayVector3;
	}
	return origin.map(snapJointValue) as ArrayVector3;
}

/**
 * "모델 좌표" = 큐브 from/to 와 그룹 origin 이 쓰는 좌표 (부모 그룹들이 쉬는 자세일 때의 절대 좌표).
 * group 안에 넣을 큐브의 모델 좌표 ↔ 지금 화면(월드) 좌표 변환. group 이 null 이면 루트.
 */
export function worldToModel(group: Group | null, world: THREE.Vector3): THREE.Vector3 {
	if (!group) return Project!.model_3d.worldToLocal(world.clone());
	const local = group.mesh.worldToLocal(world.clone());
	return local.add(new THREE.Vector3(group.origin[0], group.origin[1], group.origin[2]));
}

export function modelToWorld(group: Group | null, model: THREE.Vector3): THREE.Vector3 {
	if (!group) return Project!.model_3d.localToWorld(model.clone());
	const local = model.clone().sub(new THREE.Vector3(group.origin[0], group.origin[1], group.origin[2]));
	return group.mesh.localToWorld(local);
}

/** 월드 방향을 group 의 모델 좌표 방향으로 */
export function worldDirectionToModel(group: Group | null, direction: THREE.Vector3): THREE.Vector3 {
	const matrix = (group ? group.mesh : Project!.model_3d).matrixWorld.clone().invert();
	return direction.clone().transformDirection(matrix);
}

/** 마우스 광선과 모델 좌표 평면 (axis 좌표 = value) 의 교점 (모델 좌표) */
export function rayHitModelPlane(
	group: Group | null,
	ray: THREE.Ray,
	axis: 0 | 1 | 2,
	value: number,
): THREE.Vector3 | null {
	const origin = worldToModel(group, ray.origin);
	const direction = worldToModel(group, ray.origin.clone().add(ray.direction)).sub(origin);
	const component = direction.getComponent(axis);
	if (Math.abs(component) < 1e-9) return null;
	const t = (value - origin.getComponent(axis)) / component;
	if (t < 0) return null;
	return origin.addScaledVector(direction, t);
}

/** 새 뼈(그룹)를 만든다. Undo 는 부르는 쪽이 관리한다 */
export function createBoneGroup(name: string, origin: ArrayVector3, parent: Group | null, unique = true): Group {
	const group = new Group({ name, origin });
	group.isOpen = true;
	if (unique) group.createUniqueName();
	group.addTo(parent ?? undefined);
	group.init();
	return group;
}

/**
 * 큐브의 부모를 target 으로 바꾼다 (null 이면 루트). 부모가 회전돼 있어도 보이는 위치는 그대로 둔다.
 * Blockbench 아웃라이너 끌어 놓기의 "위치 조정" 계산과 같다.
 */
export function reparentKeepingWorld(cube: Cube, target: Group | null): boolean {
	const currentParent = cube.parent instanceof Group ? cube.parent : null;
	if (currentParent === target) return false;

	const object = cube.mesh;
	object.updateMatrix();
	object.updateMatrixWorld(true);
	const worldBefore = object.matrixWorld.clone();
	const localBefore = object.matrix.clone();
	const oldParentWorld = (currentParent ? currentParent.mesh : Project.model_3d).matrixWorld.clone();

	cube.addTo(target ?? undefined);
	cube.preview_controller.updateTransform(cube);
	object.updateMatrixWorld(true);

	const changed = object.matrixWorld.elements.some((v, i) => !Math.epsilon(v, worldBefore.elements[i], 1e-5));
	if (!changed) return true;

	const matrix = object.parent!.matrixWorld.clone().invert().multiply(oldParentWorld).multiply(localBefore);
	const position = new THREE.Vector3();
	const quaternion = new THREE.Quaternion();
	matrix.decompose(position, quaternion, new THREE.Vector3());
	changeNodeLocalPosition(cube, position);
	if (Format.rotate_cubes) {
		const euler = new THREE.Euler().setFromQuaternion(quaternion, object.rotation.order);
		cube.rotation.V3_set(Math.radToDeg(euler.x), Math.radToDeg(euler.y), Math.radToDeg(euler.z));
	}
	cube.preview_controller.updateTransform(cube);
	cube.preview_controller.updateGeometry?.(cube);
	return true;
}

/** 뼈 이름 비교용: rightArm, right_arm, RIGHT_ARM → right_arm */
export function normalizeBoneName(name: string): string {
	return name
		.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
		.toLowerCase();
}

export function findBoneByName(name: string): Group | null {
	const key = normalizeBoneName(name);
	return Group.all.find((group) => normalizeBoneName(group.name) === key) ?? null;
}

/** node 가 ancestor 의 (아웃라이너 계층) 자손인지 */
export function isDescendantOf(node: OutlinerNode, ancestor: Group): boolean {
	let parent = node.parent;
	while (parent instanceof Group) {
		if (parent === ancestor) return true;
		parent = parent.parent;
	}
	return false;
}
