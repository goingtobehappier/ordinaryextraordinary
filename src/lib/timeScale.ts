/**
 * 타임블록 시간축: 분 ↔ 화면 px 변환.
 * 짧은 일정이 촘촘히 이어지는 시간 칸만 늘려서, 눈금·블록·드래그가 모두 같은 좌표를 쓰면서도 블록이 포개지지 않게 함
 */
export type TimeScale = {
  /** 시간 칸 경계의 px (칸 수 + 1개) */
  offsets: number[];
  toPx: (minute: number) => number;
  toMinute: (px: number) => number;
};

type Span = { s: number; e: number };

/** 시간 조절 단위(분). 이동량이 아니라 결과 시각을 이 눈금(00·15·30·45분)에 맞춤 → 16:55도 17:00으로 옮길 수 있음 */
export const SNAP = 15;
export const snap = (m: number) => Math.round(m / SNAP) * SNAP;
const snapUp = (m: number) => Math.ceil(m / SNAP) * SNAP;
const snapDown = (m: number) => Math.floor(m / SNAP) * SNAP;
/** 방향키 한 번: 현재 시각 다음/이전 눈금 (16:55 → 17:00, 17:00 → 17:15) */
export const stepSnap = (m: number, dir: 1 | -1) => (dir > 0 ? snapDown(m) + SNAP : snapUp(m) - SNAP);

/** 길이를 줄일 수 있는 한계: 15분 이상 남는 눈금. 이미 그보다 짧은 일정은 원래 길이까지 */
export const minEnd = ({ s, e }: Span) => Math.min(snapUp(s + SNAP), e);
export const maxStart = ({ s, e }: Span) => Math.max(snapDown(e - SNAP), s);

/** 이 블록이 끝난 뒤 처음 시작하는 블록의 시작 시각 (없으면 표시 범위의 끝) */
export function nextStart(block: Span, blocks: Span[], dayEnd: number) {
  return blocks.reduce((min, o) => (o.s >= block.e && o.s < min ? o.s : min), dayEnd);
}

export function buildTimeScale({
  blocks,
  dayStart,
  dayEnd,
  hourPx,
  minPitchPx,
  maxHourPx,
}: {
  blocks: Span[];
  dayStart: number;
  dayEnd: number;
  /** 기본 한 시간 높이 */
  hourPx: number;
  /** 한 블록의 시작부터 다음 블록의 시작까지 필요한 최소 간격 */
  minPitchPx: number;
  /** 늘릴 수 있는 한 시간 높이의 상한 */
  maxHourPx: number;
}): TimeScale {
  const count = (dayEnd - dayStart) / 60;
  const heights = Array.from({ length: count }, () => hourPx);
  for (const b of blocks) {
    const next = nextStart(b, blocks, dayEnd);
    if (next <= b.s) continue;
    const need = Math.min(Math.ceil((minPitchPx * 60) / (next - b.s)), maxHourPx);
    const last = Math.ceil((next - dayStart) / 60);
    for (let i = Math.floor((b.s - dayStart) / 60); i < last; i++) heights[i] = Math.max(heights[i], need);
  }
  const offsets = [0];
  heights.forEach((h) => offsets.push(offsets[offsets.length - 1] + h));

  // 범위 밖 값은 첫/마지막 칸의 비율로 이어서 계산
  const toPx = (minute: number) => {
    const pos = (minute - dayStart) / 60;
    const i = Math.min(Math.max(Math.floor(pos), 0), count - 1);
    return offsets[i] + (pos - i) * heights[i];
  };
  const toMinute = (px: number) => {
    let i = 0;
    while (i < count - 1 && px >= offsets[i + 1]) i++;
    return dayStart + (i + (px - offsets[i]) / heights[i]) * 60;
  };
  return { offsets, toPx, toMinute };
}
