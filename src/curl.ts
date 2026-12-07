// 애니메이션 모드: 사슬 말기.
// 부위를 잡고 끌면 그 뼈와 그 아래로 이어진 뼈가 모두 같은 축·같은 각도만큼 함께 돌아 둥글게 말린다
// (꼬리, 망토, 날개, 촉수, 손가락). 축은 포즈 끌기의 "축 하나씩"처럼 처음 끈 방향으로 정하고, 끄는 중 X/Y/Z 키로 바꾼다.
// PlayerAnimator 굽힘 뼈(*_bend)는 KosmX 가 Z 를 읽지 않으므로, Z축으로 말 때는 [굽힘, 방향] 으로 바꿔 쓴다.

import { AXIS_NAMES, AxisDrag, type AxisIndex, snapDegrees } from './axis';
import { FollowSession, requireAnimation } from './follow';
import { BoneGrab } from './grab';
import { findHandleNear, handleHover } from './handles';
import { type BendRest, bendAngles, bendRestOf, writeBendKeyframe } from './ik';
import { desc, plural, tr } from './lang';
import type { SkeletonOverlay } from './overlay';
import { boneOfElement } from './rig';
import {
	type BoneMesh,
	type Cleanup,
	type RaycastResult,
	type RuntimeBoneAnimator,
	type RuntimeKeyframe,
	blockCameraWhile,
	createToolbar,
	deleteBarItem,
	deleteTool,
	disposeToolbar,
} from './util';

const AXES = ['x', 'y', 'z'] as const;
const AXIS_KEYS: Record<string, AxisIndex> = { x: 0, y: 1, z: 2 };

interface Link {
	group: Group;
	animator: RuntimeBoneAnimator;
	keyframe: RuntimeKeyframe;
	/** 지금 축으로 돌리기 시작할 때의 키프레임 값 (도) */
	start: number[];
	bend: BendRest | null;
	lastDirection: number;
}

interface CurlState {
	links: Link[];
	grab: BoneGrab;
	axisDrag: AxisDrag;
	follow: FollowSession;
	startWorld: THREE.Quaternion;
	lastEvent: MouseEvent;
}

/** root 와 그 아래 모든 뼈 (잠긴 뼈는 빼고 그 아래는 이어 간다) */
function chainFrom(root: Group): Group[] {
	const out: Group[] = [];
	const walk = (group: Group) => {
		if (!group.locked) out.push(group);
		for (const child of group.children) {
			if (child instanceof Group) walk(child);
		}
	};
	walk(root);
	return out;
}

