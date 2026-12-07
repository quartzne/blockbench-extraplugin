// 포즈 끌기 "손발 끝 IK" 방식: 두 뼈 사슬(위팔 + 아래팔, 허벅지 + 정강이)을 손끝·발끝이 마우스를 따라가도록 푼다.
//
// - 팔꿈치·무릎이 굽는 쪽은 지금 굽은 방향을 따른다. 곧게 펴져 있으면 팔은 뒤(+Z), 다리는 앞(-Z) 으로 굽는다.
//   (PlayerAnimator 템플릿은 정면이 -Z)
// - 아래 뼈가 PlayerAnimator 굽힘 뼈(이름이 _bend 로 끝남)면 KosmX 가 읽는 형태대로
//   회전을 [X=굽힘, Y=방향, Z=0] 으로만 쓴다.

import { boneTipLocal } from './handles';
import { normalizeBoneName } from './rig';
import {
	type BoneMesh,
	type RuntimeBoneAnimator,
	type RuntimeKeyframe,
	getCameraDirection,
	getMouseRay,
	writeRotationToKeyframe,
} from './util';

const TAU = Math.PI * 2;

/** bone 을 끝으로 하는 두 뼈 사슬. 위 뼈가 루트 뼈(body 처럼 부모가 없는 뼈)면 사슬로 보지 않는다 */
export function ikChainFor(bone: Group): { upper: Group; lower: Group } | null {
	const upper = bone.parent;
	if (!(upper instanceof Group) || !(upper.parent instanceof Group)) return null;
	return { upper, lower: bone };
}

