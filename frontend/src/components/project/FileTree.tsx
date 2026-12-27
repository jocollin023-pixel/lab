'use client';

import {
  ChevronDown,
  ChevronRight,
  Download,
  File,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  History,
  Image as ImageIcon,
  MoreHorizontal,
  NotebookPen,
  Pencil,
  Trash2,
  Copy,
  FilePlus,
  FolderPlus,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, q } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { Dropdown } from '@/components/ui';

export interface Entry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size: number;
  mtime: number;
}

export function iconFor(name: string, open = false, dir = false) {
  if (dir) return open ? <FolderOpen size={15} color="#e8a33d" /> : <Folder size={15} color="#e8a33d" />;

  const ext = name.split('.').pop()?.toLowerCase();

  if (ext === 'py') return <FileCode2 size={15} color="#3b82f6" />;

  if (ext === 'ipynb') return <NotebookPen size={15} color="#f97316" />;

  if (ext === 'json' || ext === 'toml' || ext === 'cfg' || ext === 'yml' || ext === 'yaml')
    return <FileJson size={15} color="#a855f7" />;

  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'].includes(ext || '')) return <ImageIcon size={15} color="#10b981" />;

  if (ext === 'md' || ext === 'txt' || ext === 'csv') return <FileText size={15} className="muted" />;

  return <File size={15} className="muted" />;
}

interface Props {
  projectId: string;
  selected: string | null;
  canEdit: boolean;
  refreshKey: number;
  onOpen: (e: Entry) => void;
  onAction: (action: string, e: Entry | null, dir?: string) => void;
  onDropFiles: (files: File[], dir: string) => void;
}

export function FileTree(props: Props) {
  return (
    <div
      className="tree"
      onDragOver={(e) => {
        if (props.canEdit && e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!props.canEdit || !e.dataTransfer.files.length) return;

        e.preventDefault();
        props.onDropFiles(Array.from(e.dataTransfer.files), '');
      }}
    >
      <Dir {...props} path="" depth={0} />
    </div>
  );
}

function Dir(props: Props & { path: string; depth: number }) {
  const { projectId, path, depth, refreshKey } = props;
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const load = useCallback(() => {
    api
      .get<Entry[]>(`/projects/${projectId}/files` + q({ path }))
      .then(setEntries)
      .catch(() => setEntries([]));
  }, [projectId, path]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  if (!entries)
    return (
      <div className="tree-row muted" style={{ paddingLeft: 12 + depth * 14 }}>
        …
      </div>
    );

  return (
    <>
      {entries.map((e) => (
        <Node key={e.path} {...props} entry={e} depth={depth} />
      ))}
    </>
  );
}

function Node(props: Props & { entry: Entry; depth: number }) {
  const { entry, depth, selected, onOpen, onAction, canEdit, onDropFiles } = props;
  const { t } = useApp();
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const isDir = entry.type === 'dir';

  return (
    <>
      <div
        className={`tree-row ${selected === entry.path ? 'selected' : ''} ${over ? 'drop' : ''}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => (isDir ? setOpen((o) => !o) : onOpen(entry))}
        title={entry.path}
        onDragOver={(e) => {
          if (isDir && canEdit && e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            e.stopPropagation();
            setOver(true);
          }
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          if (!isDir || !canEdit) return;

          e.preventDefault();
          e.stopPropagation();
          setOver(false);
          onDropFiles(Array.from(e.dataTransfer.files), entry.path);
          setOpen(true);
        }}
      >
        <span style={{ width: 14, display: 'inline-grid' }}>
          {isDir ? open ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : null}
        </span>
        {iconFor(entry.name, open, isDir)}
        <span className="name">{entry.name}</span>
        <span className="more" onClick={(e) => e.stopPropagation()}>
          <Dropdown
            trigger={
              <button className="btn ghost sm icon">
                <MoreHorizontal size={14} />
              </button>
            }
          >
            {isDir && canEdit && (
              <button onClick={() => onAction('newFile', entry, entry.path)}>
                <FilePlus size={14} /> {t('New file')}
              </button>
            )}
            {isDir && canEdit && (
              <button onClick={() => onAction('newFolder', entry, entry.path)}>
                <FolderPlus size={14} /> {t('New folder')}
              </button>
            )}
            {!isDir && (
              <button onClick={() => onAction('history', entry)}>
                <History size={14} /> {t('History')}
              </button>
            )}
            <button onClick={() => onAction('download', entry)}>
              <Download size={14} /> {t('Download')}
            </button>
            {canEdit && (
              <button onClick={() => onAction('rename', entry)}>
                <Pencil size={14} /> {t('Rename / move')}
              </button>
            )}
            {canEdit && (
              <button onClick={() => onAction('duplicate', entry)}>
                <Copy size={14} /> {t('Duplicate')}
              </button>
            )}
            {canEdit && (
              <>
                <div className="sep" />
                <button className="danger" onClick={() => onAction('delete', entry)}>
                  <Trash2 size={14} /> {t('Delete')}
                </button>
              </>
            )}
          </Dropdown>
        </span>
      </div>
      {isDir && open && <Dir {...props} path={entry.path} depth={depth + 1} />}
    </>
  );
}
