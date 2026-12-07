// 애니메이션 모드: 포즈 라이브러리 패널.
// 지금 시간의 자세를 이름 붙여 저장해 두고, 클릭 한 번으로 현재 시간에 찍는다 (스탬프).
// 포즈는 뼈 이름으로 저장하므로 같은 이름의 뼈를 가진 다른 프로젝트(PlayerAnimator 템플릿 등)에서도 쓸 수 있다.
// 저장 위치는 Blockbench 의 localStorage (프로젝트 파일이 아님).

import { requireAnimation } from './follow';
import { plural, tr } from './lang';
import { findBoneByName, normalizeBoneName } from './rig';
import { type Cleanup, type RuntimeBoneAnimator, type TransformChannel, keyframeAt } from './util';

const STORAGE_KEY = 'mouse_rig.poses';

type Vec3 = [number, number, number];
interface PoseBone {
	rotation?: Vec3;
	position?: Vec3;
}
interface SavedPose {
	id: string;
	name: string;
	bones: Record<string, PoseBone>;
}

function loadPoses(): SavedPose[] {
	try {
		const data = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
		return Array.isArray(data) ? data : [];
	} catch {
		return [];
	}
}

function storePoses(poses: SavedPose[]) {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(poses));
	} catch (error) {
		Blockbench.showQuickMessage(tr('Could not save the poses', '포즈를 저장하지 못했습니다'), 2000);
		console.error(error);
	}
}

/** right_arm ↔ left_arm, arm_r ↔ arm_l */
export function mirrorBoneName(name: string): string {
	const sides = name.replace(/(^|_)(right|left)(?=_|$)/g, (_m, before, side) => before + (side === 'right' ? 'left' : 'right'));
	if (sides !== name) return sides;
	return name.replace(/(^|_)([rl])(?=_|$)/g, (_m, before, side) => before + (side === 'r' ? 'l' : 'r'));
}

/** Blockbench 의 좌우 뒤집기(keyframe.flip(0))와 같다: 회전은 Y·Z, 위치는 X 부호를 바꾼다 */
function mirrorValues(channel: TransformChannel, [x, y, z]: Vec3): Vec3 {
	return channel === 'rotation' ? [x, -y, -z] : [-x, y, z];
}

function round(values: number[]): Vec3 {
	return values.map((value) => Math.roundTo(value, 3)) as Vec3;
}

/** 고른 뼈와 그 아래 뼈들 */
function selectedBones(): Set<Group> {
	const result = new Set<Group>();
	const add = (group: Group) => {
		result.add(group);
		for (const child of group.children) if (child instanceof Group) add(child);
	};
	for (const group of Group.multi_selected ?? []) add(group);
	return result;
}

/** 지금 시간의 자세. 이 애니메이션에 키프레임이 있는 채널만 담는다 */
function capturePose(animation: BBAnimation, only: Set<Group> | null): Record<string, PoseBone> {
	const bones: Record<string, PoseBone> = {};
	for (const group of Group.all) {
		if (only && !only.has(group)) continue;
		const animator = animation.animators[group.uuid] as unknown as RuntimeBoneAnimator | undefined;
		if (!animator?.interpolate) continue;
		const bone: PoseBone = {};
		if (animator.rotation.length) {
			const value = animator.interpolate('rotation');
			if (value) bone.rotation = round(value);
		}
		if (animator.position.length) {
			const value = animator.interpolate('position');
			if (value) bone.position = round(value);
		}
		if (bone.rotation || bone.position) bones[normalizeBoneName(group.name)] = bone;
	}
	return bones;
}

interface StampEntry {
	group: Group;
	rotation?: Vec3;
	position?: Vec3;
}

function stamp(entries: StampEntry[], animation: BBAnimation, message: string) {
	if (!entries.length) {
		Blockbench.showQuickMessage(tr('No bones to stamp', '찍을 뼈가 없습니다'), 1500);
		return;
	}
	if (Timeline.playing) Timeline.pause();
	const animators = entries.map((entry) => animation.getBoneAnimator(entry.group) as unknown as RuntimeBoneAnimator);
	const keyframes = () => animators.flatMap((animator) => [...animator.rotation, ...animator.position]);
	const time = Timeline.time;

	Undo.initEdit({ keyframes: keyframes() as any });
	entries.forEach((entry, i) => {
		const animator = animators[i];
		for (const channel of ['rotation', 'position'] as TransformChannel[]) {
			const values = entry[channel];
			if (!values) continue;
			const kf = keyframeAt(animator[channel], time) ?? animator.createKeyframe(null, time, channel, false, false);
			kf.set('x', values[0]);
			kf.set('y', values[1]);
			kf.set('z', values[2]);
		}
	});
	Undo.finishEdit(message, { keyframes: keyframes() as any });
	Animator.preview();
	Blockbench.showQuickMessage(tr(`${message}: ${plural(entries.length, 'bone')}`, `${message}: 뼈 ${entries.length}개`), 1500);
}