function basis(direction: THREE.Vector3, normal: THREE.Vector3): THREE.Quaternion {
	const x = direction.clone().normalize();
	const y = normal.clone().sub(x.clone().multiplyScalar(normal.dot(x))).normalize();
	const z = new THREE.Vector3().crossVectors(x, y);
	return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

export function isBendBone(group: Group): boolean {
	return /_bend$/.test(normalizeBoneName(group.name)) && group.mesh.rotation.order === 'ZYX';
}

export type BendRest = 'down' | 'up';

/** PlayerAnimator 굽힘 뼈면 쉬는 자세에서 끝이 향하는 쪽 (팔·다리는 아래, torso_bend 는 위). 아니면 null */
export function bendRestOf(group: Group): BendRest | null {
	if (!isBendBone(group)) return null;
	const tip = boneTipLocal(group);
	const restY = tip ? tip.clone().normalize().y : 0;
	return restY < -0.7 ? 'down' : restY > 0.7 ? 'up' : null;
}

/**
 * 굽힘 뼈 끝이 v(부모 뼈 기준 방향)를 향하게 하는 [굽힘, 방향] (라디안). Blockbench 오일러 ZYX 에서 X=굽힘, Y=방향이다.
 * 거의 곧으면 방향은 lastDirection 을 그대로 두고, 방향 값은 lastDirection 에 가까운 쪽으로 감는다.
 */
export function bendAngles(rest: BendRest, v: THREE.Vector3, lastDirection: number): { bend: number; direction: number } {
	let bend: number;
	let direction: number;
	if (rest === 'down') {
		bend = Math.acos(Math.clamp(-v.y, -1, 1));
		direction = Math.atan2(-v.x, -v.z);
	} else {
		bend = Math.acos(Math.clamp(v.y, -1, 1));
		direction = Math.atan2(v.x, v.z);
	}
	if (bend < Math.degToRad(1)) direction = lastDirection;
	direction += TAU * Math.round((lastDirection - direction) / TAU);
	return { bend, direction };
}

/** KosmX 가 읽는 형태 [X=굽힘, Y=방향, Z=0] 으로 키프레임에 쓴다 (쉬는 자세 회전은 뺀다) */
export function writeBendKeyframe(group: Group, keyframe: RuntimeKeyframe, bend: number, direction: number): void {
	const mesh = group.mesh as unknown as BoneMesh;
	const base = mesh.pre_rotation ?? mesh.fix_rotation;
	keyframe.set('x', Math.roundTo(Math.radToDeg(bend - base.x), 2));
	keyframe.set('y', Math.roundTo(Math.radToDeg(direction - base.y), 2));
	keyframe.set('z', Math.roundTo(Math.radToDeg(-base.z), 2));
}

export class TwoBoneIk {
	private readonly shoulder: THREE.Vector3;
	private readonly grabStart: THREE.Vector3;
	private readonly upperLength: number;
	private readonly lowerLength: number;
	private readonly normalStart: THREE.Vector3;
	private readonly upperWorldStart: THREE.Quaternion;
	private readonly lowerWorldStart: THREE.Quaternion;
	private readonly upperParentInverse: THREE.Quaternion;
	private readonly upperBasisInverse: THREE.Quaternion;
	private readonly lowerBasisInverse: THREE.Quaternion;
	private readonly bendRest: BendRest | null;
	private lastDirection = 0;
	private lastNormal: THREE.Vector3;

	private constructor(
		readonly upper: Group,
		readonly lower: Group,
		readonly upperAnimator: RuntimeBoneAnimator,
		readonly lowerAnimator: RuntimeBoneAnimator,
		grab: THREE.Vector3,
		data: {
			shoulder: THREE.Vector3;
			upperLength: number;
			lowerLength: number;
			normal: THREE.Vector3;
			elbowDirection: THREE.Vector3;
			handDirection: THREE.Vector3;
		},
	) {
		this.shoulder = data.shoulder;
		this.grabStart = grab.clone();
		this.upperLength = data.upperLength;
		this.lowerLength = data.lowerLength;
		this.normalStart = data.normal;
		this.lastNormal = data.normal.clone();
		this.upperWorldStart = upper.mesh.getWorldQuaternion(new THREE.Quaternion());
		this.lowerWorldStart = lower.mesh.getWorldQuaternion(new THREE.Quaternion());
		this.upperParentInverse = upper.mesh.parent!.getWorldQuaternion(new THREE.Quaternion()).invert();
		this.upperBasisInverse = basis(data.elbowDirection, data.normal).invert();
		this.lowerBasisInverse = basis(data.handDirection, data.normal).invert();

		this.bendRest = bendRestOf(lower);
		this.lastDirection = lower.mesh.rotation.y;
	}

	/** 사슬을 만들 수 없으면(길이가 0 등) null */
	static create(
		upper: Group,
		lower: Group,
		upperAnimator: RuntimeBoneAnimator,
		lowerAnimator: RuntimeBoneAnimator,
		grab: THREE.Vector3,
	): TwoBoneIk | null {
		Canvas.scene.updateMatrixWorld();
		const shoulder = upper.mesh.getWorldPosition(new THREE.Vector3());
		const elbow = lower.mesh.getWorldPosition(new THREE.Vector3());
		const upperLength = shoulder.distanceTo(elbow);
		const lowerLength = elbow.distanceTo(grab);
		const reach = shoulder.distanceTo(grab);
		if (upperLength < 0.01 || lowerLength < 0.01 || reach < 0.01) return null;

		const toward = grab.clone().sub(shoulder).normalize();
		const elbowOffset = elbow.clone().sub(shoulder);
		let side = elbowOffset.clone().sub(toward.clone().multiplyScalar(elbowOffset.dot(toward)));
		if (side.length() < upperLength * 0.02) {
			const isLeg = /leg|knee|foot|shin|thigh/.test(normalizeBoneName(`${upper.name}_${lower.name}`));
			const pole = new THREE.Vector3(0, 0, isLeg ? -1 : 1).transformDirection(Project!.model_3d.matrixWorld);
			side = pole.sub(toward.clone().multiplyScalar(pole.dot(toward)));
			if (side.length() < 1e-4) side = new THREE.Vector3(1, 0, 0).sub(toward.clone().multiplyScalar(toward.x));
		}
		side.normalize();
		const normal = new THREE.Vector3().crossVectors(side, toward).normalize();

		return new TwoBoneIk(upper, lower, upperAnimator, lowerAnimator, grab, {
			shoulder,
			upperLength,
			lowerLength,
			normal,
			elbowDirection: elbowOffset.normalize(),
			handDirection: grab.clone().sub(elbow).normalize(),
		});
	}

	/** 마우스 위치로 사슬을 풀고 두 뼈의 키프레임에 쓴다 */
	apply(point: { clientX: number; clientY: number }, upperKeyframe: RuntimeKeyframe, lowerKeyframe: RuntimeKeyframe): void {
		const ray = getMouseRay(point);
		const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(getCameraDirection(), this.grabStart);
		const target = ray.intersectPlane(plane, new THREE.Vector3());
		if (!target) return;

		const toTarget = target.sub(this.shoulder);
		let distance = toTarget.length();
		if (distance < 1e-4) return;
		const toward = toTarget.normalize();
		distance = Math.clamp(
			distance,
			Math.abs(this.upperLength - this.lowerLength) + 1e-3,
			this.upperLength + this.lowerLength - 1e-3,
		);

		let normal = this.normalStart.clone().sub(toward.clone().multiplyScalar(this.normalStart.dot(toward)));
		if (normal.length() < 1e-4) normal = this.lastNormal.clone();
		normal.normalize();
		this.lastNormal = normal.clone();
		const side = new THREE.Vector3().crossVectors(toward, normal);

		// 코사인 법칙으로 어깨에서 팔꿈치까지의 각
		const cos = Math.clamp(
			(this.upperLength ** 2 + distance ** 2 - this.lowerLength ** 2) / (2 * this.upperLength * distance),
			-1,
			1,
		);
		const sin = Math.sqrt(1 - cos * cos);
		const elbow = this.shoulder
			.clone()
			.add(toward.clone().multiplyScalar(cos * this.upperLength))
			.add(side.clone().multiplyScalar(sin * this.upperLength));
		const hand = this.shoulder.clone().add(toward.clone().multiplyScalar(distance));

		const upperDirection = elbow.clone().sub(this.shoulder).normalize();
		const lowerDirection = hand.clone().sub(elbow).normalize();
		const upperWorld = basis(upperDirection, normal).multiply(this.upperBasisInverse).multiply(this.upperWorldStart);
		const lowerWorld = basis(lowerDirection, normal).multiply(this.lowerBasisInverse).multiply(this.lowerWorldStart);

		const upperTarget = this.upperAnimator.rotation_global
			? upperWorld
			: this.upperParentInverse.clone().multiply(upperWorld);
		writeRotationToKeyframe(this.upper, this.upperAnimator, upperKeyframe, upperTarget);

		const upperWorldInverse = upperWorld.clone().invert();
		if (this.bendRest) {
			// 아래 뼈 방향(위 뼈 로컬)을 Ry(방향)·Rx(굽힘) 으로 나타낸다
			const v = lowerDirection.clone().applyQuaternion(upperWorldInverse);
			const { bend, direction } = bendAngles(this.bendRest, v, this.lastDirection);
			this.lastDirection = direction;
			writeBendKeyframe(this.lower, lowerKeyframe, bend, direction);
		} else {
			const lowerTarget = this.lowerAnimator.rotation_global
				? lowerWorld
				: upperWorldInverse.multiply(lowerWorld);
			writeRotationToKeyframe(this.lower, this.lowerAnimator, lowerKeyframe, lowerTarget);
		}
	}
}
