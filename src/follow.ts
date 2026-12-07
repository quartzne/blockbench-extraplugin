// 애니메이션 모드: 부위끼리 묶기.
// 묶인 부위(follower)는 대상 부위(leader)를 포즈 끌기·녹화·궤적으로 움직일 때 함께 움직인다.
// 아웃라이너 계층을 바꾸지 않으므로, PlayerAnimator 처럼 팔·머리가 몸통의 자식이 아닌 구조에서도
// "몸통을 돌리면 팔·머리가 따라간다"를 키프레임으로 남길 수 있다.
//
// 묶음은 그룹 속성 mouse_rig_follow (대상 그룹 uuid) 로 .bbmodel 에 저장된다.

import { desc, plural, tr } from './lang';
import type { SkeletonOverlay } from './overlay';
import { boneOfElement, findBoneByName, isDescendantOf } from './rig';
import {
	type Cleanup,
	type RaycastResult,
	type RuntimeBoneAnimator,
	type RuntimeKeyframe,
	clearKeyframesInRange,
	createToolbar,
	deleteBarItem,
	deleteTool,
	disposeToolbar,
	keyframeAt,
	reduceKeyframes,
	selectedAnimation,
	writeRotationToKeyframe,
} from './util';

const POSITION_EPSILON = 1e-3;
/** 키프레임 줄이기 허용 오차: 회전은 도(°), 위치는 그 값의 0.1배 픽셀 */
export const POSITION_TOLERANCE_SCALE = 0.1;

/** PlayerAnimator 에서 몸통(torso)을 따라가야 하는 뼈들 */
export const PLAYER_FOLLOW_TORSO = ['head', 'right_arm', 'left_arm', 'cape', 'elytra'];

export function getLeader(group: Group): Group | null {
	const uuid = group.mouse_rig_follow;
	if (!uuid) return null;
	const node = OutlinerNode.uuids[uuid];
	return node instanceof Group ? node : null;
}

/** leader 를 움직이면 같이 움직여야 하는 부위 (묶음을 따라 이어진 것 포함). 계층으로 이미 따라가는 것은 뺀다 */
export function followersOf(leader: Group): Group[] {
	const moving: Group[] = [leader];
	const found: Group[] = [];
	let frontier: Group[] = [leader];
	while (frontier.length) {
		const next: Group[] = [];
		for (const group of Group.all) {
			if (moving.includes(group)) continue;
			const lead = getLeader(group);
			if (lead && frontier.includes(lead)) {
				moving.push(group);
				found.push(group);
				next.push(group);
			}
		}
		frontier = next;
	}
	return found.filter((group) => !moving.some((other) => other !== group && isDescendantOf(group, other)));
}

/** follower 를 leader 에 묶을 수 있는지. 안 되면 이유 */
function bindProblem(follower: Group, leader: Group): string | null {
	if (follower === leader) return tr('A part cannot be linked to itself', '자기 자신에게는 묶을 수 없습니다');
	if (isDescendantOf(follower, leader)) {
		return tr(
			`'${follower.name}' is already inside '${leader.name}', so it already moves with it`,
			`'${follower.name}'은(는) 이미 '${leader.name}' 안에 있어 따라 움직입니다`,
		);
	}
	if (isDescendantOf(leader, follower)) {
		return tr(
			`'${leader.name}' is inside '${follower.name}', so they cannot be linked`,
			`'${leader.name}'이(가) '${follower.name}' 안에 있어 묶을 수 없습니다`,
		);
	}
	let lead: Group | null = leader;
	const seen = new Set<Group>();
	while (lead && !seen.has(lead)) {
		if (lead === follower) return tr('These parts would follow each other, so they cannot be linked', '서로 따라가게 되어 묶을 수 없습니다');
		seen.add(lead);
		lead = getLeader(lead);
	}
	return null;
}

// ---------- 따라 움직이기 ----------

interface FollowerState {
	group: Group;
	animator: RuntimeBoneAnimator;
	worldStart: THREE.Matrix4;
	parentInverse: THREE.Matrix4;
	movesPosition: boolean;
	ours: Set<RuntimeKeyframe>;
	/** 녹화·궤적에서 지금 쓰고 있는 샘플의 시간과 키프레임 */
	sampleTime: number | null;
	sampleRotation?: RuntimeKeyframe;
	samplePosition?: RuntimeKeyframe;
}

