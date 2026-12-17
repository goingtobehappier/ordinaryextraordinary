import { connection, NextResponse, type NextRequest } from "next/server";
import { adminClient } from "./admin";
import { UserDb } from "./db";
import { ApiError, dbError, errorResponse } from "./errors";
import { hashKey, isApiKey } from "./keys";

/** API 키 1개당 분당 호출 수 */
export const RATE_LIMIT = 120;

export type ApiContext = {
  db: UserDb;
  /** DB 기준 현재 시각 (서버 간 시계 차이 방지) */
  now: string;
};

type AuthRow = {
  key_id: string;
  owner_id: string;
  allowed: boolean;
  remaining: number;
  reset_at: string;
  server_time: string;
};

const unauthorized = () => new ApiError(401, "unauthorized", "유효한 API 키가 필요합니다. (Authorization: Bearer <API_KEY>)");

async function authenticate(request: NextRequest): Promise<AuthRow> {
  const token = /^bearer\s+(\S+)$/i.exec(request.headers.get("authorization")?.trim() ?? "")?.[1];
  // 형식이 다른 값은 DB까지 가지 않음
  if (!token || !isApiKey(token)) throw unauthorized();
  const { data, error } = await adminClient().rpc("api_authenticate", { p_key_hash: hashKey(token), p_limit: RATE_LIMIT });
  if (error) throw dbError("authenticate", error);
  const row = (data as AuthRow[])[0];
  if (!row) throw unauthorized();
  return row;
}

/** /api/v1 공통 처리: 키 인증 → 호출 제한 → 소유자 범위 DB로 실행 → 오류 형식 통일 */
export function withApi<R = unknown>(handler: (request: NextRequest, api: ApiContext, route: R) => Promise<Response>) {
  return async (request: NextRequest, route: R): Promise<Response> => {
    // 빌드 시 프리렌더를 여기서 멈춤 (아래 try가 Next의 중단 신호를 오류로 삼키지 않도록)
    await connection();
    let auth: AuthRow | null = null;
    let response: Response;
    try {
      auth = await authenticate(request);
      if (!auth.allowed) {
        throw new ApiError(429, "rate_limited", `호출 한도(분당 ${RATE_LIMIT}회)를 넘었습니다. 잠시 후 다시 시도해 주세요.`);
      }
      response = await handler(request, { db: new UserDb(auth.owner_id), now: auth.server_time }, route);
    } catch (e) {
      response = errorResponse(e);
    }
    response.headers.set("Cache-Control", "private, no-store");
    if (response.status === 401) response.headers.set("WWW-Authenticate", "Bearer");
    if (auth) {
      response.headers.set("X-RateLimit-Limit", String(RATE_LIMIT));
      response.headers.set("X-RateLimit-Remaining", String(auth.remaining));
      response.headers.set("X-RateLimit-Reset", String(Math.ceil(Date.parse(auth.reset_at) / 1000)));
      if (response.status === 429) {
        const wait = Math.ceil((Date.parse(auth.reset_at) - Date.parse(auth.server_time)) / 1000);
        response.headers.set("Retry-After", String(Math.max(wait, 1)));
      }
    }
    return response;
  };
}

export const ok = (body: unknown, status = 200) => NextResponse.json(body, { status });
