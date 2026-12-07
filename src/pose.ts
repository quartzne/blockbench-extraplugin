// 애니메이션 모드: 부위를 잡고 끌어서 포즈 잡기 + 끄는 동안 움직임 녹화
//
// 끌기 방식
// - 축 하나씩 (기본): 처음 끈 방향에 맞는 X·Y·Z 한 축만 돌리고 각도를 스냅한다. 끄는 중 X/Y/Z 키로 축을 바꾼다
// - 자유: 잡은 점이 마우스 쪽을 향하도록 돈다. Shift 는 비틀기
// - 손발 끝 IK: 손끝·발끝을 끌면 위아래 두 뼈를 함께 푼다
// 녹화는 언제나 자유 방식으로 기록한다.

import { AXIS_NAMES, AxisDrag, type AxisIndex } from './axis';
import { FollowSession, requireAnimation } from './follow';
import { BoneGrab } from './grab';
import { findHandleNear, handleHover } from './handles';
import { TwoBoneIk, ikChainFor } from './ik';
import { desc, plural, tr } from './lang';
import type { SkeletonOverlay } from './overlay';
import { boneOfElement } from './rig';
import {
	type Cleanup,
	type RaycastResult,
	type RuntimeBoneAnimator,
	type RuntimeKeyframe,
	blockCameraWhile,
	clearKeyframesInRange,
	createToolbar,
	deleteBarItem,
	deleteTool,
	disposeToolbar,
	reduceKeyframes,
	writeRotationToKeyframe,
} from './util';

const EPSILON = 1e-6;
const AXIS_KEYS: Record<string, AxisIndex> = { x: 0, y: 1, z: 2 };

type PoseMode = 'axis' | 'free' | 'ik';

interface RecordState {
	startTime: number;
	clockStart: number;
	speed: number;
	lastTime: number;
	stopAt: number | null;
	current?: RuntimeKeyframe;
	ours: Set<RuntimeKeyframe>;
	frame: number;
	indicator: HTMLElement;
}

interface DragState {
	kind: 'axis' | 'free' | 'ik' | 'record';
	grab: BoneGrab;
	follow: FollowSession | null;
	animators: RuntimeBoneAnimator[];
	startWorld: THREE.Quaternion;
	lastEvent: MouseEvent;
	keyframe?: RuntimeKeyframe;
	axis?: AxisDrag;
	ik?: { solver: TwoBoneIk; upperKeyframe: RuntimeKeyframe; lowerKeyframe: RuntimeKeyframe };
	record?: RecordState;
}

/** 녹화 중 표시 (뷰포트 테두리) */
export function createRecordingIndicator(text: string): HTMLElement {
	const indicator = Interface.createElement(
		'div',
		{
			style:
				'position:absolute;inset:0;border:3px solid #e53935;pointer-events:none;z-index:20;' +
				'display:flex;align-items:flex-start;justify-content:center;',
		},
		Interface.createElement(
			'span',
			{ style: 'margin-top:8px;padding:2px 10px;border-radius:4px;background:#e53935;color:#fff;font-weight:600;' },
			text,
		),
	);
	Interface.preview.append(indicator);
	return indicator;
}

