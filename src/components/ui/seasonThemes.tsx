import type { ReactNode } from "react";

/**
 * O.E. Buddy 월별 시즌 테마 — 소품 그림과 적용 월을 모두 이 파일에서 관리.
 *
 * 소품은 전신 이미지(oe-buddy-clean.png, 512×525)와 같은 좌표계로 그림 → 캐릭터 크기가 달라져도 위치가 그대로 맞음.
 * 기준점: 정수리 (256, 0) / 안경알 중심 (153, 184)·(359, 184), 반지름 약 75 / 목 높이 y≈300 / 배 중심 (256, 390).
 * y가 음수면 머리 위로 나온 부분 (-170 안쪽으로 유지). 실제 표시는 52px 정도로 작으므로 굵고 단순하게 그릴 것.
 */
export type SeasonTheme = {
  label: string;
  /** 이 날짜까지만 적용 (생략 = 그달 말일까지) */
  untilDay?: number;
  /** 캐릭터 뒤에 그릴 그림 */
  back?: ReactNode;
  /** 캐릭터 앞에 그릴 그림 */
  front?: ReactNode;
};

const snowman: SeasonTheme = {
  label: "눈사람 머리띠",
  front: (
    <>
      <path d="M104 80Q256-34 408 80" fill="none" stroke="#3d7fc4" strokeWidth="26" strokeLinecap="round" />
      <g stroke="#b9cbd8" strokeWidth="6">
        <circle cx="256" cy="-28" r="54" fill="#fff" />
        <circle cx="256" cy="-108" r="42" fill="#fff" />
      </g>
      <path d="M216-70Q256-50 296-70" fill="none" stroke="#d8343a" strokeWidth="20" strokeLinecap="round" />
      <path d="M284-64l12 40" stroke="#d8343a" strokeWidth="18" strokeLinecap="round" />
      <circle cx="241" cy="-118" r="6.5" fill="#26343a" />
      <circle cx="271" cy="-118" r="6.5" fill="#26343a" />
      <path d="M254-108l34 8-34 8Z" fill="#f08a24" />
      <circle cx="250" cy="-26" r="6.5" fill="#26343a" />
      <circle cx="250" cy="-2" r="6.5" fill="#26343a" />
    </>
  ),
};

const graduation: SeasonTheme = {
  label: "학사모",
  front: (
    <>
      <path d="M134-20V56Q256 104 378 56V-20Z" fill="#1f2b3d" />
      <path d="M256-112 486-34 256 44 26-34Z" fill="#2f405a" stroke="#1f2b3d" strokeWidth="8" strokeLinejoin="round" />
      <path d="M256-34 432-12V62" fill="none" stroke="#f2b632" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M420 54h24l8 50h-40Z" fill="#f2b632" />
      <circle cx="256" cy="-34" r="12" fill="#f2b632" />
    </>
  ),
};

function Flower({ x, y, r, color }: { x: number; y: number; r: number; color: string }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      {[0, 72, 144, 216, 288].map((a) => (
        <circle key={a} cy={-r * 0.95} r={r * 0.72} transform={`rotate(${a})`} fill={color} />
      ))}
      <circle r={r * 0.58} fill="#ffd34d" />
    </g>
  );
}

const flowers: SeasonTheme = {
  label: "꽃 장식",
  front: (
    <>
      <path d="M100 84Q256-34 412 84" fill="none" stroke="#3f9a57" strokeWidth="20" strokeLinecap="round" />
      <Flower x={108} y={70} r={27} color="#ffb3c7" />
      <Flower x={404} y={70} r={27} color="#ffb3c7" />
      <Flower x={174} y={28} r={32} color="#fff1f5" />
      <Flower x={338} y={28} r={32} color="#fff1f5" />
      <Flower x={256} y={6} r={40} color="#ff8fae" />
    </>
  ),
};

const gift: SeasonTheme = {
  label: "선물",
  front: (
    <>
      <rect x="170" y="352" width="172" height="126" rx="10" fill="#f0625d" />
      <rect x="156" y="322" width="200" height="46" rx="10" fill="#d94a48" />
      <path d="M240 322h32v156h-32Z" fill="#ffe08a" />
      <path
        d="M256 320C232 268 178 270 186 300c5 18 40 22 70 20ZM256 320c24-52 78-50 70-20-5 18-40 22-70 20Z"
        fill="#ffe08a"
        stroke="#e0ae3a"
        strokeWidth="7"
        strokeLinejoin="round"
      />
    </>
  ),
};

const sprout: SeasonTheme = {
  label: "초록 새싹",
  front: (
    <>
      <path d="M256 22C258-18 254-38 256-62" fill="none" stroke="#3c8f3f" strokeWidth="18" strokeLinecap="round" />
      <path d="M256-54C238-122 172-140 120-124 136-66 196-34 256-54Z" fill="#4fae4a" />
      <path d="M256-54C270-134 338-160 398-142 386-74 320-34 256-54Z" fill="#6cc455" />
      <path d="M240-64C210-92 178-106 152-110M272-66c30-32 62-50 94-60" fill="none" stroke="#2f7d35" strokeWidth="7" strokeLinecap="round" />
    </>
  ),
};

