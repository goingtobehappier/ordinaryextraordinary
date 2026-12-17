import { ApiError } from "./errors";

/** 읽고 쓰는 사이 다른 변경이 끼어들었을 때 다시 시도하는 횟수 */
export const CAS_RETRIES = 3;

/** 마이크로초까지 같은 시각인지 ("Z"와 "+00:00" 표기 차이는 무시) */
export function sameInstant(a: string, b: string): boolean {
  const key = (s: string) =>
    `${Math.floor(Date.parse(s) / 1000)}.${(/\.(\d+)/.exec(s)?.[1] ?? "").slice(0, 6).padEnd(6, "0")}`;
  return key(a) === key(b);
}

export const conflict = (current: unknown) =>
  new ApiError(409, "conflict", "그 사이 다른 곳에서 변경되었습니다. details.current를 확인한 뒤 다시 시도해 주세요.", { current });
