import { NextResponse } from "next/server";
import { z } from "zod";

/** 클라이언트에 그대로 보여줘도 되는 오류 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const invalid = (message: string) => new ApiError(422, "validation_error", message);
export const notFound = (message: string) => new ApiError(404, "not_found", message);

type DbErrorLike = { code?: string; message: string };

/** 024 마이그레이션이 실행되지 않았을 때의 오류: 테이블·함수·컬럼 없음 */
const MISSING_SCHEMA = new Set(["42P01", "42703", "42883", "PGRST202", "PGRST204", "PGRST205"]);

/** DB 오류 → ApiError. 내부 메시지는 서버 로그에만 남김 */
export function dbError(action: string, e: DbErrorLike): ApiError {
  console.error(`[api] ${action} failed`, e.code, e.message);
  if (MISSING_SCHEMA.has(e.code ?? "")) {
    return new ApiError(503, "not_configured", "서버에 API 연동 설정이 아직 완료되지 않았습니다.");
  }
  // CHECK 제약 위반·값 형식 오류
  if (e.code === "23514" || e.code?.startsWith("22")) return invalid("저장할 수 없는 값이 있습니다.");
  return new ApiError(500, "internal_error", "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.");
}

export function errorResponse(e: unknown): NextResponse {
  if (!(e instanceof ApiError)) console.error("[api] unexpected error", e);
  const err = e instanceof ApiError ? e : new ApiError(500, "internal_error", "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  return NextResponse.json(
    { error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } },
    { status: err.status },
  );
}

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  const message = r.error.issues
    .slice(0, 5)
    .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
    .join(" / ");
  throw invalid(message);
}

/** 요청 본문 최대 크기 (바이트) */
const MAX_BODY = 512 * 1024;

export async function readJson<T extends z.ZodType>(request: Request, schema: T): Promise<z.output<T>> {
  const tooLarge = () => new ApiError(413, "payload_too_large", "요청 본문이 너무 큽니다. (최대 512KB)");
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) throw tooLarge();
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY) throw tooLarge();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "요청 본문이 올바른 JSON이 아닙니다.");
  }
  return parse(schema, body);
}

/** 쿼리 문자열 검증. 같은 이름이 여러 번 오면 마지막 값 */
export const readQuery = <T extends z.ZodType>(request: Request, schema: T) =>
  parse(schema, Object.fromEntries(new URL(request.url).searchParams));