export function setupPoseLibrary(): Cleanup {
	const css = Blockbench.addCSS(`
		.mouse_rig_poses { padding: 6px 8px; }
		.mouse_rig_poses .mr_bar { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; margin-bottom: 6px; }
		.mouse_rig_poses .mr_bar label { display: flex; align-items: center; gap: 4px; cursor: pointer; }
		.mouse_rig_poses ul { list-style: none; margin: 0; padding: 0; }
		.mouse_rig_poses li { display: flex; align-items: center; gap: 6px; padding: 4px 6px; border-radius: 4px; cursor: pointer; }
		.mouse_rig_poses li:hover { background-color: var(--color-selected); }
		.mouse_rig_poses li .mr_name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
		.mouse_rig_poses li .mr_count { opacity: 0.6; font-size: 0.85em; }
		.mouse_rig_poses li i { opacity: 0.6; font-size: 18px; }
		.mouse_rig_poses li i:hover { opacity: 1; }
		.mouse_rig_poses .mr_hint { opacity: 0.7; font-size: 0.9em; margin: 6px 2px; }
	`);

	// 패널 문구 (템플릿에 넣는다)
	const text = {
		save: tr('Save Current Pose', '지금 자세 저장'),
		mirror: tr('Mirror', '좌우 반전'),
		mirrorTitle: tr('Swap right ↔ left bones and mirror the values when stamping', '오른쪽 ↔ 왼쪽 뼈를 바꾸고 값을 뒤집어 찍습니다'),
		selectedOnly: tr('Selected Bones Only', '고른 뼈만'),
		selectedOnlyTitle: tr('Save and stamp only the selected bones (and the bones below them)', '고른 뼈(와 그 아래 뼈)에만 저장하고 찍습니다'),
		rest: tr('Rest Pose', '기본 자세로'),
		restTitle: tr('Key every bone at 0 at the current time', '지금 시간에 모든 뼈를 0으로 찍습니다'),
		poseTitle: tr('Click: stamp at the current time', '클릭: 지금 시간에 찍기'),
		rename: tr('Rename', '이름 바꾸기'),
		remove: tr('Delete', '지우기'),
		hint: tr(
			'Pose the model and press "Save Current Pose" to keep the pose here. Click a pose to stamp it at the current time.',
			'자세를 잡고 "지금 자세 저장"을 누르면 여기에 모입니다. 클릭하면 지금 시간에 찍힙니다.',
		),
	};

	const panel = new Panel('mouse_rig_poses', {
		name: tr('Pose Library', '포즈 라이브러리'),
		icon: 'collections_bookmark',
		condition: { modes: ['animate'] },
		default_position: { slot: 'left_bar', height: 300 },
		growable: true,
		resizable: true,
		component: {
			data() {
				return { poses: loadPoses(), mirror: false, selectedOnly: false };
			},
			methods: {
				save(this: any) {
					const animation = requireAnimation();
					if (!animation) return;
					const only = this.selectedOnly ? selectedBones() : null;
					if (only && !only.size) {
						Blockbench.showQuickMessage(
							tr('Select bones first (in the outliner or with Drag Pose)', '먼저 뼈를 고르세요 (아웃라이너나 포즈 끌기로)'),
							2000,
						);
						return;
					}
					const bones = capturePose(animation, only);
					if (!Object.keys(bones).length) {
						Blockbench.showQuickMessage(
							tr('Nothing to save: no bones are posed at the current time', '저장할 자세가 없습니다. 지금 시간에 움직인 뼈가 없어요'),
							2000,
						);
						return;
					}
					const defaultName = tr(`Pose ${this.poses.length + 1}`, `포즈 ${this.poses.length + 1}`);
					Blockbench.textPrompt(tr('Pose Name', '포즈 이름'), defaultName, (name: string) => {
						if (!name) return;
						const poses: SavedPose[] = [...loadPoses(), { id: guid(), name, bones }];
						storePoses(poses);
						this.poses = poses;
					});
				},
				apply(this: any, pose: SavedPose) {
					const animation = requireAnimation();
					if (!animation) return;
					const only = this.selectedOnly ? selectedBones() : null;
					if (only && !only.size) {
						Blockbench.showQuickMessage(tr('Select bones first', '먼저 뼈를 고르세요'), 1500);
						return;
					}
					const entries: StampEntry[] = [];
					for (const [name, bone] of Object.entries(pose.bones)) {
						const group = findBoneByName(this.mirror ? mirrorBoneName(name) : name);
						if (!group || group.locked || (only && !only.has(group))) continue;
						entries.push({
							group,
							rotation: bone.rotation && (this.mirror ? mirrorValues('rotation', bone.rotation) : bone.rotation),
							position: bone.position && (this.mirror ? mirrorValues('position', bone.position) : bone.position),
						});
					}
					stamp(
						entries,
						animation,
						this.mirror
							? tr(`Stamp Pose (Mirrored): ${pose.name}`, `포즈 찍기 (반전): ${pose.name}`)
							: tr(`Stamp Pose: ${pose.name}`, `포즈 찍기: ${pose.name}`),
					);
				},
				applyRest(this: any) {
					const animation = requireAnimation();
					if (!animation) return;
					const only = this.selectedOnly ? selectedBones() : null;
					const entries: StampEntry[] = [];
					for (const group of Group.all) {
						if (group.locked || (only && !only.has(group))) continue;
						const animator = animation.animators[group.uuid] as unknown as RuntimeBoneAnimator | undefined;
						if (!animator?.rotation) continue;
						const entry: StampEntry = { group };
						if (animator.rotation.length) entry.rotation = [0, 0, 0];
						if (animator.position.length) entry.position = [0, 0, 0];
						if (entry.rotation || entry.position) entries.push(entry);
					}
					stamp(entries, animation, text.rest);
				},
				rename(this: any, pose: SavedPose) {
					Blockbench.textPrompt(tr('Pose Name', '포즈 이름'), pose.name, (name: string) => {
						if (!name) return;
						const poses = loadPoses().map((p) => (p.id === pose.id ? { ...p, name } : p));
						storePoses(poses);
						this.poses = poses;
					});
				},
				remove(this: any, pose: SavedPose) {
					Blockbench.showMessageBox(
						{
							title: tr('Delete Pose', '포즈 지우기'),
							message: tr(`Delete the pose '${pose.name}'? This cannot be undone.`, `'${pose.name}' 포즈를 지울까요? 되돌릴 수 없습니다.`),
							buttons: [tr('Delete', '지우기'), tr('Cancel', '취소')],
						},
						(button: string | number) => {
							if (button !== 0) return;
							const poses = loadPoses().filter((p) => p.id !== pose.id);
							storePoses(poses);
							this.poses = poses;
						},
					);
				},
				boneCount(pose: SavedPose) {
					return Object.keys(pose.bones).length;
				},
			},
			template: `
				<div class="mouse_rig_poses">
					<div class="mr_bar">
						<button @click="save()">${text.save}</button>
						<label title="${text.mirrorTitle}"><input type="checkbox" v-model="mirror"> ${text.mirror}</label>
						<label title="${text.selectedOnlyTitle}"><input type="checkbox" v-model="selectedOnly"> ${text.selectedOnly}</label>
					</div>
					<ul>
						<li @click="applyRest()" title="${text.restTitle}">
							<i class="material-icons">restart_alt</i>
							<span class="mr_name">${text.rest}</span>
						</li>
						<li v-for="pose in poses" :key="pose.id" @click="apply(pose)" title="${text.poseTitle}">
							<i class="material-icons">accessibility_new</i>
							<span class="mr_name">{{ pose.name }}</span>
							<span class="mr_count">{{ boneCount(pose) }}</span>
							<i class="material-icons" title="${text.rename}" @click.stop="rename(pose)">edit</i>
							<i class="material-icons" title="${text.remove}" @click.stop="remove(pose)">delete</i>
						</li>
					</ul>
					<p class="mr_hint" v-if="!poses.length">${text.hint}</p>
				</div>
			`,
		} as any,
	});

	return () => {
		panel.delete();
		css.delete();
	};
}