/**
 * leader 를 편집하는 동안 묶인 부위에 같은 월드 변환을 준다.
 * 시작 시점의 자세를 기준으로, leader 에 가해진 변환(transform)만큼 묶인 부위도 강체처럼 움직인다.
 */
export class FollowSession {
	private readonly followers: FollowerState[] = [];

	/**
	 * @param pivot leader 피벗(월드). 회전만 하는 편집에서 피벗이 같은 부위는 위치 키프레임을 만들지 않는다
	 * @param translates leader 가 이동하는 편집(궤적 위치 모드)이면 true
	 */
	constructor(leader: Group, animation: BBAnimation, pivot: THREE.Vector3, translates: boolean) {
		Canvas.scene.updateMatrixWorld();
		for (const group of followersOf(leader)) {
			if (group.locked) continue;
			const animator = animation.getBoneAnimator(group) as unknown as RuntimeBoneAnimator | null;
			if (!animator) continue;
			const mesh = group.mesh;
			const pivotDistance = mesh.getWorldPosition(new THREE.Vector3()).distanceTo(pivot);
			this.followers.push({
				group,
				animator,
				worldStart: mesh.matrixWorld.clone(),
				parentInverse: mesh.parent ? mesh.parent.matrixWorld.clone().invert() : new THREE.Matrix4(),
				movesPosition: translates || pivotDistance > POSITION_EPSILON,
				ours: new Set(),
				sampleTime: null,
			});
		}
	}

	get size(): number {
		return this.followers.length;
	}

	/** Undo 에 넘길 묶인 부위의 회전·위치 키프레임 (편집 전후 각각 다시 불러서 넘긴다) */
	keyframes(): RuntimeKeyframe[] {
		return this.followers.flatMap((f) => [...f.animator.rotation, ...f.animator.position]);
	}

	private desired(f: FollowerState, transform: THREE.Matrix4) {
		const world = transform.clone().multiply(f.worldStart);
		const local = f.parentInverse.clone().multiply(world);
		const position = new THREE.Vector3();
		const rotation = new THREE.Quaternion();
		local.decompose(position, rotation, new THREE.Vector3());
		if (f.animator.rotation_global) world.decompose(new THREE.Vector3(), rotation, new THREE.Vector3());
		return { position, rotation };
	}

	/** 이 애니메이션의 위치 값을 뺀 나머지(쉬는 자세 + 다른 애니메이션). 미리보기 직후에 부른다 */
	private positionBase(f: FollowerState): THREE.Vector3 {
		const value = f.animator.interpolate('position') || [0, 0, 0];
		return f.group.mesh.position.clone().sub(new THREE.Vector3(value[0], value[1], value[2]));
	}

	private static setPosition(kf: RuntimeKeyframe, target: THREE.Vector3, base: THREE.Vector3) {
		kf.set('x', Math.roundTo(target.x - base.x, 4));
		kf.set('y', Math.roundTo(target.y - base.y, 4));
		kf.set('z', Math.roundTo(target.z - base.z, 4));
	}

	/** 포즈 끌기: 현재 시간의 키프레임(없으면 만든다)에 쓴다. 부르기 전에 Animator.preview() 가 돼 있어야 한다 */
	applyAtCurrentTime(transform: THREE.Matrix4): void {
		const bases = this.followers.map((f) => (f.movesPosition ? this.positionBase(f) : null));
		this.followers.forEach((f, i) => {
			const { position, rotation } = this.desired(f, transform);
			writeRotationToKeyframe(f.group, f.animator, f.animator.getOrMakeKeyframe('rotation').result, rotation);
			const base = bases[i];
			if (base) {
				const kf = keyframeAt(f.animator.position, Timeline.time) ?? f.animator.getOrMakeKeyframe('position').result;
				FollowSession.setPosition(kf, position, base);
			}
		});
	}

