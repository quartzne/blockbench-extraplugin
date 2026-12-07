// 편집 모드: 클릭으로 뼈대(그룹 + 피벗) 만들기, 큐브를 가까운 뼈에 자동으로 넣기

import { desc, plural, tr } from './lang';
import type { SkeletonOverlay } from './overlay';
import { createBoneGroup, findJointNear, jointPointFromClick, reparentKeepingWorld, worldToOrigin } from './rig';
import { type Cleanup, type RaycastResult, createToolbar, deleteBarItem, deleteTool, disposeToolbar } from './util';

export function setupSkeletonTool(overlay: SkeletonOverlay): Cleanup {
	// 값은 rig.ts 의 snapJointValue 가 BarItems 에서 직접 읽는다 (묶기 도구도 같은 설정을 쓴다)
	const snapSelect = new BarSelect('mouse_rig_joint_snap', {
		name: tr('Joint Snap', '관절 위치 맞춤'),
		description: desc('Snaps new joint coordinates to this step', '새 관절 좌표를 이 간격에 맞춥니다'),
		category: 'edit',
		condition: { modes: ['edit'] },
		value: '0.5',
		options: {
			'0': tr('No Snap', '맞춤 없음'),
			'0.25': '0.25',
			'0.5': '0.5',
			'1': '1',
		},
	});

	const autoAssign = new Action('mouse_rig_auto_assign', {
		name: tr('Assign Cubes to Nearest Bone', '큐브를 가까운 뼈에 넣기'),
		description: desc(
			'Moves the selected cubes (all cubes if none are selected) into the nearest bone group, keeping their visible position',
			'선택한 큐브(없으면 모든 큐브)를 가장 가까운 뼈 그룹으로 옮깁니다. 보이는 위치는 그대로 둡니다',
		),
		icon: 'device_hub',
		category: 'edit',
		condition: { modes: ['edit'] },
		click: autoAssignCubes,
	});

	const toolbar = createToolbar('mouse_rig_bone_toolbar', [
		'mouse_rig_joint_snap',
		'mouse_rig_auto_assign',
		'mouse_rig_player_template',
	]);

	// ---------- 관절 찍기 ----------

	function createBone(worldPoint: THREE.Vector3) {
		const parent = Group.first_selected ?? null;
		const origin = worldToOrigin(worldPoint, parent);
		Undo.initEdit({ outliner: true, groups: [], selection: true });
		const group = createBoneGroup('bone', origin, parent);
		group.select();
		Undo.finishEdit(tr('Place Bone', '뼈 찍기'), { outliner: true, groups: [group], selection: true });
		updateSelection();
	}

	function onCanvasClick(data: RaycastResult) {
		const event = data.event as MouseEvent;
		if (!Format.bone_rig) {
			Blockbench.showQuickMessage(tr('This model format does not support bone rigs', '이 모델 형식은 뼈 리그를 지원하지 않습니다'), 2000);
			return;
		}

		const joint = findJointNear(event);
		if (joint) {
			Undo.initSelection();
			joint.select();
			Undo.finishSelection(tr('Select Bone', '뼈 선택'));
			Blockbench.showQuickMessage(
				tr(
					`Selected '${joint.name}' (click overlapping joints again for the next bone)`,
					`'${joint.name}' 선택 (겹친 관절은 다시 클릭하면 다음 뼈)`,
				),
				1500,
			);
			return;
		}

		if (data.type !== 'element' || !data.intersects?.length) {
			// 빈 곳 클릭: 선택을 풀어 다음 클릭이 새 뼈대의 뿌리가 되게 한다
			Undo.initSelection();
			unselectAllElements();
			Undo.finishSelection(tr('Deselect', '선택 해제'));
			updateSelection();
			return;
		}

		createBone(jointPointFromClick(data, event, event.shiftKey));
	}

	// ---------- 큐브 자동 배정 ----------

	function autoAssignCubes() {
		const bones = Group.all.filter((group) => group.mesh && group.visibility !== false);
		if (!bones.length) {
			Blockbench.showQuickMessage(tr('Create bones first', '먼저 뼈를 만드세요'), 2000);
			return;
		}
		const cubes = (Cube.selected.length ? Cube.selected : Cube.all).filter((cube) => !cube.locked);
		if (!cubes.length) return;

		Canvas.scene.updateMatrixWorld();
		type Segment = { owner: Group; start: THREE.Vector3; end: THREE.Vector3 | null };
		const segments: Segment[] = [];
		for (const bone of bones) {
			const start = bone.mesh.getWorldPosition(new THREE.Vector3());
			const children = bone.children.filter((child): child is Group => child instanceof Group && !!child.mesh);
			if (!children.length) {
				// 끝 뼈는 부모에서 이어지는 방향으로 같은 길이만큼 뻗은 것으로 본다 (손, 발, 머리 같은 끝부분)
				const parent = bone.parent instanceof Group && bone.parent.mesh ? bone.parent : null;
				const end = parent
					? start.clone().multiplyScalar(2).sub(parent.mesh.getWorldPosition(new THREE.Vector3()))
					: null;
				segments.push({ owner: bone, start, end });
			}
			for (const child of children) {
				segments.push({ owner: bone, start, end: child.mesh.getWorldPosition(new THREE.Vector3()) });
			}
		}

		const line = new THREE.Line3();
		const closest = new THREE.Vector3();
		const distanceTo = (segment: Segment, point: THREE.Vector3) => {
			if (!segment.end || segment.start.distanceToSquared(segment.end) < 1e-8) {
				return segment.start.distanceToSquared(point);
			}
			line.set(segment.start, segment.end);
			return line.closestPointToPoint(point, true, closest).distanceToSquared(point);
		};

		Undo.initEdit({ outliner: true, elements: cubes, selection: true });
		let moved = 0;
		for (const cube of cubes) {
			const center = cube.getWorldCenter();
			let best: Group | null = null;
			let bestDistance = Infinity;
			for (const segment of segments) {
				const distance = distanceTo(segment, center);
				if (distance < bestDistance) {
					bestDistance = distance;
					best = segment.owner;
				}
			}
			if (best && reparentKeepingWorld(cube, best)) moved++;
		}
		Canvas.updateAllBones();
		updateSelection();
		Undo.finishEdit(tr('Assign Cubes to Bones', '큐브를 뼈에 넣기'), { outliner: true, elements: cubes, selection: true });
		Blockbench.showQuickMessage(tr(`Moved ${plural(moved, 'cube')}`, `큐브 ${moved}개를 옮겼습니다`), 1500);
	}

	// ---------- 도구 ----------

	const tool = new Tool('mouse_rig_bone_tool', {
		name: tr('Place Bones', '뼈 찍기'),
		description: desc(
			'Click the model to create a joint (group) inside it, attached to the selected bone. Click a joint: select that bone, click empty space: start a new skeleton, Shift: place on the surface',
			'모델을 클릭하면 그 안쪽에 관절(그룹)을 만들고 선택한 뼈에 이어 붙입니다. 관절 클릭: 그 뼈 선택, 빈 곳 클릭: 새 뼈대 시작, Shift: 표면에 찍기',
		),
		icon: 'account_tree',
		category: 'tools',
		modes: ['edit'],
		selectElements: false,
		transformerMode: 'hidden',
		cursor: 'crosshair',
		toolbar: 'mouse_rig_bone_toolbar',
		onCanvasClick,
		onSelect() {
			overlay.setVisible(true);
		},
		onUnselect() {
			overlay.setVisible(false);
		},
	});
	Toolbox.add(tool);

	return () => {
		deleteTool(tool);
		disposeToolbar(toolbar);
		deleteBarItem(snapSelect);
		deleteBarItem(autoAssign);
	};
}
