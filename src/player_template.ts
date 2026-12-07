// PlayerAnimator 플레이어 템플릿.
// KosmX playerAnimator, Player Animation Library(PAL), Emotecraft 가 읽는 뼈 이름·계층·피벗으로 플레이어 모델을 만든다.
//
// 근거:
// - 뼈 이름·피벗·큐브·UV: KosmX/emotes 저장소 blender/model_item.bbmodel (공식 Blockbench 템플릿)
//     body(0,12,0) > torso(0,24,0), head(0,24,0), right_arm(5,22,0) > right_item(6,12,-2),
//     left_arm(-5,22,0) > left_item(-6,12,-2), right_leg(2,12,0), left_leg(-2,12,0)
// - 망토: PAL 문서 cape(0,24,2)
// - 굽힘 뼈: KosmX GeckoLibSerializer 가 "*_bend" 뼈의 회전 [굽힘, 방향] 을 읽는다.
//   배치는 PAL Bend Player Tools 의 player_model.geo.bbmodel 을 따른다
//   (torso 아래 절반 + torso_bend(0,18,0) 위 절반, 팔·다리는 *_bend 에 아래 절반, 아이템은 팔 굽힘 뼈 아래)
// - 플레이어 정면은 -Z(north), 오른쪽은 +X.

import { bindPlayerDefaults } from './follow';
import { desc, plural, tr } from './lang';
import { createBoneGroup, findBoneByName } from './rig';
import { type Cleanup, deleteBarItem } from './util';

type Vec3 = [number, number, number];
type Rect = [number, number, number, number];
type FaceName = 'north' | 'east' | 'south' | 'west' | 'up' | 'down';
type Half = 'full' | 'upper' | 'lower';

interface PartSpec {
	name: string;
	from: Vec3;
	to: Vec3;
	/** 64x64 스킨의 박스 UV 위치 (안쪽 층, 바깥 층) */
	uv: [number, number];
	outerUv: [number, number];
	outerName: string;
	color: string;
}

const HEAD: PartSpec = { name: 'head', from: [-4, 24, -4], to: [4, 32, 4], uv: [0, 0], outerUv: [32, 0], outerName: 'headwear', color: '#e9b894' };
const TORSO: PartSpec = { name: 'torso', from: [-4, 12, -2], to: [4, 24, 2], uv: [16, 16], outerUv: [16, 32], outerName: 'jacket', color: '#6d7fa3' };
const RIGHT_ARM: PartSpec = { name: 'right_arm', from: [4, 12, -2], to: [8, 24, 2], uv: [40, 16], outerUv: [40, 32], outerName: 'right_sleeve', color: '#e8794a' };
const LEFT_ARM: PartSpec = { name: 'left_arm', from: [-8, 12, -2], to: [-4, 24, 2], uv: [32, 48], outerUv: [48, 48], outerName: 'left_sleeve', color: '#4ab0a4' };
const RIGHT_LEG: PartSpec = { name: 'right_leg', from: [0, 0, -2], to: [4, 12, 2], uv: [0, 16], outerUv: [0, 32], outerName: 'right_pants', color: '#b5553a' };
const LEFT_LEG: PartSpec = { name: 'left_leg', from: [-4, 0, -2], to: [0, 12, 2], uv: [16, 48], outerUv: [0, 48], outerName: 'left_pants', color: '#2f7f76' };
const PARTS = [HEAD, TORSO, RIGHT_ARM, LEFT_ARM, RIGHT_LEG, LEFT_LEG];

/** 스킨에서 안 쓰는 자리(x 56~64, y 16~32)에 칠한 색 칸. 아이템·망토 자리표시 큐브가 쓴다 */
const ITEM_SWATCH: Rect = [56, 16, 58, 18];
const CAPE_SWATCH: Rect = [60, 16, 62, 18];

export const PLAYER_BONE_NAMES = [
	'body', 'torso', 'head', 'right_arm', 'left_arm', 'right_leg', 'left_leg', 'right_item', 'left_item', 'cape',
	'torso_bend', 'right_arm_bend', 'left_arm_bend', 'right_leg_bend', 'left_leg_bend',
];

