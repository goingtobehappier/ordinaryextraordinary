"use client";

import { useSplit } from "./useSplit";

export type VerticalSplitOptions = {
  /** localStorage 키 (패널 위치마다 다르게) */
  storageKey: string;
  /** 기본 비율(위 패널 몫, 0~1). 더블클릭 시 이 값으로 초기화 */
  defaultRatio?: number;
  /** 위 패널 최소 높이(px) */
  minTop?: number;
  /** 아래 패널 최소 높이(px) */
  minBottom?: number;
  /** 구분선(핸들) 행 높이(px) */
  handleSize?: number;
};

/** 상하 분할 (위 · 아래 패널 높이). 공통 로직은 useSplit */
export function useVerticalSplit({ minTop = 96, minBottom = 96, ...rest }: VerticalSplitOptions) {
  const split = useSplit({ ...rest, axis: "y", minStart: minTop, minEnd: minBottom });
  return { ...split, topPx: split.startPx };
}
