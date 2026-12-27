'use client';

import { Check, CloudOff, Eye, Loader2 } from 'lucide-react';
import { useApp } from '@/lib/app-context';
import { CollabDoc, useCollab } from '@/lib/collab';

/** Who else is in this file, and whether your changes are saved (live editing) */
export function LiveStatus({ collab }: { collab: CollabDoc }) {
  const { t } = useApp();

  useCollab(collab);

  const peers = collab.peers();
  const shown = peers.slice(0, 5);

  let state: React.ReactNode;

  if (collab.status === 'offline' || collab.status === 'connecting') {
    state = (
      <span className="live-state warn" title={t('Your changes are kept and will sync when the connection is back.')}>
        <CloudOff size={12} /> {t('Offline')}
      </span>
    );
  } else if (collab.status === 'gone') {
    state = <span className="live-state err">{t('File removed')}</span>;
  } else if (collab.readOnly) {
    state = (
      <span className="live-state">
        <Eye size={12} /> {t('Viewing')}
      </span>
    );
  } else if (collab.saveState === 'saving') {
    state = (
      <span className="live-state">
        <Loader2 size={12} className="spin" /> {t('Saving…')}
      </span>
    );
  } else {
    state = (
      <span className="live-state ok" title={t('Changes are saved automatically')}>
        <Check size={12} /> {t('Saved')}
      </span>
    );
  }

  return (
    <span className="live">
      {shown.length > 0 && (
        <span className="live-peers" title={peers.map((peer) => peer.name).join(', ') + ' — ' + t('editing now')}>
          {shown.map((p) => (
            <span key={p.id} className="live-avatar" style={{ background: p.color }}>
              {p.name.slice(0, 1).toUpperCase()}
            </span>
          ))}
          {peers.length > shown.length && <span className="live-avatar more">+{peers.length - shown.length}</span>}
        </span>
      )}
      {state}
      {collab.error && (
        <span className="live-state err" title={collab.error}>
          !
        </span>
      )}
    </span>
  );
}
