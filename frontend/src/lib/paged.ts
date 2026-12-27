'use client';

import { useEffect, useState } from 'react';
import { api } from './api';

export interface Paged<T> {
  items: T[];
  total: number;
  pageSize: number;
  [extra: string]: any;
}

/**
 * One page of a paginated list endpoint ({ items, total, pageSize }), with the page number as state.
 * The previous page stays shown while the next one loads, so the list does not flash empty.
 */
export function usePaged<T = any>(url: string | null) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Paged<T> | null>(null);

  useEffect(() => {
    setPage(1);
    setData(null);
  }, [url]);
  useEffect(() => {
    if (!url) return;

    let live = true;

    api
      .get(`${url}${url.includes('?') ? '&' : '?'}page=${page}`)
      .then((r: Paged<T>) => {
        if (live) setData(r);
      })
      .catch(() => {
        if (live) setData({ items: [], total: 0, pageSize: 1 });
      });

    return () => {
      live = false;
    };
  }, [url, page]);

  return { data, page, setPage };
}