const sunglasses: SeasonTheme = {
  label: "선글라스",
  front: (
    <>
      <circle cx="153" cy="184" r="78" fill="#17242b" />
      <circle cx="359" cy="184" r="78" fill="#17242b" />
      <path d="M104 176Q112 138 148 128M310 176q8-38 44-48" fill="none" stroke="#fff" strokeOpacity="0.75" strokeWidth="15" strokeLinecap="round" />
    </>
  ),
};

const fullMoon: SeasonTheme = {
  label: "추석 보름달",
  back: (
    <>
      <circle cx="310" cy="88" r="232" fill="#ffd764" stroke="#f0bd3c" strokeWidth="8" />
      <g fill="#f3c24a">
        <circle cx="366" cy="-72" r="26" />
        <circle cx="462" cy="22" r="32" />
        <circle cx="262" cy="-88" r="15" />
        <circle cx="500" cy="122" r="16" />
      </g>
    </>
  ),
};

const MAPLE_LEAF =
  "M0-50 10-30 21-36 16-8 30-22 34-12 48-14 42 2 48 8 24 26 27 36 3 32 3 54-3 54-3 32-27 36-24 26-48 8-42 2-48-14-34-12-30-22-16-8-21-36-10-30Z";

const maple: SeasonTheme = {
  label: "단풍",
  front: (
    <g strokeLinejoin="round" strokeWidth="5">
      <path d={MAPLE_LEAF} transform="translate(196 4) rotate(-28) scale(1.35)" fill="#f0962e" stroke="#f0962e" />
      <path d={MAPLE_LEAF} transform="translate(300 -28) rotate(16) scale(1.95)" fill="#d9472b" stroke="#d9472b" />
    </g>
  ),
};

const knitScarf: SeasonTheme = {
  label: "니트 목도리",
  front: (
    <>
      <path d="M318 330h74l10 128h-74Z" fill="#a94f2c" />
      <path d="M326 400h72M330 432h70" stroke="#f3dcb8" strokeWidth="12" />
      <path d="M340 458v22M365 458v22M390 458v22" stroke="#a94f2c" strokeWidth="12" strokeLinecap="round" />
      <path d="M70 292Q256 366 442 292" fill="none" stroke="#c4623a" strokeWidth="60" strokeLinecap="round" />
      {/* 니트 골 */}
      <path
        d="M112 288l-6 44M164 304l-5 44M218 312l-2 46M272 312l3 46M326 306l6 44M380 294l8 44"
        stroke="#f3dcb8"
        strokeWidth="11"
        strokeLinecap="round"
      />
    </>
  ),
};

const santaHat: SeasonTheme = {
  label: "산타모자",
  untilDay: 25, // 크리스마스까지만 (12/26부터 기본 모습). 말일까지 쓰려면 이 줄을 삭제
  front: (
    // 40×32로 그린 모자를 머리 꼭대기에 살짝 기울여 얹음. 안경은 가리지 않음
    <g transform="translate(78.8 -167.4) scale(8.369) rotate(-10 20 24.96)">
      <path
        d="M6 24C8 12 16.5 3.5 27 3.5c5 0 8.6 3.3 9.6 8.6l-3.4.6c-1-2.6-2.6-3.6-4.2-2.8 1.8 4 3.3 8.6 4 14.1Z"
        fill="#d8343a"
      />
      <path d="M6 24C8 12 16.5 3.5 27 3.5c-6 2.4-11.5 9.6-13.5 20.5Z" fill="#b9262d" />
      <rect x="2" y="20.5" width="36" height="8.5" rx="4.25" fill="#fbfbf9" stroke="#e3e5e2" strokeWidth="0.8" />
      <circle cx="35.6" cy="14" r="4" fill="#fbfbf9" stroke="#e3e5e2" strokeWidth="0.8" />
    </g>
  ),
};

/** 월(1~12) → 테마. null = 소품 없는 기본 캐릭터 */
export const SEASON_THEMES: Record<number, SeasonTheme | null> = {
  1: snowman,
  2: graduation,
  3: null,
  4: flowers,
  5: gift,
  6: sprout,
  7: sunglasses,
  8: sunglasses,
  9: fullMoon,
  10: maple,
  11: knitScarf,
  12: santaHat,
};

/** 사용자 로컬 날짜에 해당하는 테마 */
export function seasonThemeOn(now = new Date()): SeasonTheme | null {
  const theme = SEASON_THEMES[now.getMonth() + 1];
  return theme && now.getDate() <= (theme.untilDay ?? 31) ? theme : null;
}