interface TemplateOptions {
	target: 'new' | 'current';
	outer: boolean;
	items: boolean;
	bend: boolean;
	cape: boolean;
	texture: boolean;
	follow: boolean;
	animation: boolean;
}

/** Blockbench 박스 UV 배치 (cube.js updateUV 와 같다). size = [x, y, z] */
function boxFaceRects(size: Vec3, [u, v]: [number, number]): Record<FaceName, Rect> {
	const [w, h, d] = size;
	return {
		east: [u, v + d, u + d, v + d + h],
		west: [u + d + w, v + d, u + 2 * d + w, v + d + h],
		up: [u + d + w, v + d, u + d, v],
		down: [u + d + 2 * w, v, u + d + w, v + d],
		south: [u + 2 * d + w, v + d, u + 2 * d + 2 * w, v + d + h],
		north: [u + d, v + d, u + d + w, v + d + h],
	};
}

/** 팔·다리를 위아래로 나눌 때 옆면 UV 도 위아래 절반으로 자른다 */
function sliceFaces(rects: Record<FaceName, Rect>, half: 'upper' | 'lower', height: number): Record<FaceName, Rect> {
	const out = { ...rects };
	for (const face of ['north', 'east', 'south', 'west'] as FaceName[]) {
		const [x1, y1, x2, y2] = rects[face];
		const middle = y1 + height / 2;
		out[face] = half === 'upper' ? [x1, y1, x2, middle] : [x1, middle, x2, y2];
	}
	return out;
}

function sizeOf(part: PartSpec): Vec3 {
	return [part.to[0] - part.from[0], part.to[1] - part.from[1], part.to[2] - part.from[2]];
}

/** 64x64 단색 텍스처. 오른쪽(+X) 팔다리는 주황, 왼쪽은 청록, 얼굴(정면)에 눈 */
function paintTexture(): string {
	const canvas = document.createElement('canvas');
	canvas.width = 64;
	canvas.height = 64;
	const ctx = canvas.getContext('2d')!;
	for (const part of PARTS) {
		ctx.fillStyle = part.color;
		for (const [x1, y1, x2, y2] of Object.values(boxFaceRects(sizeOf(part), part.uv))) {
			ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
		}
	}
	// 얼굴: 머리 정면(north) = (8,8)~(16,16)
	ctx.fillStyle = '#ffffff';
	ctx.fillRect(9, 12, 2, 1);
	ctx.fillRect(13, 12, 2, 1);
	ctx.fillStyle = '#3b2a1a';
	ctx.fillRect(10, 12, 1, 1);
	ctx.fillRect(13, 12, 1, 1);
	ctx.fillRect(11, 14, 2, 1);
	ctx.fillStyle = '#ffd54f';
	ctx.fillRect(ITEM_SWATCH[0], ITEM_SWATCH[1], 2, 2);
	ctx.fillStyle = '#8e44ad';
	ctx.fillRect(CAPE_SWATCH[0], CAPE_SWATCH[1], 2, 2);
	return canvas.toDataURL('image/png');
}

function swatchFaces(rect: Rect): Record<FaceName, { uv: Rect }> {
	const faces = {} as Record<FaceName, { uv: Rect }>;
	for (const face of ['north', 'east', 'south', 'west', 'up', 'down'] as FaceName[]) faces[face] = { uv: rect };
	return faces;
}