export function setupCurlTool(overlay: SkeletonOverlay): Cleanup {
	let curl: CurlState | null = null;

	// 선택 상자는 막대 하나에만 들어갈 수 있어서 포즈 끌기의 각도 스냅과 따로 둔다
	const snapSelect = new BarSelect('mouse_rig_curl_snap', {
		name: tr('Angle Snap', '각도 스냅'),
		description: desc('Snaps the angle added to each segment to this step', '마디마다 더하는 각도를 이 간격에 맞춥니다'),
		category: 'animation',
		condition: { modes: ['animate'] },
		value: '5',
		options: {
			'0': tr('No Snap', '스냅 없음'),
			'1': '1°',
			'5': '5°',
			'15': '15°',
		},
	});
	const angleSnap = () => Number(snapSelect.value) || 0;

	const toolbar = createToolbar('mouse_rig_curl_toolbar', ['mouse_rig_curl_snap']);

	function undoKeyframes(s: CurlState): RuntimeKeyframe[] {
		return [...s.links.flatMap((link) => link.animator.rotation), ...s.follow.keyframes()];
	}

	function startCurl(data: RaycastResult) {
		if (curl) return;
		const event = data.event as MouseEvent;

		// 손잡이를 먼저 본다. 없으면 클릭한 부위
		let group: Group | null = null;
		let grabPoint: THREE.Vector3 | null = null;
		const handle = findHandleNear(event);
		if (handle) {
			group = handle.group;
			grabPoint = handle.world.clone();
		} else if (data.type === 'element' && data.element && data.intersects?.length) {
			group = boneOfElement(data.element, event.ctrlKey || event.metaKey);
			grabPoint = data.intersects[0].point.clone();
			if (!group) {
				Blockbench.showQuickMessage(tr('This part is not inside a bone (group)', '이 부위는 뼈(그룹) 안에 있지 않습니다'), 2000);
				return;
			}
		}
		if (!group || !grabPoint || group.locked) return;

		const animation = requireAnimation();
		if (!animation) return;
		if (Timeline.playing) Timeline.pause();
		group.select();

		const chain = chainFrom(group)
			.map((bone) => ({ bone, animator: animation.getBoneAnimator(bone) as unknown as RuntimeBoneAnimator | null }))
			.filter((entry): entry is { bone: Group; animator: RuntimeBoneAnimator } => !!entry.animator);
		if (!chain.length || chain[0].bone !== group) return;

		const grab = new BoneGrab(group, chain[0].animator, grabPoint, event);
		const follow = new FollowSession(group, animation, grab.pivot, false);
		Undo.initEdit({
			keyframes: [...chain.flatMap((entry) => entry.animator.rotation), ...follow.keyframes()] as any,
		});
		const links: Link[] = chain.map(({ bone, animator }) => {
			const keyframe = animator.getOrMakeKeyframe('rotation').result;
			return {
				group: bone,
				animator,
				keyframe,
				start: AXES.map((axis) => keyframe.calc(axis)),
				bend: bendRestOf(bone),
				lastDirection: bone.mesh.rotation.y,
			};
		});
		links[0].keyframe.select();

		curl = {
			links,
			grab,
			// 스냅은 마디마다 더하는 각도에 따로 맞추므로 여기서는 끈다
			axisDrag: new AxisDrag(group, links[0].keyframe, grabPoint, event, 0),
			follow,
			startWorld: group.mesh.getWorldQuaternion(new THREE.Quaternion()),
			lastEvent: event,
		};

		overlay.setHoveredHandle(group);
		Interface.preview.style.cursor = 'grabbing';
		Blockbench.setCursorTooltip(tr(plural(links.length, 'segment'), `${links.length}마디`));
		document.addEventListener('pointermove', onPointerMove);
		document.addEventListener('pointerup', onPointerUp);
		document.addEventListener('keydown', onKeyDown, true);
		window.addEventListener('blur', onPointerUp);
	}

	/** 굽힘 뼈를 Z축으로 말 때: 돌린 뒤 끝 방향을 [굽힘, 방향] 으로 바꿔 쓴다 */
	function writeBendCurl(link: Link, rest: BendRest, delta: number) {
		const mesh = link.group.mesh as unknown as BoneMesh;
		const base = mesh.pre_rotation ?? mesh.fix_rotation;
		const euler = new THREE.Euler(
			base.x + Math.degToRad(link.start[0]),
			base.y + Math.degToRad(link.start[1]),
			base.z + Math.degToRad(link.start[2] + delta),
			mesh.rotation.order,
		);
		const v = new THREE.Vector3(0, rest === 'down' ? -1 : 1, 0).applyQuaternion(new THREE.Quaternion().setFromEuler(euler));
		const { bend, direction } = bendAngles(rest, v, link.lastDirection);
		link.lastDirection = direction;
		writeBendKeyframe(link.group, link.keyframe, bend, direction);
	}

	function applyCurl(s: CurlState, axis: AxisIndex, delta: number) {
		for (const link of s.links) {
			if (link.bend && axis === 2) writeBendCurl(link, link.bend, delta);
			else link.keyframe.set(AXES[axis], Math.roundTo(link.start[axis] + delta, 4));
		}
		Animator.preview();
		if (s.follow.size) {
			// 묶인 부위(부위 묶기)는 맨 위 뼈가 돈 만큼 따라 돈다
			const now = s.grab.group.mesh.getWorldQuaternion(new THREE.Quaternion());
			s.follow.applyAtCurrentTime(s.grab.rotationMatrix(now.multiply(s.startWorld.clone().invert())));
			Animator.preview();
		}
		Blockbench.setCursorTooltip(
			tr(
				`${AXIS_NAMES[axis]} ${Math.roundTo(delta, 2)}° × ${plural(s.links.length, 'segment')}`,
				`${AXIS_NAMES[axis]} ${Math.roundTo(delta, 2)}° × ${s.links.length}마디`,
			),
		);
	}

	function onPointerMove(event: PointerEvent) {
		const s = curl;
		if (!s) return;
		s.lastEvent = event;
		const result = s.axisDrag.update(event);
		if (!result) return;
		applyCurl(s, result.axis, snapDegrees(result.value - s.links[0].start[result.axis], angleSnap()));
	}

	function onPointerUp() {
		finishCurl(false);
	}

	function onKeyDown(event: KeyboardEvent) {
		const s = curl;
		if (!s) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			finishCurl(true);
			return;
		}
		const axis = AXIS_KEYS[event.key.toLowerCase()];
		if (axis === undefined) return;
		event.preventDefault();
		event.stopPropagation();
		// 지금까지 만 것을 두고, 지금 자세에서 새 축으로 다시 시작한다
		for (const link of s.links) link.start = AXES.map((name) => link.keyframe.calc(name));
		s.axisDrag.lock(axis, s.lastEvent);
		Blockbench.setCursorTooltip(
			tr(`${AXIS_NAMES[axis]} axis × ${plural(s.links.length, 'segment')}`, `${AXIS_NAMES[axis]}축 × ${s.links.length}마디`),
		);
	}

	function finishCurl(cancel: boolean) {
		const s = curl;
		if (!s) return;
		curl = null;
		document.removeEventListener('pointermove', onPointerMove);
		document.removeEventListener('pointerup', onPointerUp);
		document.removeEventListener('keydown', onKeyDown, true);
		window.removeEventListener('blur', onPointerUp);
		Interface.preview.style.cursor = tool.cursor || 'default';
		Blockbench.setCursorTooltip();
		overlay.setHoveredHandle(null);

		Undo.finishEdit(tr('Curl Chain', '사슬 말기'), { keyframes: undoKeyframes(s) as any });
		if (cancel) Undo.undo();
		Animator.preview();
	}

	const hover = handleHover(overlay, () => tool.cursor || 'default', () => !!curl);
	const unblockCamera = blockCameraWhile(() => !!curl);

	const tool = new Tool('mouse_rig_curl_tool', {
		name: tr('Curl Chain', '사슬 말기'),
		description: desc(
			'Grab a part and drag to rotate that bone and every bone below it by the same angle, curling the chain (tails, capes, wings). The axis follows your first drag direction; press X/Y/Z while dragging to change it. Ctrl: start from the bone one level up, Esc: cancel',
			'부위를 잡고 끌면 그 뼈와 아래로 이어진 뼈가 모두 같은 각도로 함께 돌아 말립니다 (꼬리·망토·날개). 처음 끈 방향으로 축을 정하고, 끄는 중 X/Y/Z 키로 바꿉니다. Ctrl: 한 단계 위 뼈부터, Esc: 취소',
		),
		icon: 'cyclone',
		category: 'tools',
		modes: ['animate'],
		selectElements: false,
		transformerMode: 'hidden',
		animation_channel: 'rotation',
		cursor: 'grab',
		toolbar: 'mouse_rig_curl_toolbar',
		onCanvasClick: startCurl,
		onSelect() {
			overlay.setVisible(true);
			hover.attach();
		},
		onUnselect() {
			hover.detach();
			overlay.setVisible(false);
		},
	});
	Toolbox.add(tool);

	return () => {
		if (curl) finishCurl(true);
		hover.detach();
		unblockCamera();
		deleteTool(tool);
		disposeToolbar(toolbar);
		deleteBarItem(snapSelect);
	};
}
