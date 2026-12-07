// 화면 문구의 언어.
// 영어가 기본이고, Blockbench 언어 설정이 한국어(Language.code 'ko')면 한국어를 쓴다.
// 문구는 쓰는 자리에서 tr('English', '한국어') 로 두 언어를 함께 적는다.
// Blockbench 는 언어를 바꾸면 다시 시작하므로, 문구를 만들 때 한 번 고르면 된다.

/** Blockbench 언어에 맞는 쪽을 돌려준다 */
export function tr(en: string, ko: string): string {
	return Language.code === 'ko' ? ko : en;
}

/**
 * 도구·막대 항목(BarItem)의 설명. 이름처럼 쓰는 자리에서 desc('English', '한국어') 로 적는다.
 * Blockbench 는 설명을 tl(설명, [], '') 로 읽어서, 번역 키가 아니고 100자 이하인 글은 빈 글로 바꾼다
 * (js/interface/actions.ts 의 BarItem). 그래서 문구 자체를 키로 Language.data 에 넣어 두고 넘긴다.
 */
export function desc(en: string, ko: string): string {
	const text = tr(en, ko);
	(Language.data as Record<string, string>)[text] ??= text;
	return text;
}

/** 영어 개수 표기: plural(1, 'cube') → '1 cube', plural(3, 'cube') → '3 cubes' */
export function plural(count: number, word: string): string {
	return `${count} ${word}${count === 1 ? '' : 's'}`;
}