function buildTemplate(options: TemplateOptions) {
	if (options.target === 'new') {
		const format = Formats.geckolib_model ?? Formats.bedrock;
		newProject(format);
		Project!.name = 'player';
		Project!.texture_width = 64;
		Project!.texture_height = 64;
	} else {
		if (!Project || !Format.bone_rig) {
			Blockbench.showQuickMessage(tr('Open a project whose format supports bone rigs first', '뼈 리그를 지원하는 프로젝트가 열려 있어야 합니다'), 2500);
			return;
		}
		const taken = PLAYER_BONE_NAMES.filter((name) => findBoneByName(name));
		if (taken.length) {
			Blockbench.showMessageBox({
				title: tr('PlayerAnimator Template', 'PlayerAnimator 템플릿'),
				message: tr(
					`Bones with these names already exist: ${taken.join(', ')}\nCreate a new project instead, or rename those bones and try again.`,
					`이미 같은 이름의 뼈가 있습니다: ${taken.join(', ')}\n새 프로젝트로 만들거나 그 뼈들의 이름을 바꾼 뒤 다시 시도하세요.`,
				),
			});
			return;
		}
		if (!Outliner.elements.length && !Texture.all.length) {
			Project.texture_width = 64;
			Project.texture_height = 64;
		}
	}

	const groups: Group[] = [];
	const cubes: Cube[] = [];
	const addGroup = (name: string, origin: Vec3, parent: Group | null) => {
		const group = createBoneGroup(name, origin, parent, false);
		groups.push(group);
		return group;
	};
	const addCube = (group: Group, data: Record<string, unknown>) => {
		const cube = new Cube({ origin: group.origin.slice(), ...data } as any).addTo(group).init();
		cubes.push(cube);
		return cube;
	};

	/** 부위 큐브(안쪽 층 + 바깥 층). half 면 위/아래 절반만 만들고 UV 도 그에 맞게 자른다 */
	const addPart = (group: Group, part: PartSpec, half: Half) => {
		const size = sizeOf(part);
		const middle = (part.from[1] + part.to[1]) / 2;
		const from: Vec3 = [part.from[0], half === 'upper' ? middle : part.from[1], part.from[2]];
		const to: Vec3 = [part.to[0], half === 'lower' ? middle : part.to[1], part.to[2]];
		const layers: { name: string; uv: [number, number]; inflate: number }[] = [{ name: part.name, uv: part.uv, inflate: 0 }];
		if (options.outer) layers.push({ name: part.outerName, uv: part.outerUv, inflate: 0.25 });
		for (const layer of layers) {
			const name = half === 'full' ? layer.name : `${layer.name}_${half}`;
			if (half === 'full') {
				addCube(group, { name, from, to, inflate: layer.inflate, box_uv: true, uv_offset: layer.uv });
			} else {
				const rects = sliceFaces(boxFaceRects(size, layer.uv), half, size[1]);
				const faces = Object.fromEntries(Object.entries(rects).map(([face, uv]) => [face, { uv }]));
				addCube(group, { name, from, to, inflate: layer.inflate, box_uv: false, faces });
			}
		}
	};

	Undo.initEdit({ outliner: true, elements: [], groups: [], textures: [], animations: [], selection: true });

	let texture: Texture | null = null;
	if (options.texture) {
		if (Texture.all.length) {
			Blockbench.showQuickMessage(
				tr('The project already has textures, so the color texture was not created', '이미 텍스처가 있어 색 텍스처는 만들지 않았습니다'),
				2500,
			);
		} else {
			texture = new Texture({ name: 'player_template' }).fromDataURL(paintTexture()).add(false);
		}
	}

	const body = addGroup('body', [0, 12, 0], null);

	const torso = addGroup('torso', [0, 24, 0], body);
	if (options.bend) {
		addPart(torso, TORSO, 'lower');
		addPart(addGroup('torso_bend', [0, 18, 0], torso), TORSO, 'upper');
	} else {
		addPart(torso, TORSO, 'full');
	}

	addPart(addGroup('head', [0, 24, 0], body), HEAD, 'full');

	for (const side of [
		{ part: RIGHT_ARM, pivot: [5, 22, 0] as Vec3, bendPivot: [5, 18, 0] as Vec3, item: 'right_item', itemPivot: [6, 12, -2] as Vec3, itemX: 6 },
		{ part: LEFT_ARM, pivot: [-5, 22, 0] as Vec3, bendPivot: [-5, 18, 0] as Vec3, item: 'left_item', itemPivot: [-6, 12, -2] as Vec3, itemX: -6 },
	]) {
		const arm = addGroup(side.part.name, side.pivot, body);
		let hand = arm;
		if (options.bend) {
			addPart(arm, side.part, 'upper');
			hand = addGroup(`${side.part.name}_bend`, side.bendPivot, arm);
			addPart(hand, side.part, 'lower');
		} else {
			addPart(arm, side.part, 'full');
		}
		if (options.items) {
			const item = addGroup(side.item, side.itemPivot, hand);
			addCube(item, {
				name: `${side.item}_preview`,
				from: [side.itemX, 12.25, -11],
				to: [side.itemX, 16.25, 0],
				box_uv: false,
				faces: swatchFaces(ITEM_SWATCH),
			});
		}
	}

	for (const side of [
		{ part: RIGHT_LEG, pivot: [2, 12, 0] as Vec3, bendPivot: [2, 6, 0] as Vec3 },
		{ part: LEFT_LEG, pivot: [-2, 12, 0] as Vec3, bendPivot: [-2, 6, 0] as Vec3 },
	]) {
		const leg = addGroup(side.part.name, side.pivot, body);
		if (options.bend) {
			addPart(leg, side.part, 'upper');
			addPart(addGroup(`${side.part.name}_bend`, side.bendPivot, leg), side.part, 'lower');
		} else {
			addPart(leg, side.part, 'full');
		}
	}

	if (options.cape) {
		const cape = addGroup('cape', [0, 24, 2], body);
		addCube(cape, { name: 'cape', from: [-5, 8, 2], to: [5, 24, 3], box_uv: false, faces: swatchFaces(CAPE_SWATCH) });
	}

	if (texture) {
		for (const cube of cubes) cube.applyTexture(texture, true);
	}

	let animation: BBAnimation | null = null;
	if (options.animation) {
		// PlayerAnimator 는 키프레임 시간을 틱(1/20초)으로 자르므로 20fps 에 맞춘다
		animation = new BBAnimation({ name: 'animation.player.new', loop: 'once', length: 1, snapping: 20 } as any);
		animation.createUniqueName();
		animation.add(false);
	}

	Canvas.updateAll();
	body.select();
	updateSelection();
	Undo.finishEdit(tr('PlayerAnimator Template', 'PlayerAnimator 템플릿'), {
		outliner: true,
		elements: cubes,
		groups,
		textures: texture ? [texture] : [],
		animations: animation ? [animation] : [],
		selection: true,
	});

	if (options.follow) bindPlayerDefaults();
	if (animation) animation.select();

	Blockbench.showQuickMessage(
		tr(
			`PlayerAnimator template: ${plural(groups.length, 'bone')}, ${plural(cubes.length, 'cube')}`,
			`PlayerAnimator 템플릿: 뼈 ${groups.length}개, 큐브 ${cubes.length}개`,
		) + (options.follow ? tr(' · head and arms linked to the torso', ' · 머리·팔을 몸통에 묶음') : ''),
		2500,
	);
}

