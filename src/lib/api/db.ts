import { fetchAllPages } from "@/lib/fetchAll";
import { normalizeLabels } from "@/lib/categories";
import { inferTodoTags } from "@/lib/tagInference";
import { adminClient } from "./admin";
import { ApiError, dbError } from "./errors";

type Table = "todos" | "todo_details" | "daily_notes" | "todo_deletions" | "user_categories" | "all_day_events";
type Row = Record<string, unknown>;

/** 한 번에 읽을 수 있는 최대 행 수 (웹 앱 구간 조회 상한과 동일) */
const MAX_ROWS = 20_000;

/**
 * API 키 소유자의 데이터만 다루는 DB 접근 창구.
 * service_role은 RLS를 우회하므로, 조회·수정·삭제에는 항상 user_id 조건이 붙고
 * 삽입에는 항상 소유자의 user_id가 들어가도록 여기서 강제함.
 */
export class UserDb {
  constructor(readonly userId: string) {}

  select(table: Table, columns = "*") {
    return adminClient().from(table).select(columns).eq("user_id", this.userId);
  }
  insert(table: Table, row: Row) {
    return adminClient().from(table).insert({ ...row, user_id: this.userId });
  }
  update(table: Table, patch: Row) {
    return adminClient().from(table).update(patch).eq("user_id", this.userId);
  }
  remove(table: Table) {
    return adminClient().from(table).delete().eq("user_id", this.userId);
  }

  /** 조건에 맞는 행 전체 (서버 max-rows에 잘리지 않도록 나눠 받음). build에서 고유한 순서로 정렬할 것 */
  async all<T>(action: string, build: () => ReturnType<UserDb["select"]>): Promise<T[]> {
    const r = await fetchAllPages<T>((from, to) => build().range(from, to), { pageSize: 1000, max: MAX_ROWS });
    if (r.error) throw dbError(action, r.error);
    if (r.truncated) throw new ApiError(422, "too_many_rows", "조건에 맞는 데이터가 너무 많습니다. 날짜 범위를 좁혀 주세요.");
    return r.data;
  }

  /** 1차 태그 이름 6개 (슬롯 순서) */
  async primaryTags(): Promise<string[]> {
    const { data, error } = await this.select("user_categories", "labels").maybeSingle();
    if (error) throw dbError("load primary tags", error);
    return normalizeLabels((data as { labels?: unknown } | null)?.labels);
  }

  /** 웹 앱의 할 일 추가와 같은 규칙으로 과거 이력에서 태그 추론 (user_id로 제한됨) */
  inferTags(title: string, categories: string[]) {
    return inferTodoTags(adminClient(), this.userId, title, { categories });
  }
}
