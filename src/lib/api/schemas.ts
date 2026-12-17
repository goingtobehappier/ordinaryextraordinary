import { z } from "zod";
import { REPEATS } from "@/lib/types";

/** 한 번에 펼칠 수 있는 최대 기간 (일) */
export const MAX_RANGE_DAYS = 366;
const MAX_MEMO = 100_000;
const MIN_DATE = "1970-01-01";
const MAX_DATE = "2199-12-31";

const daySpan = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

export const isoDate = z.iso
  .date("YYYY-MM-DD 형식의 실제 날짜여야 합니다.")
  .refine((d) => d >= MIN_DATE && d <= MAX_DATE, `${MIN_DATE} ~ ${MAX_DATE} 범위여야 합니다.`);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM(24시간) 형식이어야 합니다.");
const timestamp = z.iso.datetime({ offset: true, error: "ISO 8601 시각이어야 합니다. (예: 2026-12-17T01:23:45.678901Z)" });

const title = z.string().trim().min(1, "비울 수 없습니다.").max(300);
const primaryTag = z.string().trim().min(1).max(10);
const secondaryTags = z
  .array(
    z
      .string()
      .transform((t) => t.trim().replace(/^#+/, "").trim())
      .pipe(z.string().min(1, "빈 태그는 쓸 수 없습니다.").max(40).regex(/^[^\s,]+$/, "공백과 쉼표는 쓸 수 없습니다.")),
  )
  .max(20)
  .transform((tags) => [...new Set(tags)]);
const recurrence = z.enum(REPEATS);
const expected = timestamp.describe("마지막으로 읽은 updated_at. 서버 값과 다르면 409 conflict");

export const taskCreate = z.strictObject({
  title,
  date: isoDate.describe("시작일"),
  end_date: isoDate.nullish().describe("기간 업무의 종료일(포함). 반복 일정에는 쓸 수 없음"),
  start_time: time.nullish().describe("타임블록 시작 HH:MM (KST)"),
  end_time: time.nullish().describe("타임블록 종료 HH:MM. start_time이 있을 때만"),
  is_all_day: z.boolean().optional().describe("종일 일정. true면 시간을 지정할 수 없음"),
  is_completed: z.boolean().optional().describe("반복 일정에는 쓸 수 없음 (생성 후 PATCH로 회차별 완료)"),
  primary_tag: primaryTag
    .optional()
    .describe("GET /api/v1/tags의 primary 중 하나. 생략하면 웹 앱처럼 과거 이력에서 추론, 없으면 '업무'"),
  secondary_tags: secondaryTags
    .optional()
    .describe("생략하면 웹 앱처럼 과거 이력에서 추론. 이력이 없거나 빈 배열이면 '기타업무'"),
  recurrence: recurrence.optional().describe("반복 규칙. 기본 none"),
});

export const taskPatch = z
  .strictObject({
    title: title.optional(),
    date: isoDate.optional().describe("시작일 이동. end_date를 함께 보내지 않으면 기간 길이를 유지"),
    end_date: isoDate.nullable().optional().describe("null이면 하루짜리로"),
    start_time: time.nullable().optional().describe("null이면 종료 시간도 함께 지움. 종일 일정에 시간을 넣으면 종일 해제"),
    end_time: time.nullable().optional(),
    is_all_day: z.boolean().optional(),
    is_completed: z.boolean().optional().describe("반복 일정은 occurrence_date 필수"),
    occurrence_date: isoDate
      .optional()
      .describe("is_completed를 적용할 날짜. 반복 일정은 필수, 기간 업무는 생략하면 기간 전체"),
    primary_tag: primaryTag.optional().describe("GET /api/v1/tags의 primary 중 하나"),
    secondary_tags: secondaryTags.optional().describe("전체 교체"),
    recurrence: recurrence.optional(),
    expected_updated_at: expected.optional(),
  })
  .refine(
    (v) => Object.keys(v).some((k) => k !== "expected_updated_at" && k !== "occurrence_date"),
    "수정할 필드가 없습니다.",
  )
  .refine(
    (v) => v.occurrence_date === undefined || v.is_completed !== undefined,
    "occurrence_date는 is_completed와 함께 보내야 합니다.",
  );

export const memoPut = z.strictObject({
  content: z.string().max(MAX_MEMO).describe("마크다운 본문 전체 (기존 내용을 교체)"),
  expected_updated_at: timestamp
    .nullable()
    .optional()
    .describe("마지막으로 읽은 updated_at. null이면 메모가 아직 없을 때만 생성. 어긋나면 409 conflict"),
});

const rangeOrder = (v: { from?: string; to?: string }) => !v.from || !v.to || v.from <= v.to;
const rangeSize = (v: { from?: string; to?: string }) => !v.from || !v.to || daySpan(v.from, v.to) < MAX_RANGE_DAYS;
const ORDER_MESSAGE = "from은 to보다 늦을 수 없습니다.";
const SIZE_MESSAGE = `조회 범위는 최대 ${MAX_RANGE_DAYS}일입니다.`;

export const taskQuery = z
  .strictObject({
    from: isoDate.optional().describe("범위 시작(포함)"),
    to: isoDate.optional().describe("범위 끝(포함)"),
    completed: z.enum(["true", "false"]).optional().describe("is_completed 값으로 거르기"),
    primary_tag: z.string().optional(),
    secondary_tag: z.string().optional(),
    q: z.string().max(200).optional().describe("제목·태그 부분 일치 검색어"),
    updated_since: timestamp
      .optional()
      .describe("이 시각 이후 바뀐 할 일만 바뀐 순서로. 삭제 목록(deleted)도 함께 반환. URL에서는 +를 %2B로 인코딩"),
    limit: z.coerce.number().int().min(1).max(500).default(100),
    cursor: z.string().max(500).optional().describe("이전 응답의 next_cursor. 나머지 조건은 그대로 유지"),
  })
  .refine(rangeOrder, ORDER_MESSAGE)
  .refine(rangeSize, SIZE_MESSAGE);
export type TaskQuery = z.output<typeof taskQuery>;

export const taskDeleteQuery = z.strictObject({ expected_updated_at: expected.optional() });

export const summaryQuery = z
  .strictObject({ from: isoDate, to: isoDate })
  .refine(rangeOrder, ORDER_MESSAGE)
  .refine(rangeSize, SIZE_MESSAGE);

export const keyCreate = z.strictObject({ name: z.string().trim().min(1, "이름을 입력해 주세요.").max(60) });
export const uuid = z.guid("올바른 id 형식이 아닙니다.");
