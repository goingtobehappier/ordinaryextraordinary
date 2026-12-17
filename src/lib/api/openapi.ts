import { z } from "zod";
import { REPEATS } from "@/lib/types";
import { RATE_LIMIT } from "./handler";
import { isoDate, memoPut, summaryQuery, taskCreate, taskDeleteQuery, taskPatch, taskQuery, uuid } from "./schemas";

type Json = Record<string, unknown>;

/** 요청 검증에 쓰는 Zod 스키마를 그대로 변환 → 문서와 실제 검증이 어긋나지 않음 */
const toSchema = (s: z.ZodType): Json => {
  const schema = z.toJSONSchema(s, { io: "input", target: "draft-2020-12" }) as Json;
  delete schema.$schema;
  return schema;
};

const queryParams = (s: z.ZodType) => {
  const { properties = {}, required = [] } = toSchema(s) as { properties?: Record<string, Json>; required?: string[] };
  return Object.entries(properties).map(([name, { description, ...schema }]) => ({
    name,
    in: "query",
    required: required.includes(name),
    ...(description ? { description } : {}),
    schema,
  }));
};
const pathParam = (name: string, s: z.ZodType) => ({ name, in: "path", required: true, schema: toSchema(s) });

const str = { type: "string" };
const int = { type: "integer" };
const bool = { type: "boolean" };
const date = { type: "string", format: "date" };
const dateTime = { type: "string", format: "date-time" };
const count = { total: int, completed: int };
const nullable = (s: Json) => ({ ...s, type: [s.type, "null"] });
const arr = (items: Json) => ({ type: "array", items });
const obj = (properties: Record<string, Json>, optional: string[] = []) => ({
  type: "object",
  properties,
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
});
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const reply = (description: string, schema: Json) => ({ description, content: { "application/json": { schema } } });
const body = (name: string) => ({ required: true, content: { "application/json": { schema: ref(name) } } });

const ERRORS: Record<string, [name: string, description: string]> = {
  400: ["InvalidJson", "invalid_json: 본문이 JSON이 아님"],
  401: ["Unauthorized", "unauthorized: API 키가 없거나 유효하지 않음"],
  404: ["NotFound", "not_found: 대상이 없음"],
  409: ["Conflict", "conflict: 그 사이 다른 곳에서 변경됨. details.current에 최신 값"],
  413: ["PayloadTooLarge", "payload_too_large: 본문이 512KB를 넘음"],
  422: ["ValidationError", "validation_error: 요청 값이 올바르지 않음"],
  429: ["RateLimited", "rate_limited: 호출 한도 초과. Retry-After 헤더 참고"],
};
/** 모든 요청에 공통인 오류 + 추가 오류 */
const errors = (...extra: number[]) =>
  Object.fromEntries([401, 422, 429, ...extra].map((s) => [s, { $ref: `#/components/responses/${ERRORS[s][0]}` }]));
const BODY_ERRORS = [400, 413];