	/**
	 * 녹화·궤적: time 의 샘플 키프레임에 쓴다. 처음 보는 time 이면 (after, time] 의 원래 키프레임을 지우고
	 * 새로 만들고, 같은 time 이면 만든 것을 고쳐 쓴다 (녹화는 한 샘플을 여러 프레임 동안 고친다).
	 * 부르기 전에 그 시간으로 Timeline.setTime() 과 Animator.preview() 가 돼 있어야 한다.
	 */
	applyAtSample(transform: THREE.Matrix4, time: number, after: number): void {
		const bases = this.followers.map((f) => (f.movesPosition ? this.positionBase(f) : null));
		this.followers.forEach((f, i) => {
			const { position, rotation } = this.desired(f, transform);
			const base = bases[i];

			if (f.sampleTime === null || Math.abs(f.sampleTime - time) > 1e-6) {
				clearKeyframesInRange(f.animator.rotation, after, time, f.ours);
				f.sampleRotation = f.animator.createKeyframe(null, time, 'rotation', false, false);
				f.sampleRotation.interpolation = 'linear';
				f.ours.add(f.sampleRotation);
				if (base) {
					clearKeyframesInRange(f.animator.position, after, time, f.ours);
					f.samplePosition = f.animator.createKeyframe(null, time, 'position', false, false);
					f.samplePosition.interpolation = 'linear';
					f.ours.add(f.samplePosition);
				}
				f.sampleTime = time;
			}

			writeRotationToKeyframe(f.group, f.animator, f.sampleRotation!, rotation);
			if (base && f.samplePosition) FollowSession.setPosition(f.samplePosition, position, base);
		});
	}

	reduce(toleranceDeg: number): void {
		for (const f of this.followers) {
			const ours = [...f.ours];
			reduceKeyframes(ours.filter((kf) => f.animator.rotation.includes(kf)), toleranceDeg);
			reduceKeyframes(ours.filter((kf) => f.animator.position.includes(kf)), toleranceDeg * POSITION_TOLERANCE_SCALE);
		}
	}
}

// ---------- 묶음 편집 ----------

function setLeader(followers: Group[], leader: Group | null, message: string) {
	if (!followers.length) return;
	Undo.initEdit({ groups: followers });
	for (const group of followers) group.mouse_rig_follow = leader ? leader.uuid : '';
	Undo.finishEdit(message, { groups: followers });
}

/** PlayerAnimator 구조: 머리·팔·망토를 몸통(torso)에 묶는다. 묶은 수를 돌려준다 */
export function bindPlayerDefaults(): number {
	const torso = findBoneByName('torso');
	if (!torso) return 0;
	const followers = PLAYER_FOLLOW_TORSO.map(findBoneByName).filter(
		(group): group is Group => !!group && !bindProblem(group, torso),
	);
	setLeader(followers, torso, tr('PlayerAnimator Default Links', 'PlayerAnimator 기본 묶기'));
	return followers.length;
}

