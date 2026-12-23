/**
 * DB 구조(마이그레이션)가 앱보다 뒤처졌을 때 사용자에게 보여줄 문구.
 * 저장소의 SQL 파일 경로·테이블 구조를 화면에 그대로 노출하지 않고, 관리자가 찾을 수 있는 참조 코드만 남김.
 *   참조 코드 Mnnn → supabase/migrations/nnn_*.sql (관리자용 대응표·점검 SQL은 supabase/rls_audit.sql)
 */
export function dbSetupMessage(feature: string, ref: string, code?: string): string {
  return `${feature}에 필요한 DB 설정이 아직 적용되지 않았습니다. 관리자에게 문의해 주세요. (참조 ${ref}${code ? ` · ${code}` : ""})`;
}

/** 테이블 없음 (PostgREST 스키마 캐시 · Postgres) */
export const isMissingTableError = (e: { code?: string } | null | undefined) =>
  e?.code === "PGRST205" || e?.code === "42P01";

/** 컬럼 없음 · 필수값 누락 등 구조 불일치 */
export const isSchemaMismatchError = (e: { code?: string } | null | undefined) =>
  e?.code === "PGRST204" || e?.code === "42703" || e?.code === "23502" || e?.code === "42P10";