export function openApiDocument(origin: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "ordinaryextraordinary API",
      version: "1.0.0",
      description: [
        "할 일·타임블록, 데일리 메모패드, 태그, 기간 요약을 외부에서 읽고 쓰는 API입니다.",
        "API 키는 웹 앱의 'API 연동'에서 발급하며, 키 소유자의 데이터만 다룰 수 있습니다.",
        "날짜와 시간(HH:MM)은 한국 시간(KST) 기준이고, created_at·updated_at은 시간대가 포함된 ISO 8601입니다.",
        `호출 한도는 키당 분당 ${RATE_LIMIT}회입니다.`,
        "충돌 방지: 읽은 updated_at 문자열을 그대로 expected_updated_at으로 보내면, 그 사이 바뀐 경우 409와 함께 최신 값을 돌려줍니다.",
        "증분 동기화: 응답의 synced_at을 저장해 두었다가 다음 호출의 updated_since로 보냅니다. 경계 부근의 항목은 다시 올 수 있으므로 id로 덮어쓰세요.",
      ].join("\n\n"),
    },
    servers: [{ url: origin }],
    security: [{ apiKey: [] }],
    paths: {
      "/api/v1/tasks": {
        get: {
          operationId: "listTasks",
          summary: "할 일·일정 조회",
          description:
            "from과 to를 함께 보내면 그 기간에 실제로 있는 할 일만 돌려주고, 날짜별 회차를 occurrences에 담습니다. 반복 일정은 규칙 1건으로 저장되므로 특정 날짜의 일정은 from·to로 조회하세요. 전체 동기화에는 다른 조건 없이 updated_since만 쓰는 것을 권장합니다.",
          parameters: queryParams(taskQuery),
          responses: {
            200: reply(
              "조회 결과",
              obj(
                {
                  data: arr(ref("Task")),
                  total: { ...int, description: "조건에 맞는 전체 건수" },
                  next_cursor: nullable(str),
                  synced_at: { ...dateTime, description: "다음 updated_since로 쓸 시각" },
                  deleted: {
                    ...arr(obj({ id: str, deleted_at: dateTime })),
                    description: "updated_since 이후 삭제된 할 일 (첫 페이지에만)",
                  },
                  deletions_complete: {
                    ...bool,
                    description: "false면 삭제 로그 보관 기간(90일)을 넘었으므로 전체를 다시 받아야 함",
                  },
                },
                ["deleted", "deletions_complete"],
              ),
            ),
            ...errors(),
          },
        },
        post: {
          operationId: "createTask",
          summary: "할 일·일정 생성",
          requestBody: body("TaskCreate"),
          responses: { 201: reply("생성됨", obj({ data: ref("Task") })), ...errors(...BODY_ERRORS) },
        },
      },
      "/api/v1/tasks/{id}": {
        parameters: [pathParam("id", uuid)],
        patch: {
          operationId: "updateTask",
          summary: "할 일 부분 수정",
          description: "보낸 필드만 바꿉니다.",
          requestBody: body("TaskPatch"),
          responses: { 200: reply("수정됨", obj({ data: ref("Task") })), ...errors(404, 409, ...BODY_ERRORS) },
        },
        delete: {
          operationId: "deleteTask",
          summary: "할 일 삭제",
          description: "세부 메모·하위 작업도 함께 삭제됩니다. 반복 일정은 모든 회차가 삭제됩니다.",
          parameters: queryParams(taskDeleteQuery),
          responses: { 200: reply("삭제됨", obj({ data: obj({ id: str, deleted: bool }) })), ...errors(404, 409) },
        },
      },
      "/api/v1/memos/{date}": {
        parameters: [pathParam("date", isoDate)],
        get: {
          operationId: "getMemo",
          summary: "데일리 메모 조회",
          description: "메모가 없으면 404가 아니라 exists: false와 빈 본문을 돌려줍니다.",
          responses: { 200: reply("메모", obj({ data: ref("Memo") })), ...errors() },
        },
        put: {
          operationId: "putMemo",
          summary: "데일리 메모 생성·교체",
          description:
            "본문 전체를 교체합니다. 이어 쓰려면 먼저 조회한 뒤 expected_updated_at과 함께 전체 내용을 보내세요.",
          requestBody: body("MemoPut"),
          responses: {
            200: reply("수정됨", obj({ data: ref("Memo") })),
            201: reply("생성됨", obj({ data: ref("Memo") })),
            ...errors(409, ...BODY_ERRORS),
          },
        },
      },
      "/api/v1/tags": {
        get: {
          operationId: "listTags",
          summary: "1차·2차 태그 목록",
          responses: {
            200: reply("태그", obj({ data: obj({ primary: arr(str), secondary: arr(obj({ name: str, count: int })) }) })),
            ...errors(),
          },
        },
      },
      "/api/v1/summary": {
        get: {
          operationId: "getSummary",
          summary: "기간 요약",
          description: "단일·기간 업무는 시작일 기준 1건, 반복 일정은 기간 안의 회차마다 1건으로 셉니다.",
          parameters: queryParams(summaryQuery),
          responses: { 200: reply("요약", obj({ data: ref("Summary") })), ...errors() },
        },
      },
      "/api/v1/openapi.json": {
        get: {
          operationId: "getOpenApi",
          summary: "이 문서",
          security: [],
          responses: { 200: reply("OpenAPI 3.1", { type: "object" }) },
        },
      },
    },
    components: {
      securitySchemes: {
        apiKey: { type: "http", scheme: "bearer", description: "웹 앱에서 발급한 API 키 (oe_live_로 시작)" },
      },
      schemas: {
        TaskCreate: toSchema(taskCreate),
        TaskPatch: toSchema(taskPatch),
        MemoPut: toSchema(memoPut),
        Task: obj(
          {
            id: str,
            title: str,
            date,
            end_date: nullable(date),
            start_time: { ...nullable(str), description: "HH:MM" },
            end_time: { ...nullable(str), description: "HH:MM" },
            is_all_day: bool,
            is_completed: {
              ...bool,
              description:
                "기간 업무는 종료일까지 끝냈을 때, 반복 일정은 from·to 조회에서 그 안의 회차를 모두 끝냈을 때만 true",
            },
            primary_tag: str,
            secondary_tags: arr(str),
            recurrence: { ...str, enum: REPEATS },
            completed_dates: { ...arr(date), description: "완료한 날짜(회차)" },
            skipped_dates: { ...arr(date), description: "반복에서 제외한 회차" },
            created_at: dateTime,
            updated_at: dateTime,
            occurrences: {
              ...arr(obj({ date, is_completed: bool, start_time: nullable(str), end_time: nullable(str) })),
              description: "from·to를 함께 보냈을 때만",
            },
          },
          ["occurrences"],
        ),
        Memo: obj({ date, content: { ...str, description: "마크다운" }, updated_at: nullable(dateTime), exists: bool }),
        Summary: obj({
          from: date,
          to: date,
          tasks: obj({
            ...count,
            incomplete: int,
            completion_rate: { type: ["number", "null"], description: "0~1" },
            single: obj(count),
            recurring: obj(count),
          }),
          by_primary_tag: arr(obj({ primary_tag: str, ...count })),
          by_date: arr(obj({ date, ...count, has_memo: bool })),
          memos: obj({ count: int, dates: arr(date) }),
        }),
        Error: obj({ error: obj({ code: str, message: str, details: { type: "object" } }, ["details"]) }),
      },
      responses: Object.fromEntries(
        Object.values(ERRORS).map(([name, description]) => [name, reply(description, ref("Error"))]),
      ),
    },
  };
}