export function setupFollowTool(overlay: SkeletonOverlay): Cleanup {
	let pendingFollower: Group | null = null;

	const property = new Property(Group, 'string', 'mouse_rig_follow', { default: '' });

	const playerDefaults = new Action('mouse_rig_follow_player', {
		name: tr('PlayerAnimator Default Links', 'PlayerAnimator 기본 묶기'),
		description: desc(
			'Links the head, arms and cape to the torso so they turn along with it',
			'머리·팔·망토를 몸통(torso)에 묶습니다. 몸통을 돌리면 함께 돌아갑니다',
		),
		icon: 'accessibility',
		category: 'animation',
		condition: () => Modes.animate,
		click() {
			if (!findBoneByName('torso')) {
				Blockbench.showQuickMessage(
					tr('There is no torso bone. Use this on a model made with the PlayerAnimator template', 'torso 뼈가 없습니다. PlayerAnimator 템플릿으로 만든 모델에서 쓰세요'),
					2500,
				);
				return;
			}
			const count = bindPlayerDefaults();
			Blockbench.showQuickMessage(tr(`Linked ${plural(count, 'part')} to the torso`, `${count}개 부위를 몸통에 묶었습니다`), 1500);
		},
	});

	const clearAll = new Action('mouse_rig_follow_clear', {
		name: tr('Unlink All', '묶기 모두 풀기'),
		description: desc('Removes every part link in this model (existing keyframes stay)', '이 모델의 모든 부위 묶음을 풉니다 (이미 만든 키프레임은 그대로)'),
		icon: 'link_off',
		category: 'animation',
		condition: () => Modes.animate,
		click() {
			const bound = Group.all.filter((group) => group.mouse_rig_follow);
			setLeader(bound, null, tr('Unlink All', '묶기 모두 풀기'));
			Blockbench.showQuickMessage(tr(`Removed ${plural(bound.length, 'link')}`, `${bound.length}개 묶음을 풀었습니다`), 1500);
		},
	});

	const toolbar = createToolbar('mouse_rig_follow_toolbar', ['mouse_rig_follow_player', 'mouse_rig_follow_clear']);

	function onCanvasClick(data: RaycastResult) {
		const event = data.event as MouseEvent;
		if (data.type !== 'element' || !data.element) {
			if (pendingFollower) Blockbench.showQuickMessage(tr('Link canceled', '묶기를 취소했습니다'), 1000);
			pendingFollower = null;
			return;
		}
		const bone = boneOfElement(data.element, event.ctrlKey || event.metaKey);
		if (!bone) {
			Blockbench.showQuickMessage(tr('This part is not inside a bone (group)', '이 부위는 뼈(그룹) 안에 있지 않습니다'), 2000);
			return;
		}

		if (event.shiftKey) {
			pendingFollower = null;
			if (!bone.mouse_rig_follow) {
				Blockbench.showQuickMessage(tr(`'${bone.name}' is not linked`, `'${bone.name}'은(는) 묶여 있지 않습니다`), 1500);
				return;
			}
			setLeader([bone], null, tr('Unlink', '묶기 풀기'));
			Blockbench.showQuickMessage(tr(`Unlinked '${bone.name}'`, `'${bone.name}' 묶기를 풀었습니다`), 1500);
			return;
		}

		if (!pendingFollower || pendingFollower === bone) {
			pendingFollower = pendingFollower === bone ? null : bone;
			if (pendingFollower) {
				bone.select();
				Blockbench.showQuickMessage(tr(`Click the part '${bone.name}' should follow`, `'${bone.name}'이(가) 따라갈 부위를 클릭하세요`), 2500);
			}
			return;
		}

		const follower = pendingFollower;
		pendingFollower = null;
		const problem = bindProblem(follower, bone);
		if (problem) {
			Blockbench.showQuickMessage(problem, 2500);
			return;
		}
		setLeader([follower], bone, tr('Link Parts', '부위 묶기'));
		Blockbench.showQuickMessage(tr(`Linked '${follower.name}' → '${bone.name}'`, `'${follower.name}' → '${bone.name}' 묶음`), 1500);
	}

	const tool = new Tool('mouse_rig_follow_tool', {
		name: tr('Link Parts', '부위 묶기'),
		description: desc(
			'Click the part that should follow, then click its target part to link them. Linked parts move along when the target is moved with Drag Pose, recording or trajectories. Shift+click: unlink, Ctrl: the bone one level up',
			'따라갈 부위를 클릭하고, 이어서 대상 부위를 클릭하면 묶입니다. 묶인 부위는 포즈 끌기·녹화·궤적으로 대상을 움직일 때 함께 움직입니다. Shift+클릭: 풀기, Ctrl: 한 단계 위 뼈',
		),
		icon: 'link',
		category: 'tools',
		modes: ['animate'],
		selectElements: false,
		transformerMode: 'hidden',
		cursor: 'alias',
		toolbar: 'mouse_rig_follow_toolbar',
		onCanvasClick,
		onSelect() {
			overlay.setVisible(true);
		},
		onUnselect() {
			pendingFollower = null;
			overlay.setVisible(false);
		},
	});
	Toolbox.add(tool);

	return () => {
		deleteTool(tool);
		disposeToolbar(toolbar);
		deleteBarItem(playerDefaults);
		deleteBarItem(clearAll);
		property.delete();
	};
}

/** 지금 선택한 애니메이션이 있는지 확인하고 없으면 알린다 */
export function requireAnimation(): BBAnimation | null {
	const animation = selectedAnimation();
	if (!animation) Blockbench.showQuickMessage(tr('Create or select an animation first', '먼저 애니메이션을 만들거나 선택하세요'), 2000);
	return animation ?? null;
}
