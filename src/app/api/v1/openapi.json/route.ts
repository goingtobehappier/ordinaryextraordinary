import { NextResponse, type NextRequest } from "next/server";
import { openApiDocument } from "@/lib/api/openapi";

/** 공개 문서 (인증 불필요, 사용자 데이터 없음) */
export async function GET(request: NextRequest) {
  return NextResponse.json(openApiDocument(request.nextUrl.origin));
}
