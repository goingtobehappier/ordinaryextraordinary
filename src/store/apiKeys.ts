"use client";

import { create } from "zustand";

export type ApiKeyView = {
  id: string;
  name: string;
  masked_key: string;
  created_at: string;
  last_used_at: string | null;
};

/** 'API 연동' 모달 열림 상태. 발급한 키 원문은 여기 두지 않고 모달 컴포넌트 안에서만 다룸 */
export const useApiKeys = create<{ modalOpen: boolean; setModalOpen: (open: boolean) => void }>()((set) => ({
  modalOpen: false,
  setModalOpen: (open) => set({ modalOpen: open }),
}));
