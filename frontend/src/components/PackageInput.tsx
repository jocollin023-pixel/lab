'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { api, q as query } from '@/lib/api';
import { useApp } from '@/lib/app-context';

type Item = { value: string; label?: string };

/**
 * A text box that suggests package names from the private registry while typing (GET /registry/suggest).
 *
 * - mode "install" (Environment tab): several packages separated by spaces; suggestions are for the last one, and after
 *   a version operator ("numpy==") they are that package's versions. Picking one completes the word in the box.
 * - mode "search" (packages page): the whole box is one name; picking a suggestion calls onPick (opens the package).
 *
 * Enter with no suggestion highlighted calls onEnter (install / search).
 */
export function PackageInput({
  value,
  onChange,
  onEnter,
  onPick,
  disabled,
  mode = 'install',
  ecosystem = 'python',
  repo,
  placeholder,
  className = '',
}: {
  value: string;
  onChange: (v: string) => void;
  onEnter: () => void;
  onPick?: (name: string) => void;
  disabled?: boolean;
  mode?: 'install' | 'search';
  ecosystem?: 'python' | 'node';
  repo?: string;
  placeholder?: string;
  className?: string;
}) {
  const { t } = useApp();
  const listId = useId();
  const [items, setItems] = useState<Item[]>([]);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const seq = useRef(0);
  const search = mode === 'search';
  // the word being typed: the last package in install mode, the whole box (no version operators) in search mode
  const token = search ? (/[=<>~!\s]/.test(value.trim()) ? '' : value.trim()) : value.match(/([^\s,]*)$/)?.[1] || '';

  useEffect(() => {
    const id = ++seq.current;

    if (!token) {
      setItems([]);

      return;
    }

    const timer = setTimeout(() => {
      api
        .get('/registry/suggest' + query({ q: token, repo, ecosystem }))
        .then((r: any) => {
          if (id === seq.current) {
            setItems(r.items || []);
            setActive(-1);
          }
        })
        .catch(() => {
          if (id === seq.current) setItems([]);
        });
    }, 150);

    return () => clearTimeout(timer);
  }, [token, repo, ecosystem]);

  const pick = (v: string) => {
    setItems([]);
    setOpen(false);

    if (search) {
      onChange(v);
      onPick?.(v);

      return;
    }

    const head = value.slice(0, value.length - token.length);

    // a bare name gets a space after it, ready for the next package; "name==" stays open for its version
    onChange(head + v + (/[=<>~!]$/.test(v) ? '' : ' '));
  };

  // in install mode an exact single match adds nothing; in search mode it is still a shortcut to the package page
  const shown = open && items.length > 0 && (search || !(items.length === 1 && items[0].value === token));

  return (
    <div className={`suggest-wrap ${className}`}>
      <input
        className={search ? '' : 'mono'}
        placeholder={placeholder ?? 'numpy scipy==1.13.1'}
        value={value}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        role="combobox"
        aria-expanded={shown}
        aria-autocomplete="list"
        aria-controls={listId}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (shown && e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => (a + 1) % items.length);
          } else if (shown && e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => (a <= 0 ? items.length - 1 : a - 1));
          } else if (shown && (e.key === 'Enter' || e.key === 'Tab') && active >= 0) {
            e.preventDefault();
            pick(items[active].value);
          } else if (e.key === 'Escape') setOpen(false);
          else if (e.key === 'Enter') {
            e.preventDefault();
            setOpen(false);
            onEnter();
          }
        }}
      />
      {shown && (
        <div className="suggest" id={listId} role="listbox" aria-label={t('Suggestions')}>
          {items.map((item, i) => (
            <div
              key={item.value}
              role="option"
              aria-selected={i === active}
              className={`suggest-item ${i === active ? 'active' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(item.value);
              }}
              onMouseEnter={() => setActive(i)}
            >
              <span className="mono">{item.value}</span>
              {item.label && (
                <span className={`badge ${item.label === 'latest' ? 'accent' : ''}`}>
                  {item.label === 'latest' ? t('latest') : item.label}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
