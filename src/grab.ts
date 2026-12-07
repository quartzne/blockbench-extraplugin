// 뼈를 화면에서 잡고 움직일 때의 계산. 포즈 끌기, 움직임 녹화, 궤적 애니메이팅이 같이 쓴다.
//
// - 끌기(swing): 잡은 점이 마우스 쪽을 향하도록 피벗을 중심으로 돈다
// - 비틀기(twist, Shift): 피벗 → 잡은 점 축을 중심으로 돈다
// - 이동(displacement): 잡은 점을 지나 화면과 나란한 평면 위에서 움직인 거리

import { type RuntimeBoneAnimator, getCameraDirection, getMouseRay } from './util';

const TWIST_DEG_PER_PIXEL = 0.5;
const EPSILON = 1e-6;

export interface ScreenPoint {
	clientX: number;
	clientY: number;
	shiftKey?: boolean;
}

export class BoneGrab {
	readonly group: Group;
	readonly animator: RuntimeBoneAnimator;
	/** 드래그 시작 때 뼈 피벗의 월드 좌표 */
	readonly pivot: THREE.Vector3;
	/** 드래그 시작 때 잡은 점의 월드 좌표 */
	readonly grabStart: THREE.Vector3;

	private readonly axisStart: THREE.Vector3;
	private readonly boneWorldStart: THREE.Quaternion;
	private readonly parentWorldStartInverse: THREE.Quaternion;
	private readonly parentMatrixStartInverse: THREE.Matrix4;
	private readonly baseDelta = new THREE.Quaternion();
	private readonly segmentDelta = new THREE.Quaternion();
	private segmentGrab: THREE.Vector3;
	private segmentMouseX: number;
	private segmentTwist: boolean;

	constructor(group: Group, animator: RuntimeBoneAnimator, grabPoint: THREE.Vector3, start: ScreenPoint) {
		Canvas.scene.updateMatrixWorld();
		const mesh = group.mesh;
		this.group = group;
		this.animator = animator;
		this.pivot = mesh.getWorldPosition(new THREE.Vector3());
		this.grabStart = grabPoint.clone();

		let axis = grabPoint.clone().sub(this.pivot);
		if (axis.lengthSq() < EPSILON) axis = getCameraDirection();
		this.axisStart = axis.normalize();

		this.boneWorldStart = mesh.getWorldQuaternion(new THREE.Quaternion());
		const parentWorld = mesh.parent ? mesh.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
		this.parentWorldStartInverse = parentWorld.invert();
		this.parentMatrixStartInverse = mesh.parent ? mesh.parent.matrixWorld.clone().invert() : new THREE.Matrix4();

		this.segmentGrab = grabPoint.clone();
		this.segmentMouseX = start.clientX;
		this.segmentTwist = !!start.shiftKey;
	}

	/** 드래그 시작부터 지금까지 월드 공간에서 뼈에 더해진 회전 */
	delta(point: ScreenPoint): THREE.Quaternion {
		const twist = !!point.shiftKey;
		if (twist !== this.segmentTwist) {
			// 끌기 ↔ 비틀기를 바꾸면 지금까지의 회전을 확정하고 새 구간을 시작한다
			this.baseDelta.premultiply(this.segmentDelta);
			this.segmentDelta.identity();
			this.segmentGrab = this.grabStart.clone().sub(this.pivot).applyQuaternion(this.baseDelta).add(this.pivot);
			this.segmentMouseX = point.clientX;
			this.segmentTwist = twist;
		}

		if (twist) {
			const axis = this.axisStart.clone().applyQuaternion(this.baseDelta).normalize();
			const angle = Math.degToRad((point.clientX - this.segmentMouseX) * TWIST_DEG_PER_PIXEL);
			this.segmentDelta.setFromAxisAngle(axis, angle);
		} else {
			const hit = this.hitOnPlane(point, this.segmentGrab);
			if (hit) {
				const from = this.segmentGrab.clone().sub(this.pivot);
				const to = hit.sub(this.pivot);
				if (from.lengthSq() > EPSILON && to.lengthSq() > EPSILON) {
					this.segmentDelta.setFromUnitVectors(from.normalize(), to.normalize());
				}
			}
		}
		return this.segmentDelta.clone().multiply(this.baseDelta);
	}

	/** 뼈의 목표 회전. 일반 뼈는 드래그 시작 때의 부모 기준 로컬, rotation_global 뼈는 월드 */
	target(delta: THREE.Quaternion): THREE.Quaternion {
		const world = delta.clone().multiply(this.boneWorldStart);
		if (this.animator.rotation_global) return world;
		return this.parentWorldStartInverse.clone().multiply(world);
	}

	/** 목표 회전을 부모 기준 로컬로 (미리보기용) */
	localTarget(delta: THREE.Quaternion): THREE.Quaternion {
		const world = delta.clone().multiply(this.boneWorldStart);
		return this.parentWorldStartInverse.clone().multiply(world);
	}

	/** 피벗을 중심으로 delta 만큼 도는 월드 변환 (묶인 부위에 같은 움직임을 줄 때 쓴다) */
	rotationMatrix(delta: THREE.Quaternion): THREE.Matrix4 {
		const toOrigin = new THREE.Matrix4().makeTranslation(-this.pivot.x, -this.pivot.y, -this.pivot.z);
		const rotate = new THREE.Matrix4().makeRotationFromQuaternion(delta);
		const back = new THREE.Matrix4().makeTranslation(this.pivot.x, this.pivot.y, this.pivot.z);
		return back.multiply(rotate).multiply(toOrigin);
	}

	/** 잡은 점이 화면과 나란한 평면 위에서 움직인 월드 거리 */
	displacement(point: ScreenPoint): THREE.Vector3 {
		const hit = this.hitOnPlane(point, this.grabStart);
		return hit ? hit.sub(this.grabStart) : new THREE.Vector3();
	}

	/** 월드 거리를 부모 기준 로컬 거리로 (위치 키프레임 값은 부모 공간이다) */
	toParentSpace(worldVector: THREE.Vector3): THREE.Vector3 {
		const basis = new THREE.Matrix3().setFromMatrix4(this.parentMatrixStartInverse);
		return worldVector.clone().applyMatrix3(basis);
	}

	private hitOnPlane(point: ScreenPoint, through: THREE.Vector3): THREE.Vector3 | null {
		const ray = getMouseRay(point);
		const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(getCameraDirection(), through);
		return ray.intersectPlane(plane, new THREE.Vector3());
	}
}
