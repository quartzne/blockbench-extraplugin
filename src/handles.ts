// 부위 끝의 잡기 손잡이.
// 뼈가 가진 큐브 상자에서 가장 긴 축을 따라 피벗에서 먼 쪽 면의 가운데를 "끝"으로 본다.
// PlayerAnimator 템플릿이면 위팔 → 팔꿈치, 아래팔(_bend) → 손끝, 머리 → 정수리, 다리 → 무릎·발끝.

import type { SkeletonOverlay } from './overlay';
import { projectToScreen } from './util';

export const HANDLE_PICK_RADIUS_PX = 12;

export interface BoneHandle {
	group: Group;
	world: THREE.Vector3;
}

/** 뼈의 끝 위치 (뼈 로컬, 피벗 기준). 큐브가 없으면 null */
export function boneTipLocal(group: Group): THREE.Vector3 | null {
	const cubes = group.children.filter((child): child is Cube => child instanceof Cube && child.visibility !== false);
	if (!cubes.length) return null;

	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (const cube of cubes) {
		for (let i = 0; i < 3; i++) {
			min[i] = Math.min(min[i], cube.from[i] - group.origin[i], cube.to[i] - group.origin[i]);
			max[i] = Math.max(max[i], cube.from[i] - group.origin[i], cube.to[i] - group.origin[i]);
		}
	}
	const size = [0, 1, 2].map((i) => max[i] - min[i]);
	const center = [0, 1, 2].map((i) => (min[i] + max[i]) / 2);

	// 가장 긴 축. 거의 같은 길이면(머리처럼 정육면체) 피벗에서 더 치우친 축
	const longest = Math.max(...size);
	const candidates = [0, 1, 2].filter((i) => size[i] >= longest * 0.9);
	const axis = candidates.reduce((best, i) => (Math.abs(center[i]) > Math.abs(center[best]) ? i : best), candidates[0]);

	const tip = center.slice();
	tip[axis] = Math.abs(min[axis]) > Math.abs(max[axis]) ? min[axis] : max[axis];
	return new THREE.Vector3(tip[0], tip[1], tip[2]);
}

/** 지금 자세에서 모든 뼈의 끝 손잡이 (월드 좌표) */
export function boneHandles(): BoneHandle[] {
	const handles: BoneHandle[] = [];
	for (const group of Group.all) {
		if (group.visibility === false || !group.mesh) continue;
		const tip = boneTipLocal(group);
		if (!tip) continue;
		handles.push({ group, world: group.mesh.localToWorld(tip) });
	}
	return handles;
}

/**
 * 도구를 고른 동안 손잡이를 보여 주고, 마우스를 올린 손잡이를 노랗게 표시하며 커서를 바꾼다.
 * busy() 가 true 인 동안(끄는 중)은 건드리지 않는다.
 */
export function handleHover(overlay: SkeletonOverlay, cursor: () => string, busy: () => boolean) {
	const onMove = (event: PointerEvent) => {
		if (busy()) return;
		const handle = findHandleNear(event);
		overlay.setHoveredHandle(handle?.group ?? null);
		Interface.preview.style.cursor = handle ? 'pointer' : cursor();
	};
	return {
		attach() {
			overlay.setHandlesVisible(true);
			Interface.preview.addEventListener('pointermove', onMove);
		},
		detach() {
			Interface.preview.removeEventListener('pointermove', onMove);
			overlay.setHandlesVisible(false);
			overlay.setHoveredHandle(null);
		},
	};
}

/** 화면에서 마우스 가까이 있는 손잡이 */
export function findHandleNear(point: { clientX: number; clientY: number }): BoneHandle | null {
	Canvas.scene.updateMatrixWorld();
	let best: BoneHandle | null = null;
	let bestDistance = HANDLE_PICK_RADIUS_PX;
	for (const handle of boneHandles()) {
		if (handle.group.locked) continue;
		const screen = projectToScreen(handle.world);
		if (screen.behind) continue;
		const distance = Math.hypot(screen.x - point.clientX, screen.y - point.clientY);
		if (distance < bestDistance) {
			bestDistance = distance;
			best = handle;
		}
	}
	return best;
}
