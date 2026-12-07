// 편집 모드: 묶기 도구
//
// - 관절(점) 클릭: 묶을 뼈를 고른다 (아웃라이너에서 그룹을 골라도 된다)
// - 큐브 클릭 또는 칠하듯 끌기: 고른 뼈에 묶는다. Shift: 풀어서 루트로
// - Ctrl + 드래그로 큐브들을 감싼 뒤 관절 위치를 클릭: 새 뼈를 만들어 감싼 큐브를 묶는다
//   (빈 곳을 클릭하면 감싼 큐브들의 가운데, Esc 는 취소)

import { desc, plural, tr } from './lang';
import type { SkeletonOverlay } from './overlay';
import { createBoneGroup, findJointNear, jointPointFromClick, reparentKeepingWorld, worldToOrigin } from './rig';
import { type Cleanup, type RaycastResult, createToolbar, deleteTool, disposeToolbar, getPreview } from './util';

const MIN_BOX_PX = 4;

interface PaintState {
	target: Group | null;
	changed: number;
	touched: Set<Cube>;
}

interface BoxState {
	startX: number;
	startY: number;
	parent: Group | null;
	rect: HTMLElement;
}

interface PendingBone {
	cubes: Cube[];
	parent: Group | null;
}

export function setupBindTool(overlay: SkeletonOverlay): Cleanup {
	let paint: PaintState | null = null;
	let box: BoxState | null = null;
	let pending: PendingBone | null = null;

	const toolbar = createToolbar('mouse_rig_bind_toolbar', ['mouse_rig_auto_assign', 'mouse_rig_player_template']);

	// ---------- 칠해서 묶기 ----------

	function bindCube(cube: Cube) {
		const s = paint;
		if (!s || s.touched.has(cube) || cube.locked) return;
		s.touched.add(cube);
		if (reparentKeepingWorld(cube, s.target)) s.changed++;
		cube.markAsSelected();
		updateSelection();
	}

	function startPaint(cube: Cube, unbind: boolean) {
		const target = unbind ? null : (Group.first_selected ?? null);
		if (!unbind && !target) {
			Blockbench.showQuickMessage(tr('Click a joint (dot) first to choose the bone to bind to', '먼저 관절(점)을 클릭해 묶을 뼈를 고르세요'), 2000);
			return;
		}
		Undo.initEdit({ outliner: true, elements: Cube.all.filter((c) => !c.locked), selection: true });
		if (target) target.select();
		else unselectAllElements();
		paint = { target, changed: 0, touched: new Set() };
		bindCube(cube);
		document.addEventListener('pointermove', onPaintMove);
		document.addEventListener('pointerup', finishPaint);
		window.addEventListener('blur', finishPaint);
	}

	function onPaintMove(event: PointerEvent) {
		if (!paint) return;
		const hit = Preview.selected.raycast(event);
		if (hit && hit.type === 'element' && hit.element instanceof Cube) bindCube(hit.element);
	}

	function finishPaint() {
		const s = paint;
		if (!s) return;
		paint = null;
		document.removeEventListener('pointermove', onPaintMove);
		document.removeEventListener('pointerup', finishPaint);
		window.removeEventListener('blur', finishPaint);
		if (!s.changed) {
			Undo.cancelEdit(false);
			return;
		}
		Canvas.updateAllBones();
		if (s.target) s.target.select();
		updateSelection();
		Undo.finishEdit(s.target ? tr('Bind to Bone', '뼈에 묶기') : tr('Unbind', '묶기 풀기'), {
			outliner: true,
			elements: Cube.all.filter((c) => !c.locked),
			selection: true,
		});
		Blockbench.showQuickMessage(
			s.target
				? tr(`Bound ${plural(s.changed, 'cube')} to '${s.target.name}'`, `큐브 ${s.changed}개를 '${s.target.name}'에 묶었습니다`)
				: tr(`Unbound ${plural(s.changed, 'cube')}`, `큐브 ${s.changed}개를 풀었습니다`),
			1500,
		);
	}

	// ---------- 감싸서 새 뼈 만들기 ----------

	function startBox(event: MouseEvent) {
		const rect = Interface.createElement('div', {
			style:
				'position:fixed;pointer-events:none;z-index:30;border:1px dashed #33ccff;background:rgba(51,204,255,0.12);',
		});
		document.body.append(rect);
		box = { startX: event.clientX, startY: event.clientY, parent: Group.first_selected ?? null, rect };
		updateBox(event);
		document.addEventListener('pointermove', updateBox);
		document.addEventListener('pointerup', finishBox);
		window.addEventListener('blur', cancelBox);
	}

	function boxBounds(event: { clientX: number; clientY: number }) {
		const b = box!;
		return {
			left: Math.min(b.startX, event.clientX),
			top: Math.min(b.startY, event.clientY),
			right: Math.max(b.startX, event.clientX),
			bottom: Math.max(b.startY, event.clientY),
		};
	}

	function updateBox(event: { clientX: number; clientY: number }) {
		if (!box) return;
		const { left, top, right, bottom } = boxBounds(event);
		Object.assign(box.rect.style, {
			left: `${left}px`,
			top: `${top}px`,
			width: `${right - left}px`,
			height: `${bottom - top}px`,
		});
	}

	function endBoxListeners() {
		document.removeEventListener('pointermove', updateBox);
		document.removeEventListener('pointerup', finishBox);
		window.removeEventListener('blur', cancelBox);
		box?.rect.remove();
	}

	function cancelBox() {
		endBoxListeners();
		box = null;
	}

	function finishBox(event: PointerEvent) {
		if (!box) return;
		const bounds = boxBounds(event);
		const parent = box.parent;
		endBoxListeners();
		box = null;
		if (bounds.right - bounds.left < MIN_BOX_PX || bounds.bottom - bounds.top < MIN_BOX_PX) return;

		const preview = getPreview();
		const cubes = Cube.all.filter((cube) => {
			if (cube.locked || cube.visibility === false || !cube.mesh) return false;
			const projected = cube.getWorldCenter().project(preview.camera);
			if (projected.z > 1) return false;
			const canvasRect = preview.canvas.getBoundingClientRect();
			const x = canvasRect.left + ((projected.x + 1) / 2) * canvasRect.width;
			const y = canvasRect.top + ((1 - projected.y) / 2) * canvasRect.height;
			return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
		});
		if (!cubes.length) {
			Blockbench.showQuickMessage(tr('No cubes inside the box', '감싼 큐브가 없습니다'), 1500);
			return;
		}

		pending = { cubes, parent };
		Undo.initSelection();
		unselectAllElements();
		for (const cube of cubes) cube.markAsSelected();
		updateSelection();
		Undo.finishSelection(tr('Box-Select Cubes to Bind', '묶을 큐브 감싸기'));
		document.addEventListener('keydown', onPendingKey, true);
		Blockbench.showQuickMessage(
			tr(
				`${plural(cubes.length, 'cube')}: click where the new bone's joint should go (empty space: center, Esc: cancel)`,
				`큐브 ${cubes.length}개: 새 뼈의 관절 위치를 클릭하세요 (빈 곳: 가운데, Esc: 취소)`,
			),
			3000,
		);
	}

	function onPendingKey(event: KeyboardEvent) {
		if (pending && event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			cancelPending();
			Blockbench.showQuickMessage(tr('New bone canceled', '새 뼈 만들기를 취소했습니다'), 1000);
		}
	}

	function cancelPending() {
		pending = null;
		document.removeEventListener('keydown', onPendingKey, true);
	}

	function placePendingBone(data: RaycastResult, event: MouseEvent) {
		const p = pending!;
		cancelPending();

		let point: THREE.Vector3;
		if (data.type === 'element' && data.intersects?.length) {
			point = jointPointFromClick(data, event, event.shiftKey);
		} else {
			const bounds = new THREE.Box3();
			for (const cube of p.cubes) bounds.expandByObject(cube.mesh);
			point = bounds.getCenter(new THREE.Vector3());
		}

		Undo.initEdit({ outliner: true, elements: p.cubes, groups: [], selection: true });
		const group = createBoneGroup('bone', worldToOrigin(point, p.parent), p.parent);
		for (const cube of p.cubes) reparentKeepingWorld(cube, group);
		Canvas.updateAllBones();
		group.select();
		updateSelection();
		Undo.finishEdit(tr('Create Bone from Box Selection', '감싸서 뼈 만들기'), { outliner: true, elements: p.cubes, groups: [group], selection: true });
		Blockbench.showQuickMessage(
			tr(`Bound ${plural(p.cubes.length, 'cube')} to '${group.name}'`, `'${group.name}'에 큐브 ${p.cubes.length}개를 묶었습니다`),
			1500,
		);
	}

	// ---------- 클릭 ----------

	function onCanvasClick(data: RaycastResult) {
		const event = data.event as MouseEvent;
		if (!Format.bone_rig) {
			Blockbench.showQuickMessage(tr('This model format does not support bone rigs', '이 모델 형식은 뼈 리그를 지원하지 않습니다'), 2000);
			return;
		}
		if (pending) {
			placePendingBone(data, event);
			return;
		}
		if (event.ctrlKey || event.metaKey) {
			startBox(event);
			return;
		}
		const joint = findJointNear(event);
		if (joint) {
			Undo.initSelection();
			joint.select();
			Undo.finishSelection(tr('Choose Bone to Bind', '묶을 뼈 고르기'));
			Blockbench.showQuickMessage(
				tr(
					`'${joint.name}': click or paint cubes to bind them (click overlapping joints again for the next bone)`,
					`'${joint.name}': 큐브를 클릭하거나 칠하면 묶입니다 (겹친 관절은 다시 클릭하면 다음 뼈)`,
				),
				2000,
			);
			return;
		}
		if (data.type === 'element' && data.element instanceof Cube) {
			startPaint(data.element, event.shiftKey);
		}
	}

	const tool = new Tool('mouse_rig_bind_tool', {
		name: tr('Bind Cubes', '묶기'),
		description: desc(
			'Click a joint: choose the bone to bind to. Click or paint cubes: bind them to that bone (Shift: unbind). Ctrl+drag a box, then click a joint position: bind into a new bone',
			'관절 클릭: 묶을 뼈 고르기. 큐브 클릭·칠하기: 그 뼈에 묶기 (Shift: 풀기). Ctrl+드래그로 감싼 뒤 관절 위치 클릭: 새 뼈로 묶기',
		),
		icon: 'call_merge',
		category: 'tools',
		modes: ['edit'],
		selectElements: false,
		transformerMode: 'hidden',
		cursor: 'cell',
		toolbar: 'mouse_rig_bind_toolbar',
		onCanvasClick,
		onSelect() {
			overlay.setVisible(true);
		},
		onUnselect() {
			finishPaint();
			cancelBox();
			cancelPending();
			overlay.setVisible(false);
		},
	});
	Toolbox.add(tool);

	return () => {
		finishPaint();
		cancelBox();
		cancelPending();
		deleteTool(tool);
		disposeToolbar(toolbar);
	};
}