const DIALOG_ID = 'mouse_rig_player_template';

/**
 * 템플릿 설정 창. 시작 화면에서 열면 늘 새 프로젝트로 만들고, 도구 막대에서 열면 지금 프로젝트에 추가할 수도 있다.
 */
function openTemplateDialog(fromStartScreen: boolean) {
	// 시작 화면의 만들기 버튼은 로더의 onStart 와 new() 를 둘 다 불러서 이 함수가 두 번 불린다
	if (Dialog.open?.id === DIALOG_ID) return;

	const hasModel = !!Project && (Outliner.elements.length > 0 || Group.all.length > 0);
	const newLabel = Formats.geckolib_model
		? tr('New Project (GeckoLib format)', '새 프로젝트 (GeckoLib 형식)')
		: tr('New Project (Bedrock format)', '새 프로젝트 (Bedrock 형식)');
	const form: Record<string, unknown> = {};
	if (!fromStartScreen) {
		form.target = {
			label: tr('Create In', '만들 곳'),
			type: 'select',
			value: !Project || hasModel ? 'new' : 'current',
			options: { new: newLabel, current: tr('Add to Current Project', '지금 프로젝트에 추가') },
		};
	}
	Object.assign(form, {
		outer: { label: tr('Outer Layer (hat, jacket, sleeves, pants)', '바깥 층 (모자·재킷·소매·바지)'), type: 'checkbox', value: true },
		items: { label: tr('Item Bones (right_item, left_item)', '아이템 뼈 (right_item, left_item)'), type: 'checkbox', value: true },
		bend: { label: tr('Bend Bones (torso_bend, arm/leg _bend)', '굽힘 뼈 (torso_bend, 팔·다리 _bend)'), type: 'checkbox', value: false },
		cape: { label: tr('Cape Bone (cape)', '망토 뼈 (cape)'), type: 'checkbox', value: false },
		texture: { label: tr('Color-Coded Texture (right orange, left teal)', '부위별 색 텍스처 (오른쪽 주황, 왼쪽 청록)'), type: 'checkbox', value: true },
		follow: { label: tr('Link Head, Arms and Cape to Torso', '머리·팔·망토를 몸통(torso)에 묶기'), type: 'checkbox', value: true },
		animation: { label: tr('Create New Animation (20 fps snapping)', '새 애니메이션 만들기 (20fps 스냅)'), type: 'checkbox', value: true },
	});

	new Dialog({
		id: DIALOG_ID,
		title: tr('PlayerAnimator Player', 'PlayerAnimator 플레이어'),
		width: 520,
		form: form as any,
		onConfirm(result: TemplateOptions) {
			buildTemplate({ ...result, target: fromStartScreen ? 'new' : result.target });
		},
	}).show();
}