export function setupPoseTool(overlay: SkeletonOverlay): Cleanup {
	let drag: DragState | null = null;
	let mode: PoseMode = 'axis';
	let snap = 5;
	let recordSpeed = 1;
	let reduceTolerance = 1;

	// ---------- 도구 설정 막대 ----------

	const modeSelect = new BarSelect('mouse_rig_pose_mode', {
		name: tr('Drag Mode', '끌기 방식'),
		description: desc(
			'Single Axis: rotates one axis only and snaps the angle (press X/Y/Z while dragging to switch axes). Free: points toward the mouse. Limb IK: drag a hand or foot tip to bend the whole arm or leg',
			'축 하나씩: 한 축만 돌리고 각도를 맞춤 (끄는 중 X/Y/Z 키로 축 바꾸기). 자유: 마우스 쪽을 향함. 손발 끝 IK: 손끝·발끝을 끌면 팔·다리가 함께 굽음',
		),
		category: 'animation',
		condition: { modes: ['animate'] },
		value: 'axis',
		options: {
			axis: tr('Single Axis', '축 하나씩'),
			free: tr('Free', '자유'),
			ik: tr('Limb IK', '손발 끝 IK'),
		},
		onChange(select: BarSelect) {
			mode = (select.value as PoseMode) || 'axis';
		},
	});

	const snapSelect = new BarSelect('mouse_rig_angle_snap', {
		name: tr('Angle Snap', '각도 스냅'),
		description: desc('Snaps values to this step when rotating with "Single Axis"', '"축 하나씩"으로 돌릴 때 값을 이 간격에 맞춥니다'),
		category: 'animation',
		condition: { modes: ['animate'] },
		value: '5',
		options: {
			'0': tr('No Snap', '스냅 없음'),
			'1': '1°',
			'5': '5°',
			'15': '15°',
		},
		onChange(select: BarSelect) {
			snap = Number(select.value) || 0;
		},
	});

	const recordToggle = new Toggle('mouse_rig_record', {
		name: tr('Record Motion', '움직임 녹화'),
		description: desc(
			'When on, time runs while you hold a part and the mouse motion is recorded as keyframes (Free mode)',
			'켜면 부위를 잡고 있는 동안 시간이 흐르고, 마우스 움직임이 키프레임으로 기록됩니다 (자유 방식)',
		),
		icon: 'fiber_manual_record',
		category: 'animation',
		condition: { modes: ['animate'] },
		default: false,
	});

	const speedSelect = new BarSelect('mouse_rig_record_speed', {
		name: tr('Recording Speed', '녹화 속도'),
		description: desc(
			'Record slowly to act out fast moves precisely. Playback runs at normal speed',
			'느리게 녹화하면 빠른 동작도 정확하게 연기할 수 있습니다. 재생은 원래 속도입니다',
		),
		category: 'animation',
		condition: { modes: ['animate'] },
		value: '1',
		options: {
			'1': '100%',
			'0.5': '50%',
			'0.25': '25%',
		},
		onChange(select: BarSelect) {
			recordSpeed = Number(select.value) || 1;
		},
	});

	const toleranceSlider = new NumSlider('mouse_rig_reduce_tolerance', {
		name: tr('Reduce Keyframes (°)', '키프레임 줄이기 (°)'),
		description: desc(
			'After recording, removes keyframes that a straight line can replace within this angle. 0 keeps all of them',
			'녹화가 끝나면 이 각도 안에서 직선으로 대신할 수 있는 키프레임을 지웁니다. 0이면 모두 남깁니다',
		),
		category: 'animation',
		condition: { modes: ['animate'] },
		settings: { min: 0, max: 30, step: 0.5, default: 1 },
		get: () => reduceTolerance,
		change: (modify: (value: number) => number) => {
			reduceTolerance = Math.clamp(modify(reduceTolerance), 0, 30);
		},
	});

	const toolbar = createToolbar('mouse_rig_pose_toolbar', [
		'mouse_rig_pose_mode',
		'mouse_rig_angle_snap',
		'mouse_rig_record',
		'mouse_rig_record_speed',
		'mouse_rig_reduce_tolerance',
	]);

	// ---------- 시작 / 진행 / 끝 ----------

	function undoKeyframes(s: DragState): RuntimeKeyframe[] {
		return [...s.animators.flatMap((animator) => animator.rotation), ...(s.follow?.keyframes() ?? [])];
	}

	function startDrag(data: RaycastResult) {
		if (drag) return;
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
		const animator = animation.getBoneAnimator(group) as unknown as RuntimeBoneAnimator | null;
		if (!animator) return;

		const grab = new BoneGrab(group, animator, grabPoint, event);
		const base = {
			grab,
			follow: new FollowSession(group, animation, grab.pivot, false) as FollowSession | null,
			animators: [animator],
			startWorld: group.mesh.getWorldQuaternion(new THREE.Quaternion()),
			lastEvent: event,
		};

		if (recordToggle.value) {
			drag = { ...base, kind: 'record' };
			Undo.initEdit({ keyframes: undoKeyframes(drag) as any });
			startRecording(drag);
		} else {
			const chain = mode === 'ik' ? ikChainFor(group) : null;
			const upperAnimator = chain
				? (animation.getBoneAnimator(chain.upper) as unknown as RuntimeBoneAnimator | null)
				: null;
			const solver =
				chain && upperAnimator ? TwoBoneIk.create(chain.upper, group, upperAnimator, animator, grabPoint) : null;

			if (solver && upperAnimator) {
				drag = { ...base, kind: 'ik', follow: null, animators: [upperAnimator, animator] };
				Undo.initEdit({ keyframes: undoKeyframes(drag) as any });
				drag.ik = {
					solver,
					upperKeyframe: upperAnimator.getOrMakeKeyframe('rotation').result,
					lowerKeyframe: animator.getOrMakeKeyframe('rotation').result,
				};
			} else {
				if (mode === 'ik') {
					Blockbench.showQuickMessage(
						tr(
							'IK only works at the end of a two-bone chain, like a hand or foot tip. Rotating with Single Axis instead',
							'IK는 손끝·발끝처럼 두 뼈 사슬의 끝에서만 됩니다. 축 하나씩으로 돌립니다',
						),
						2000,
					);
				}
				drag = { ...base, kind: mode === 'free' ? 'free' : 'axis' };
				Undo.initEdit({ keyframes: undoKeyframes(drag) as any });
				const { result } = animator.getOrMakeKeyframe('rotation');
				result.select();
				drag.keyframe = result;
				if (drag.kind === 'axis') drag.axis = new AxisDrag(group, result, grabPoint, event, snap);
			}
		}

		overlay.setHoveredHandle(group);
		Interface.preview.style.cursor = 'grabbing';
		document.addEventListener('pointermove', onPointerMove);
		document.addEventListener('pointerup', onPointerUp);
		document.addEventListener('keydown', onKeyDown, true);
		window.addEventListener('blur', onPointerUp);
	}

	/** 축 하나씩 방식에서 묶인 부위에 주인 뼈가 돈 만큼을 준다 */
	function applyFollowFromMesh(s: DragState) {
		if (!s.follow?.size) return;
		const now = s.grab.group.mesh.getWorldQuaternion(new THREE.Quaternion());
		const delta = now.multiply(s.startWorld.clone().invert());
		s.follow.applyAtCurrentTime(s.grab.rotationMatrix(delta));
		Animator.preview();
	}

	function onPointerMove(event: PointerEvent) {
		const s = drag;
		if (!s) return;
		s.lastEvent = event;
		if (s.kind === 'free' && s.keyframe) {
			const delta = s.grab.delta(event);
			writeRotationToKeyframe(s.grab.group, s.grab.animator, s.keyframe, s.grab.target(delta));
			if (s.follow?.size) s.follow.applyAtCurrentTime(s.grab.rotationMatrix(delta));
			Animator.preview();
		} else if (s.kind === 'axis' && s.axis && s.keyframe) {
			const result = s.axis.update(event);
			if (!result) return;
			s.keyframe.set((['x', 'y', 'z'] as const)[result.axis], result.value);
			Animator.preview();
			applyFollowFromMesh(s);
			Blockbench.setCursorTooltip(`${AXIS_NAMES[result.axis]} ${Math.roundTo(result.value, 2)}°`);
		} else if (s.kind === 'ik' && s.ik) {
			s.ik.solver.apply(event, s.ik.upperKeyframe, s.ik.lowerKeyframe);
			Animator.preview();
		}
		// 녹화 중에는 recordTick 이 매 프레임 마지막 마우스 위치를 읽는다
	}

	function onPointerUp() {
		finishDrag(false);
	}

	function onKeyDown(event: KeyboardEvent) {
		const s = drag;
		if (!s) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			finishDrag(true);
			return;
		}
		const axis = AXIS_KEYS[event.key.toLowerCase()];
		if (s.kind === 'axis' && s.axis && axis !== undefined) {
			event.preventDefault();
			event.stopPropagation();
			s.axis.lock(axis, s.lastEvent);
			Blockbench.setCursorTooltip(tr(`${AXIS_NAMES[axis]} axis`, `${AXIS_NAMES[axis]}축`));
		}
	}

	function finishDrag(cancel: boolean) {
		const s = drag;
		if (!s) return;
		drag = null;
		document.removeEventListener('pointermove', onPointerMove);
		document.removeEventListener('pointerup', onPointerUp);
		document.removeEventListener('keydown', onKeyDown, true);
		window.removeEventListener('blur', onPointerUp);
		Interface.preview.style.cursor = tool.cursor || 'default';
		Blockbench.setCursorTooltip();
		overlay.setHoveredHandle(null);

		let message = s.kind === 'ik' ? tr('IK Drag', 'IK 끌기') : tr('Drag Pose', '포즈 끌기');
		if (s.record) {
			cancelAnimationFrame(s.record.frame);
			s.record.indicator.remove();
			const animator = s.grab.animator;
			const ours = [...s.record.ours].filter((kf) => animator.rotation.includes(kf));
			let removed = 0;
			if (!cancel) {
				removed = reduceKeyframes(ours, reduceTolerance);
				s.follow?.reduce(reduceTolerance);
				Blockbench.showQuickMessage(
					tr(`Recording done: ${plural(ours.length - removed, 'keyframe')}`, `녹화 완료: 키프레임 ${ours.length - removed}개`),
					1500,
				);
			}
			message = tr('Record Motion', '움직임 녹화');
		}

		Undo.finishEdit(message, { keyframes: undoKeyframes(s) as any });
		if (cancel) Undo.undo();
		Animator.preview();
	}

	// ---------- 녹화 ----------

	function startRecording(s: DragState) {
		const animation = BBAnimation.selected!;
		const startTime = Timeline.snapTime(Timeline.time);
		s.record = {
			startTime,
			clockStart: performance.now(),
			speed: recordSpeed,
			lastTime: startTime - 1e-4,
			stopAt: animation.length > startTime ? animation.length : null,
			ours: new Set(),
			frame: 0,
			indicator: createRecordingIndicator(tr('● Recording (release to stop, Esc to cancel)', '● 녹화 중 (놓으면 끝, Esc 취소)')),
		};
		recordTick();
	}

	function recordTick() {
		const s = drag;
		const record = s?.record;
		if (!s || !record) return;
		const { grab, follow } = s;

		let time = record.startTime + ((performance.now() - record.clockStart) / 1000) * record.speed;
		let reachedEnd = false;
		if (record.stopAt !== null && time >= record.stopAt) {
			time = record.stopAt;
			reachedEnd = true;
		}

		Timeline.setTime(time);
		Animator.preview();

		const delta = grab.delta(s.lastEvent);
		const snapped = Timeline.snapTime(time);
		let previous = record.lastTime;
		if (snapped > record.lastTime + EPSILON) {
			// 이번 구간에 원래 있던 키프레임은 녹화로 덮어쓴다
			clearKeyframesInRange(grab.animator.rotation, record.lastTime, snapped, record.ours);
			const kf = grab.animator.createKeyframe(null, snapped, 'rotation', false, false);
			kf.interpolation = 'linear';
			record.ours.add(kf);
			record.current = kf;
			previous = record.lastTime;
			record.lastTime = snapped;
		}

		if (record.current) {
			writeRotationToKeyframe(grab.group, grab.animator, record.current, grab.target(delta));
			if (follow?.size) follow.applyAtSample(grab.rotationMatrix(delta), record.lastTime, previous);
			Animator.preview();
		}

		if (reachedEnd) {
			finishDrag(false);
			return;
		}
		record.frame = requestAnimationFrame(recordTick);
	}

	// ---------- 도구 ----------

	const hover = handleHover(overlay, () => tool.cursor || 'default', () => !!drag);
	const unblockCamera = blockCameraWhile(() => !!drag);

	const tool = new Tool('mouse_rig_pose_tool', {
		name: tr('Drag Pose', '포즈 끌기'),
		description: desc(
			'Grab a part or a green handle and drag to rotate its bone. Choose the drag mode (Single Axis, Free, Limb IK) in the toolbar. Ctrl: the bone one level up, Esc: cancel',
			'부위나 초록 손잡이를 잡고 끌면 그 뼈가 회전합니다. 도구 막대에서 끌기 방식(축 하나씩·자유·손발 끝 IK)을 고릅니다. Ctrl: 한 단계 위 뼈, Esc: 취소',
		),
		icon: 'pan_tool',
		category: 'tools',
		modes: ['animate'],
		selectElements: false,
		transformerMode: 'hidden',
		animation_channel: 'rotation',
		cursor: 'grab',
		toolbar: 'mouse_rig_pose_toolbar',
		onCanvasClick: startDrag,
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
		if (drag) finishDrag(true);
		hover.detach();
		unblockCamera();
		deleteTool(tool);
		disposeToolbar(toolbar);
		for (const item of [modeSelect, snapSelect, recordToggle, speedSelect, toleranceSlider]) deleteBarItem(item);
	};
}
