// 포즈 끌기 "축 하나씩" 방식.
// 시작할 때 키프레임의 X·Y·Z 각각을 조금씩 돌려 보고, 잡은 점이 화면에서 어느 쪽으로 얼마나 움직이는지 잰다.
// 처음 끈 방향과 가장 잘 맞는 축 하나만 돌리므로, 다른 축 값은 그대로이고 각도도 스냅된다.

import { type RuntimeKeyframe, projectToScreen } from './util';

const AXES = ['x', 'y', 'z'] as const;
export const AXIS_NAMES = ['X', 'Y', 'Z'];
/** 축을 재 볼 때 돌려 보는 각도 (라디안) */
const PROBE = 0.02;
/** 이보다 둔한 축은 이 감도로 친다 (피벗 가까이를 잡아도 너무 휙휙 돌지 않게). 픽셀/라디안 */
const MIN_RATE = 80;
/** 이만큼 끌어야 축을 정한다 (픽셀) */
const LOCK_DISTANCE = 6;

export type AxisIndex = 0 | 1 | 2;

export function snapDegrees(value: number, step: number): number {
	return step > 0 ? Math.round(value / step) * step : Math.roundTo(value, 2);
}

export class AxisDrag {
	axis: AxisIndex | null = null;
	private readonly grabLocal: THREE.Vector3;
	private startValues: number[] = [];
	private rates: THREE.Vector2[] = [];
	private start = { x: 0, y: 0 };

	constructor(
		private readonly group: Group,
		private readonly keyframe: RuntimeKeyframe,
		grabWorld: THREE.Vector3,
		point: { clientX: number; clientY: number },
		private readonly snap: number,
	) {
		this.group.mesh.updateMatrixWorld(true);
		this.grabLocal = this.group.mesh.worldToLocal(grabWorld.clone());
		this.anchor(point);
	}

	/** 지금 자세와 마우스 위치를 새 기준으로 삼는다 (축을 바꿀 때) */
	private anchor(point: { clientX: number; clientY: number }) {
		this.start = { x: point.clientX, y: point.clientY };
		this.startValues = AXES.map((axis) => this.keyframe.calc(axis));
		this.measure();
	}

	private measure() {
		const mesh = this.group.mesh;
		mesh.updateMatrixWorld(true);
		const base = projectToScreen(mesh.localToWorld(this.grabLocal.clone()));
		this.rates = AXES.map((axis) => {
			const saved = mesh.rotation[axis];
			mesh.rotation[axis] = saved + PROBE;
			mesh.updateMatrixWorld(true);
			const moved = projectToScreen(mesh.localToWorld(this.grabLocal.clone()));
			mesh.rotation[axis] = saved;
			return new THREE.Vector2((moved.x - base.x) / PROBE, (moved.y - base.y) / PROBE);
		});
		mesh.updateMatrixWorld(true);
	}

	/** 키로 축을 고른다. 지금 자세에서 다시 시작한다 */
	lock(axis: AxisIndex, point: { clientX: number; clientY: number }) {
		this.anchor(point);
		this.axis = axis;
	}

	/** 마우스 위치에 맞는 [축, 새 값(도)]. 아직 축을 정할 만큼 안 움직였으면 null */
	update(point: { clientX: number; clientY: number }): { axis: AxisIndex; value: number } | null {
		const drag = new THREE.Vector2(point.clientX - this.start.x, point.clientY - this.start.y);
		if (this.axis === null) {
			if (drag.length() < LOCK_DISTANCE) return null;
			const strongest = Math.max(...this.rates.map((rate) => rate.length()));
			if (strongest < 1e-6) return null;
			let best = -1;
			let bestScore = -1;
			this.rates.forEach((rate, i) => {
				if (rate.length() < strongest * 0.2) return;
				const score = Math.abs(drag.dot(rate)) / (drag.length() * rate.length());
				if (score > bestScore) {
					bestScore = score;
					best = i;
				}
			});
			if (best < 0) return null;
			this.axis = best as AxisIndex;
		}
		const rate = this.rates[this.axis];
		const length = rate.length();
		if (length < 1e-6) return { axis: this.axis, value: this.startValues[this.axis] };
		const radians = drag.dot(rate) / length / Math.max(length, MIN_RATE);
		const value = snapDegrees(this.startValues[this.axis] + Math.radToDeg(radians), this.snap);
		return { axis: this.axis, value };
	}
}
