import type { AppConfigDto, UserDto } from '@dota-bingo/shared';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api.get<UserDto | null>('/auth/me'), staleTime: 5 * 60_000 });

export const useConfig = () =>
  useQuery({ queryKey: ['config'], queryFn: () => api.get<AppConfigDto>('/config'), staleTime: Infinity });

/** Copies text and reports success for two seconds, for "Copied" button labels. */
export function useCopy(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback((text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2000);
    });
  }, []);
  return [copied, copy];
}

export function useTitle(title: string | undefined) {
  useEffect(() => {
    if (title) document.title = `${title} · Dota2 Bingo`;
    return () => { document.title = 'Dota2 Bingo'; };
  }, [title]);
}
