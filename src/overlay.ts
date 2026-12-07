// 뷰포트에 뼈대(관절 점과 뼈 선), 부위 묶음(자홍색 선), 잡기 손잡이(초록 점)를 그려 주는 오버레이.
// 이 플러그인의 도구를 쓰는 동안만 보인다. 손잡이는 포즈 끌기·궤적 도구에서만 켠다.

import { getLeader } from './follow';
import { boneHandles } from './handles';
import type { Cleanup } from './util';

const COLOR_BONE = new THREE.Color(0xffaa33);
const COLOR_SELECTED = new THREE.Color(0x33ccff);
const COLOR_JOINT = new THREE.Color(0xffffff);
const COLOR_FOLLOW = new THREE.Color(0xff40c0);
const COLOR_HANDLE = new THREE.Color(0x5ce65c);
const COLOR_HANDLE_HOVER = new THREE.Color(0xffe14d);

export interface SkeletonOverlay {
	setVisible(visible: boolean): void;
	setHandlesVisible(visible: boolean): void;
	setHoveredHandle(group: Group | null): void;
	dispose: Cleanup;
}

function makePoints(size: number) {
	const geometry = new THREE.BufferGeometry();
	const material = new THREE.PointsMaterial({
		size,
		sizeAttenuation: false,
		vertexColors: true,
		depthTest: false,
		depthWrite: false,
		transparent: true,
	});
	const points = new THREE.Points(geometry, material);
	points.frustumCulled = false;
	return { geometry, material, points };
}

export function createSkeletonOverlay(): SkeletonOverlay {
	const root = new THREE.Group();
	root.name = 'mouse_rig_skeleton_overlay';

	const lineGeometry = new THREE.BufferGeometry();
	const lineMaterial = new THREE.LineBasicMaterial({
		vertexColors: true,
		depthTest: false,
		depthWrite: false,
		transparent: true,
		opacity: 0.9,
	});
	const lines = new THREE.LineSegments(lineGeometry, lineMaterial);
	lines.frustumCulled = false;
	const joints = makePoints(7);
	const handles = makePoints(11);

	lines.renderOrder = 1000;
	joints.points.renderOrder = 1001;
	handles.points.renderOrder = 1002;
	root.add(lines, joints.points, handles.points);

	let visible = false;
	let handlesVisible = false;
	let hovered: Group | null = null;
	const world = new THREE.Vector3();

	function update() {
		if (!visible || !Project) return;
		const parent = root.parent;
		if (!parent) return;
		parent.updateMatrixWorld();

		const linePositions: number[] = [];
		const lineColors: number[] = [];
		const jointPositions: number[] = [];
		const jointColors: number[] = [];
		const handlePositions: number[] = [];
		const handleColors: number[] = [];

		const toLocal = (group: Group) => {
			group.mesh.getWorldPosition(world);
			return parent.worldToLocal(world).toArray();
		};

		for (const group of Group.all) {
			if (group.visibility === false || !group.mesh) continue;
			const start = toLocal(group);
			const selected = group.selected;
			jointPositions.push(...start);
			jointColors.push(...(selected ? COLOR_SELECTED : COLOR_JOINT).toArray());

			for (const child of group.children) {
				if (!(child instanceof Group) || child.visibility === false || !child.mesh) continue;
				linePositions.push(...start, ...toLocal(child));
				const color = (selected ? COLOR_SELECTED : COLOR_BONE).toArray();
				lineColors.push(...color, ...color);
			}

			const leader = getLeader(group);
			if (leader?.mesh && leader.visibility !== false) {
				linePositions.push(...start, ...toLocal(leader));
				const color = COLOR_FOLLOW.toArray();
				lineColors.push(...color, ...color);
			}
		}

		if (handlesVisible) {
			for (const handle of boneHandles()) {
				handlePositions.push(...parent.worldToLocal(handle.world).toArray());
				const color =
					handle.group === hovered ? COLOR_HANDLE_HOVER : handle.group.selected ? COLOR_SELECTED : COLOR_HANDLE;
				handleColors.push(...color.toArray());
			}
		}

		lineGeometry.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
		lineGeometry.setAttribute('color', new THREE.Float32BufferAttribute(lineColors, 3));
		joints.geometry.setAttribute('position', new THREE.Float32BufferAttribute(jointPositions, 3));
		joints.geometry.setAttribute('color', new THREE.Float32BufferAttribute(jointColors, 3));
		handles.geometry.setAttribute('position', new THREE.Float32BufferAttribute(handlePositions, 3));
		handles.geometry.setAttribute('color', new THREE.Float32BufferAttribute(handleColors, 3));
	}

	Blockbench.on('render_frame', update);

	return {
		setVisible(value: boolean) {
			visible = value;
			if (value) {
				Canvas.scene.add(root);
				update();
			} else {
				handlesVisible = false;
				hovered = null;
				root.parent?.remove(root);
			}
		},
		setHandlesVisible(value: boolean) {
			handlesVisible = value;
			if (!value) hovered = null;
		},
		setHoveredHandle(group: Group | null) {
			hovered = group;
		},
		dispose() {
			Blockbench.removeListener('render_frame', update);
			root.parent?.remove(root);
			lineGeometry.dispose();
			lineMaterial.dispose();
			joints.geometry.dispose();
			joints.material.dispose();
			handles.geometry.dispose();
			handles.material.dispose();
		},
	};
}
