// 애니메이션 모드: 부위를 잡고 궤적을 그리면, 그 궤적을 따라가는 키프레임을 만든다.
//
// - 회전: 잡은 점이 궤적을 따라가도록 뼈가 피벗을 중심으로 돈다 (팔 휘두르기 등)
// - 이동: 뼈가 궤적을 따라 옮겨진다 (점프, 걷는 경로 등). 위치 키프레임
// - 시간: "고르게"는 궤적 길이에 맞춰 지정한 길이(초)에 고르게 펴고, "그린 속도대로"는 그린 속도를 그대로 쓴다

import { FollowSession, POSITION_TOLERANCE_SCALE, requireAnimation } from './follow';
import { BoneGrab, type ScreenPoint } from './grab';
import { findHandleNear, handleHover } from './handles';
import { desc, plural, tr } from './lang';
import type { SkeletonOverlay } from './overlay';
import { boneOfElement } from './rig';
import {
	type Cleanup,
	type RaycastResult,
	type RuntimeBoneAnimator,
	type RuntimeKeyframe,
	type TransformChannel,
	blockCameraWhile,
	clearKeyframesInRange,
	createToolbar,
	deleteBarItem,
	deleteTool,
	disposeToolbar,
	reduceKeyframes,
	writeRotationToKeyframe,
} from './util';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MIN_STROKE_PX = 3;

interface StrokePoint {
	clientX: number;
	clientY: number;
	time: number;
}

interface StrokeState {
	grab: BoneGrab;
	points: StrokePoint[];
	startTime: number;
	restPosition: THREE.Vector3;
	svg: SVGSVGElement;
	line: SVGPolylineElement;
}

function strokeLength(points: StrokePoint[]): number {
	let length = 0;
	for (let i = 1; i < points.length; i++) {
		length += Math.hypot(points[i].clientX - points[i - 1].clientX, points[i].clientY - points[i - 1].clientY);
	}
	return length;
}

/** 궤적 길이의 비율(0~1)로 점을 고른다 */
function sampleByLength(points: StrokePoint[], fraction: number): ScreenPoint {
	const total = strokeLength(points);
	let remaining = Math.clamp(fraction, 0, 1) * total;
	for (let i = 1; i < points.length; i++) {
		const a = points[i - 1];
		const b = points[i];
		const segment = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
		if (remaining <= segment || i === points.length - 1) {
			const t = segment > 0 ? Math.clamp(remaining / segment, 0, 1) : 0;
			return { clientX: a.clientX + (b.clientX - a.clientX) * t, clientY: a.clientY + (b.clientY - a.clientY) * t };
		}
		remaining -= segment;
	}
	return { clientX: points[0].clientX, clientY: points[0].clientY };
}

/** 그리기 시작부터 seconds 초 지난 때의 점을 고른다 */
function sampleByTime(points: StrokePoint[], seconds: number): ScreenPoint {
	const time = points[0].time + seconds * 1000;
	for (let i = 1; i < points.length; i++) {
		const a = points[i - 1];
		const b = points[i];
		if (time <= b.time || i === points.length - 1) {
			const span = b.time - a.time;
			const t = span > 0 ? Math.clamp((time - a.time) / span, 0, 1) : 1;
			return { clientX: a.clientX + (b.clientX - a.clientX) * t, clientY: a.clientY + (b.clientY - a.clientY) * t };
		}
	}
	const last = points[points.length - 1];
	return { clientX: last.clientX, clientY: last.clientY };
}

