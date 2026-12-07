// Blockbench Extra Plugin (blockbench-extraplugin): 마우스로 뼈대를 만들고 묶고, 부위를 끌어 포즈를 잡고, 움직임을 녹화하거나 궤적으로 애니메이팅한다.
// onload 에서 만든 것은 onunload 에서 모두 지워야 Reload Plugins 때 중복 등록되지 않는다.

import { setupCurlTool } from './curl';
import { setupFoldTool } from './fold';
import { setupFollowTool } from './follow';
import { tr } from './lang';
import { createSkeletonOverlay } from './overlay';
import { setupPlayerTemplate } from './player_template';
import { setupPoseTool } from './pose';
import { setupPoseLibrary } from './pose_library';
import { setupBindTool } from './bind';
import { setupModelingTools } from './modeling';
import { setupSkeletonTool } from './skeleton';
import { setupTrajectoryTool } from './trajectory';
import { type Cleanup, hideGizmoForTools } from './util';

let cleanups: Cleanup[] = [];

BBPlugin.register(__PLUGIN_ID__, {
	title: 'Blockbench Extra Plugin',
	author: 'quartzne',
	description: tr(
		'Build and bind skeletons with the mouse, drag parts into poses, and animate by recording motion or drawing trajectories',
		'마우스로 뼈대를 만들고 묶고, 부위를 끌어 포즈를 잡고, 움직임·궤적으로 애니메이팅합니다',
	),
	about: tr(
		'**Place Bones** (Edit mode): Click the model to create a joint inside it, attached to the selected bone.\n\n' +
			'**Bind Cubes** (Edit mode): Pick a joint, then click or paint cubes to bind them to that bone. Ctrl+drag a box to bind cubes into a new bone.\n\n' +
			'**Draw Cube, Push/Pull Face, Move Cube, Cube Stamp** (Edit mode): Draw, stretch, move (diagonals included) and stamp cubes with the mouse.\n\n' +
			'**Fold Cube** (Edit mode): Draw a fold line and drag one side to fold it. Zero-thickness planes also fold along diagonal lines like origami, and the folded side can become a new bone (joint).\n\n' +
			'**PlayerAnimator Template**: Creates a player model with the bone names and pivots of playerAnimator / PAL / Emotecraft.\n\n' +
			'**Drag Pose** (Animate mode): Grab a part and drag to rotate its bone and set a keyframe. Turn on recording to capture the motion.\n\n' +
			'**Curl Chain** (Animate mode): Grab a part and drag to rotate that bone and every bone below it by the same angle, curling the chain (tails, capes, wings).\n\n' +
			'**Draw Trajectory** (Animate mode): Grab a part and draw a trajectory to create keyframes that follow it.\n\n' +
			'**Link Parts** (Animate mode): Linked parts move along when their target part moves (e.g. the arms and head when the torso turns).',
		'**뼈 찍기** (편집 모드): 모델을 클릭하면 그 안쪽에 관절이 생기고 선택한 뼈에 이어집니다.\n\n' +
			'**묶기** (편집 모드): 관절을 고른 뒤 큐브를 클릭·칠하면 그 뼈에 묶입니다. Ctrl+드래그로 감싸면 새 뼈로 묶습니다.\n\n' +
			'**큐브 그리기·면 밀고 당기기·큐브 옮기기·큐브 스탬프** (편집 모드): 마우스로 큐브를 그리고 늘이고 옮기고(대각선 포함) 찍습니다.\n\n' +
			'**큐브 접기** (편집 모드): 접는 선을 긋고 한쪽을 끌면 그쪽이 접힙니다. 두께 0 판은 종이접기처럼 비스듬히도 접히고, 접힌 쪽을 새 뼈(관절)로 만들 수도 있습니다.\n\n' +
			'**PlayerAnimator 템플릿**: playerAnimator / PAL / Emotecraft 뼈 이름과 피벗으로 플레이어 모델을 만듭니다.\n\n' +
			'**포즈 끌기** (애니메이션 모드): 부위를 잡고 끌면 그 뼈가 회전하고 키프레임이 찍힙니다. 녹화를 켜면 움직임이 기록됩니다.\n\n' +
			'**사슬 말기** (애니메이션 모드): 부위를 잡고 끌면 그 뼈와 아래로 이어진 뼈가 같은 각도로 함께 돌아 말립니다 (꼬리·망토·날개).\n\n' +
			'**궤적 그리기** (애니메이션 모드): 부위를 잡고 궤적을 그리면 그 궤적을 따라가는 키프레임을 만듭니다.\n\n' +
			'**부위 묶기** (애니메이션 모드): 묶인 부위는 대상 부위를 움직일 때 함께 움직입니다 (예: 몸통을 돌리면 팔·머리).',
	),
	icon: 'pan_tool',
	tags: ['Animation', 'Rigging'],
	version: __PLUGIN_VERSION__,
	min_version: '5.0.0',
	variant: 'both',
	repository: 'https://github.com/quartzne/blockbench-extraplugin',

	onload() {
		const overlay = createSkeletonOverlay();
		cleanups.push(overlay.dispose);
		// 다른 모듈이 쓰는 그룹 속성과 템플릿 동작을 먼저 만든다 (도구 막대가 이름으로 찾는다)
		cleanups.push(setupFollowTool(overlay));
		cleanups.push(setupPlayerTemplate());
		cleanups.push(setupSkeletonTool(overlay));
		cleanups.push(setupBindTool(overlay));
		cleanups.push(setupModelingTools());
		// 접기 설정은 모델링 도구 막대에 들어간다 (그 막대가 이름으로 기다린다)
		cleanups.push(setupFoldTool());
		cleanups.push(setupPoseTool(overlay));
		cleanups.push(setupCurlTool(overlay));
		cleanups.push(setupPoseLibrary());
		cleanups.push(setupTrajectoryTool(overlay));
		cleanups.push(
			hideGizmoForTools(['mouse_rig_pose_tool', 'mouse_rig_curl_tool', 'mouse_rig_trajectory_tool', 'mouse_rig_follow_tool']),
		);
	},

	onunload() {
		for (const cleanup of cleanups.reverse()) {
			try {
				cleanup();
			} catch (error) {
				console.error(error);
			}
		}
		cleanups = [];
	},
});
