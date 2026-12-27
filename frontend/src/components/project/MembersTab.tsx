'use client';
import { Link2, Trash2, UserPlus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useAction, useApp } from '@/lib/app-context';
import { ago, dateTime } from '@/lib/format';
import { Avatar, CopyButton, UserLink } from '../ui';

const ROLES = ['admin', 'editor', 'viewer', 'guest'];

export function MembersTab({ project }: { project: any }) {
  const { t, lang, user } = useApp();
  const act = useAction();
  const [data, setData] = useState<any>(null);
  const [invite, setInvite] = useState({ user: '', role: 'editor' });
  const [suggest, setSuggest] = useState<any[]>([]);
  const [link, setLink] = useState({ role: 'viewer', expiresInDays: 7 });
  const isAdmin = ['owner', 'admin'].includes(project.myRole);

  const load = useCallback(() => api.get(`/projects/${project.id}/members`).then(setData).catch(() => setData({ members: [], invitations: [], links: [] })), [project.id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (invite.user.length < 2) return setSuggest([]);
    const h = setTimeout(() => api.get(`/users/search?q=${encodeURIComponent(invite.user)}`).then(setSuggest).catch(() => undefined), 200);
    return () => clearTimeout(h);
  }, [invite.user]);

  if (!data) return <div className="center"><span className="spinner" /></div>;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  return (
    <div className="grid c3">
      <div className="card" style={{ gridColumn: 'span 2' }}>
        <div className="card-head"><h3>{t('Members')} <span className="badge">{data.members.length}</span></h3></div>
        <table className="table">
          <thead><tr><th>{t('User')}</th><th>{t('Role')}</th><th title={t('Notebook editing and kernel execution are controlled separately')}>{t('Can execute code')}</th><th>{t('Joined')}</th><th /></tr></thead>
          <tbody>
            {data.members.map((m: any) => (
              <tr key={m.id}>
                <td><div className="row"><Avatar name={m.user.username} avatar={m.user.avatar} /><div><UserLink user={m.user} /><div className="muted small">{m.user.displayName}</div></div></div></td>
                <td>
                  {isAdmin && m.role !== 'owner' ? (
                    <select className="sm" value={m.role} style={{ width: 120 }} onChange={async (e) => { if (await act(() => api.put(`/projects/${project.id}/members/${m.id}`, { role: e.target.value }))) load(); }}>
                      {ROLES.map((r) => <option key={r} value={r}>{t(r)}</option>)}
                    </select>
                  ) : <span className={`badge ${m.role === 'owner' ? 'accent' : ''}`}>{t(m.role)}</span>}
                </td>
                <td>
                  {['owner', 'admin', 'editor'].includes(m.role)
                    ? <input type="checkbox" checked={m.canExecute} disabled={!isAdmin || m.role === 'owner'} onChange={async (e) => { if (await act(() => api.put(`/projects/${project.id}/members/${m.id}`, { canExecute: e.target.checked }))) load(); }} />
                    : <span className="muted small">—</span>}
                </td>
                <td className="muted small">{ago(m.createdAt, lang)}</td>
                <td style={{ textAlign: 'right' }}>
                  {m.role !== 'owner' && (isAdmin || m.user.id === user?.id) && (
                    <button className="btn sm ghost danger" onClick={async () => { if (confirm(m.user.id === user?.id ? t('Leave this project?') : t('Remove {u} from the project?', { u: m.user.username })) && await act(() => api.del(`/projects/${project.id}/members/${m.id}`))) load(); }}>
                      {m.user.id === user?.id ? t('Leave') : <Trash2 size={13} />}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data.invitations.length > 0 && (
          <div className="card-body" style={{ borderTop: '1px solid var(--border)' }}>
            <h4>{t('Pending invitations')}</h4>
            {data.invitations.map((i: any) => (
              <div key={i.id} className="row small mb">
                <span className="grow">{i.user?.username} · {t(i.role)} · {ago(i.createdAt, lang)}</span>
                {isAdmin && <button className="btn sm ghost" onClick={async () => { if (await act(() => api.del(`/projects/${project.id}/invitations/${i.id}`))) load(); }}>{t('Revoke')}</button>}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="col">
        <div className="card">
          <div className="card-head"><h3><UserPlus size={14} /> {t('Invite people')}</h3></div>
          <div className="card-body">
            {isAdmin ? (
              <>
                <div className="field" style={{ position: 'relative' }}>
                  <label>{t('Username or email')}</label>
                  <input value={invite.user} onChange={(e) => setInvite({ ...invite, user: e.target.value })} />
                  {suggest.length > 0 && (
                    <div className="menu" style={{ left: 0, right: 0, top: '100%' }}>
                      {suggest.map((s) => <button key={s.id} onClick={() => { setInvite({ ...invite, user: s.username }); setSuggest([]); }}><Avatar name={s.username} avatar={s.avatar} /> {s.username} <span className="muted small">{s.displayName}</span></button>)}
                    </div>
                  )}
                </div>
                <div className="field">
                  <label>{t('Role')}</label>
                  <select value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value })}>{ROLES.map((r) => <option key={r} value={r}>{t(r)}</option>)}</select>
                  <div className="hint">{t('Admin: settings and members · Editor: change files · Viewer: read · Guest: limited read')}</div>
                </div>
                <button className="btn primary" disabled={!invite.user} onClick={async () => { if (await act(() => api.post(`/projects/${project.id}/invitations`, invite), t('Invitation sent'))) { setInvite({ ...invite, user: '' }); load(); } }}>{t('Send invitation')}</button>
              </>
            ) : <div className="muted small">{t('Only project admins can invite members.')}</div>}
          </div>
        </div>

        {isAdmin && (
          <div className="card">
            <div className="card-head"><h3><Link2 size={14} /> {t('Share links')}</h3></div>
            <div className="card-body">
              <p className="muted small">{t('Anyone with an account who opens the link joins the project with the chosen role.')}</p>
              <div className="row">
                <select value={link.role} onChange={(e) => setLink({ ...link, role: e.target.value })}>{['viewer', 'guest', 'editor'].map((r) => <option key={r} value={r}>{t(r)}</option>)}</select>
                <select value={link.expiresInDays} onChange={(e) => setLink({ ...link, expiresInDays: Number(e.target.value) })}>
                  <option value={1}>{t('1 day')}</option><option value={7}>{t('7 days')}</option><option value={30}>{t('30 days')}</option><option value={0}>{t('Never expires')}</option>
                </select>
              </div>
              <button className="btn mt-s" onClick={async () => { if (await act(() => api.post(`/projects/${project.id}/links`, link))) load(); }}>{t('Create link')}</button>
              {data.links.map((l: any) => (
                <div key={l.id} className="card card-body mt-s" style={{ padding: 8 }}>
                  <div className="row small"><span className="badge">{t(l.role)}</span><span className="muted grow">{l.expiresAt ? t('expires {d}', { d: dateTime(l.expiresAt, lang) }) : t('no expiry')}</span>
                    <CopyButton text={`${origin}/join/${l.token}`} small />
                    <button className="btn sm ghost icon danger" onClick={async () => { if (await act(() => api.del(`/projects/${project.id}/invitations/${l.id}`))) load(); }}><Trash2 size={12} /></button>
                  </div>
                  <code className="small ellipsis" style={{ display: 'block', marginTop: 4 }}>{origin}/join/{l.token}</code>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