export function setupTrajectoryTool(overlay: SkeletonOverlay): Cleanup {
	let target: TransformChannel = 'rotation';
	let timing: 'even' | 'speed' = 'even';
	let duration = 1;
	let tolerance = 1;
	let stroke: StrokeState | null = null;

	// ---------- 도구 설정 막대 ----------

	const targetSelect = new BarSelect('mouse_rig_trajectory_target', {
		name: tr('Trajectory Target', '궤적 대상'),
		description: desc(
			'Rotation: the bone rotates so the grabbed point follows the trajectory. Position: the bone moves along the trajectory',
			'회전: 잡은 곳이 궤적을 따라가도록 뼈가 돕니다. 이동: 뼈가 궤적을 따라 옮겨집니다',
		),
		category: 'animation',
		condition: { modes: ['animate'] },
		value: 'rotation',
		options: {
			rotation: tr('Rotation (grabbed point follows)', '회전 (잡은 곳이 따라감)'),
			position: tr('Position (bone follows)', '이동 (뼈가 따라감)'),
		},
		onChange(select: BarSelect) {
			target = select.value === 'position' ? 'position' : 'rotation';
		},
	});

	const timingSelect = new BarSelect('mouse_rig_trajectory_timing', {
		name: tr('Timing', '시간 배분'),
		description: desc(
			'Even: spreads the trajectory evenly over the set length. As Drawn: keeps the speed you drew at',
			'고르게: 궤적을 지정한 길이에 고르게 폅니다. 그린 속도대로: 그린 속도를 그대로 씁니다',
		),
		category: 'animation',
		condition: { modes: ['animate'] },
		value: 'even',
		options: {
			even: tr('Even', '고르게'),
			speed: tr('As Drawn', '그린 속도대로'),
		},
		onChange(select: BarSelect) {
			timing = select.value === 'speed' ? 'speed' : 'even';
		},
	});

	const durationSlider = new NumSlider('mouse_rig_trajectory_duration', {
		name: tr('Length (s)', '길이 (초)'),
		description: desc(
			'Time to spread the trajectory over with "Even". Keyframes are created for this long from the current playhead position',
			'"고르게"일 때 궤적을 펼 시간. 현재 플레이헤드 위치부터 이 길이만큼 키프레임을 만듭니다',
		),
		category: 'animation',
		condition: { modes: ['animate'] },
		settings: { min: 0.05, max: 60, step: 0.05, default: 1 },
		get: () => duration,
		change: (modify: (value: number) => number) => {
			duration = Math.clamp(modify(duration), 0.05, 60);
		},
	});

	const toleranceSlider = new NumSlider('mouse_rig_trajectory_tolerance', {
		name: tr('Reduce Keyframes (°)', '키프레임 줄이기 (°)'),
		description: desc(
			'Afterwards, removes keyframes that a straight line can replace within this angle (for position: value × 0.1 pixels). 0 keeps all of them',
			'만든 뒤 이 각도 안에서 직선으로 대신할 수 있는 키프레임을 지웁니다 (이동은 값×0.1 픽셀). 0이면 모두 남깁니다',
		),
		category: 'animation',
		condition: { modes: ['animate'] },
		settings: { min: 0, max: 30, step: 0.5, default: 1 },
		get: () => tolerance,
		change: (modify: (value: number) => number) => {
			tolerance = Math.clamp(modify(tolerance), 0, 30);
		},
	});

	const toolbar = createToolbar('mouse_rig_trajectory_toolbar', [
		'mouse_rig_trajectory_target',
		'mouse_rig_trajectory_timing',
		'mouse_rig_trajectory_duration',
		'mouse_rig_trajectory_tolerance',
	]);

	// ---------- 그리기 ----------

	function startStroke(data: RaycastResult) {
		if (stroke) return;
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

		const svg = document.createElementNS(SVG_NS, 'svg');
		svg.setAttribute('style', 'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:30;');
		const line = document.createElementNS(SVG_NS, 'polyline');
		line.setAttribute('fill', 'none');
		line.setAttribute('stroke', '#ff4081');
		line.setAttribute('stroke-width', '2.5');
		line.setAttribute('stroke-linecap', 'round');
		line.setAttribute('stroke-linejoin', 'round');
		svg.append(line);
		document.body.append(svg);

		stroke = {
			grab: new BoneGrab(group, animator, grabPoint, { clientX: event.clientX, clientY: event.clientY }),
			points: [{ clientX: event.clientX, clientY: event.clientY, time: performance.now() }],
			startTime: Timeline.time,
			restPosition: group.mesh.position.clone(),
			svg,
			line,
		};
		redraw(stroke);

		Interface.preview.style.cursor = 'crosshair';
		document.addEventListener('pointermove', onPointerMove);
		document.addEventListener('pointerup', onPointerUp);
		document.addEventListener('keydown', onKeyDown, true);
		window.addEventListener('blur', onBlur);
	}

	function redraw(s: StrokeState) {
		s.line.setAttribute('points', s.points.map((p) => `${p.clientX},${p.clientY}`).join(' '));
	}

	/** 그리는 동안 뼈가 따라 움직이는 모습 (키프레임은 아직 만들지 않는다) */
	function preview(s: StrokeState, point: ScreenPoint) {
		const mesh = s.grab.group.mesh;
		if (target === 'rotation') {
			mesh.quaternion.copy(s.grab.localTarget(s.grab.delta(point)));
		} else {
			mesh.position.copy(s.restPosition).add(s.grab.toParentSpace(s.grab.displacement(point)));
		}
	}

	function addPoint(event: PointerEvent) {
		const s = stroke;
		if (!s) return;
		const last = s.points[s.points.length - 1];
		if (Math.hypot(event.clientX - last.clientX, event.clientY - last.clientY) < 1) return;
		s.points.push({ clientX: event.clientX, clientY: event.clientY, time: performance.now() });
		redraw(s);
		preview(s, event);
	}

	function onPointerMove(event: PointerEvent) {
		addPoint(event);
	}

	function onPointerUp(event: PointerEvent) {
		addPoint(event);
		finishStroke(false);
	}

	function onBlur() {
		finishStroke(true);
	}

	function onKeyDown(event: KeyboardEvent) {
		if (stroke && event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			finishStroke(true);
		}
	}

	function finishStroke(cancel: boolean) {
		const s = stroke;
		if (!s) return;
		stroke = null;
		document.removeEventListener('pointermove', onPointerMove);
		document.removeEventListener('pointerup', onPointerUp);
		document.removeEventListener('keydown', onKeyDown, true);
		window.removeEventListener('blur', onBlur);
		Interface.preview.style.cursor = tool.cursor || 'default';
		s.svg.remove();

		if (cancel || s.points.length < 2 || strokeLength(s.points) < MIN_STROKE_PX) {
			Animator.preview();
			return;
		}
		generate(s);
	}

	// ---------- 키프레임 만들기 ----------

	function generate(s: StrokeState) {
		const animation = BBAnimation.selected;
		if (!animation) {
			Animator.preview();
			return;
		}
		const { grab } = s;
		const animator = grab.animator;
		const channel = target;
		const list = () => animator[channel];

		const step = Timeline.getStep();
		const startTime = Timeline.snapTime(s.startTime);
		const drawnSeconds = (s.points[s.points.length - 1].time - s.points[0].time) / 1000;
		const total = Math.max(step, timing === 'even' ? duration : drawnSeconds);
		const count = Math.max(1, Math.round(total / step));

		// 시작 시간의 자세를 기준으로 삼는다 (그리는 동안 바꾼 미리보기 자세는 버린다)
		Timeline.setTime(startTime);
		Animator.preview();
		const positionValue = channel === 'position' ? animator.interpolate('position') || [0, 0, 0] : null;
		const follow = new FollowSession(grab.group, animation, grab.pivot, channel === 'position');

		Undo.initEdit({ keyframes: [...list(), ...follow.keyframes()] as any });

		const ours = new Set<RuntimeKeyframe>();
		let last = startTime - 1e-4;
		let endTime = startTime;
		for (let k = 0; k <= count; k++) {
			const time = Timeline.snapTime(startTime + k * step);
			if (time <= last + 1e-6) continue;
			const point = timing === 'even' ? sampleByLength(s.points, k / count) : sampleByTime(s.points, k * step);

			Timeline.setTime(time);
			Animator.preview();
			clearKeyframesInRange(list(), last, time, ours);
			const kf = animator.createKeyframe(null, time, channel, false, false);
			kf.interpolation = 'linear';
			ours.add(kf);

			let transform: THREE.Matrix4;
			if (channel === 'rotation') {
				const delta = grab.delta(point);
				writeRotationToKeyframe(grab.group, animator, kf, grab.target(delta));
				transform = grab.rotationMatrix(delta);
			} else {
				const world = grab.displacement(point);
				const local = grab.toParentSpace(world);
				kf.set('x', Math.roundTo(positionValue![0] + local.x, 4));
				kf.set('y', Math.roundTo(positionValue![1] + local.y, 4));
				kf.set('z', Math.roundTo(positionValue![2] + local.z, 4));
				transform = new THREE.Matrix4().makeTranslation(world.x, world.y, world.z);
			}
			if (follow.size) follow.applyAtSample(transform, time, last);
			last = time;
			endTime = time;
		}

		const alive = [...ours].filter((kf) => list().includes(kf));
		const removed = reduceKeyframes(alive, channel === 'rotation' ? tolerance : tolerance * POSITION_TOLERANCE_SCALE);
		follow.reduce(tolerance);

		Undo.finishEdit(tr('Animate Along Trajectory', '궤적 애니메이팅'), { keyframes: [...list(), ...follow.keyframes()] as any });
		Timeline.setTime(startTime);
		Animator.preview();
		Blockbench.showQuickMessage(
			tr(
				`Trajectory: ${startTime.toFixed(2)}–${endTime.toFixed(2)} s, ${plural(alive.length - removed, 'keyframe')}`,
				`궤적: ${startTime.toFixed(2)}–${endTime.toFixed(2)}초, 키프레임 ${alive.length - removed}개`,
			),
			2000,
		);
	}

	// ---------- 도구 ----------

	const hover = handleHover(overlay, () => tool.cursor || 'default', () => !!stroke);
	const unblockCamera = blockCameraWhile(() => !!stroke);

	const tool = new Tool('mouse_rig_trajectory_tool', {
		name: tr('Draw Trajectory', '궤적 그리기'),
		description: desc(
			'Grab a part and draw a trajectory to create keyframes that follow it, starting at the current time. Ctrl: the bone one level up, Esc: cancel',
			'부위를 잡고 궤적을 그리면 그 궤적을 따라가는 키프레임을 현재 시간부터 만듭니다. Ctrl: 한 단계 위 뼈, Esc: 취소',
		),
		icon: 'gesture',
		category: 'tools',
		modes: ['animate'],
		selectElements: false,
		transformerMode: 'hidden',
		cursor: 'crosshair',
		toolbar: 'mouse_rig_trajectory_toolbar',
		onCanvasClick: startStroke,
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
		if (stroke) finishStroke(true);
		hover.detach();
		unblockCamera();
		deleteTool(tool);
		disposeToolbar(toolbar);
		for (const item of [targetSelect, timingSelect, durationSlider, toleranceSlider]) deleteBarItem(item);
	};
}