export function setupPlayerTemplate(): Cleanup {
	// 시작 화면 "새 모델"의 마인크래프트 분류 (File > New 에도 나온다)
	const loader = new ModelLoader('mouse_rig_player_template', {
		name: tr('PlayerAnimator Player', 'PlayerAnimator 플레이어'),
		description: tr(
			'Creates a player model for KosmX playerAnimator, Player Animation Library (PAL) and Emotecraft, with matching bone names and pivots.',
			'KosmX playerAnimator, Player Animation Library(PAL), Emotecraft 용 플레이어 모델을 뼈 이름·피벗까지 맞춰 만듭니다.',
		),
		icon: 'accessibility_new',
		category: 'minecraft',
		target: ['playerAnimator', 'PAL', 'Emotecraft'],
		format_page: {
			content: [
				{ type: 'h3', text: tr('Created Bones', '만들어지는 뼈') },
				tr(
					'`torso`, `head`, `right_arm`, `left_arm`, `right_leg` and `left_leg` under `body` (the whole player). Names, pivots, cubes and UVs match the official Emotecraft template.',
					'`body`(플레이어 전체) 아래에 `torso`, `head`, `right_arm`, `left_arm`, `right_leg`, `left_leg`. 이름·피벗·큐브·UV는 공식 Emotecraft 템플릿과 같습니다.',
				),
				tr(
					'Optional: bend bones (`torso_bend`, `*_arm_bend`, `*_leg_bend`), item bones (`right_item`, `left_item`), cape (`cape`), outer layer, color-coded texture.',
					'선택: 굽힘 뼈(`torso_bend`, `*_arm_bend`, `*_leg_bend`), 아이템 뼈(`right_item`, `left_item`), 망토(`cape`), 바깥 층, 부위별 색 텍스처.',
				),
				{ type: 'h3', text: tr('Animation', '애니메이션') },
				tr(
					'With the head, arms and cape linked to the torso, they turn along when you rotate the torso with Drag Pose, recording or trajectories. Animations snap to 20 fps; export them as GeckoLib (or Bedrock) animation JSON.',
					'머리·팔·망토를 몸통에 묶어 두면, 포즈 끌기·녹화·궤적으로 몸통을 돌릴 때 함께 돌아갑니다. 애니메이션은 20fps 스냅으로 만들어지며 GeckoLib(또는 Bedrock) 애니메이션 JSON으로 내보내면 됩니다.',
				),
			],
			button_text: tr('Set Up and Create', '설정하고 만들기'),
		},
		onStart() {
			openTemplateDialog(true);
		},
	});

	// 뼈 찍기·묶기 도구 막대의 버튼 (지금 프로젝트에 추가할 때)
	const action = new Action('mouse_rig_player_template', {
		name: tr('PlayerAnimator Player Template', 'PlayerAnimator 플레이어 템플릿'),
		description: desc(
			'Creates a player skeleton for playerAnimator / PAL / Emotecraft in a new project or the current one',
			'playerAnimator / PAL / Emotecraft 용 플레이어 뼈대를 새 프로젝트나 지금 프로젝트에 만듭니다',
		),
		icon: 'accessibility_new',
		category: 'file',
		click() {
			openTemplateDialog(false);
		},
	});

	return () => {
		if (Dialog.open?.id === DIALOG_ID) Dialog.open.close();
		deleteBarItem(action);
		loader.delete();
	};
}
