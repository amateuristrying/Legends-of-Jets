import React, { useEffect, useRef, useState } from 'react';
import { DIFFICULTY_LABELS } from '../../shared/combat-rules.js';
import { CrewClient, type CrewLobby, type CrewProfile, type CrewRules } from '../engine/crew';
import { isPlaneUnlocked } from '../engine/storage';
import type { GameSettings, PilotLog } from '../engine/types';
import { maps, planes } from '../engine/world';

interface Props {
  crew: CrewClient;
  defaults: Pick<GameSettings, 'botDifficulty' | 'superpowers' | 'map'>;
  currentPlane: number;
  pilotLog: PilotLog;
  onChangePlane: (plane: number) => void;
  onActivateAudio: () => void;
  onClose: () => void;
}

export const CrewModal: React.FC<Props> = ({
  crew,
  defaults,
  currentPlane,
  pilotLog,
  onChangePlane,
  onActivateAudio,
  onClose,
}) => {
  const activeCrewPlane = isPlaneUnlocked(currentPlane, pilotLog) ? currentPlane : 0;
  const [available, setAvailable] = useState<boolean | null>(null);
  const [profile, setProfile] = useState<CrewProfile | null>(null);
  const [lobby, setLobby] = useState<CrewLobby | null>(crew.lobby);
  const [notice, setNotice] = useState<{ text: string; error: boolean }>({ text: '', error: false });
  const [busy, setBusy] = useState(false);
  const [rules, setRules] = useState<CrewRules>({
    seats: 2,
    mode: 'duel',
    seconds: 180,
    difficulty: defaults.botDifficulty === 'auto' ? 'veteran' : defaults.botDifficulty,
    superpowers: defaults.superpowers,
    map: defaults.map as CrewRules['map'],
    night: false,
  });
  const [selectedFriends, setSelectedFriends] = useState<string[]>([]);
  const [friendCode, setFriendCode] = useState('');

  const mountedRef = useRef(true);
  const refreshingRef = useRef(false);

  const refresh = async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    try {
      const home = await crew.home();
      if (!mountedRef.current) return;
      setAvailable(true);
      setProfile(home);
      setNotice((prev) => (prev.error ? { text: '', error: false } : prev));
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      const e = err as { status?: number; message?: string };
      if (e.status === 401) setProfile(null);
      else if (e.status === 503) setAvailable(false);
      else setNotice({ text: e.message || 'Crew unavailable.', error: true });
    } finally {
      refreshingRef.current = false;
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    if(location.protocol === 'file:') {
      setAvailable(false);
      return;
    }
    const prevLobby = crew.onLobby;
    const prevStatus = crew.onStatus;
    crew.onLobby = (l) => {
      setLobby(l);
      prevLobby?.(l);
    };
    crew.onStatus = (text, error) => {
      setNotice({ text, error: Boolean(error) });
      prevStatus?.(text, error);
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4000);
    return () => {
      mountedRef.current = false;
      clearInterval(timer);
      crew.onLobby = prevLobby;
      crew.onStatus = prevStatus;
    };
  }, []);

  const runAction = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setNotice({ text: '', error: false });
    try {
      await fn();
    } catch (err: unknown) {
      setNotice({ text: (err as Error).message || 'Action failed.', error: true });
    } finally {
      setBusy(false);
    }
  };

  const friends = profile?.connections.filter((c) => c.status === 'accepted') ?? [];
  const invites = profile?.connections.filter((c) => c.status === 'pending') ?? [];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <button className="close-btn" aria-label="Close dialog" onClick={onClose}>
          ×
        </button>

        {!lobby && available === false ? (
          <>
            <span className="eyebrow">CREW MULTIPLAYER</span>
            <h2>Online Play</h2>
            <p>
              Open the online build to get a temporary code and fly with friends. For offline
              dogfights, use <strong>Team Battle</strong> from the hangar.
            </p>
          </>
        ) : !lobby && !profile ? (
          <>
            <span className="eyebrow">CREW</span>
            <h2>Pilot Network</h2>
            <p>{notice.error ? 'Your code is not available yet.' : 'Getting your pilot code…'}</p>
            {notice.error && <button className="secondary" onClick={refresh}>Try Again</button>}
          </>
        ) : lobby ? (
          <>
            <span className="eyebrow">
              CREW LOBBY {crew.pingMs !== null ? `· PING ${crew.pingMs}ms` : ''}
            </span>
            <h2>{lobby.rules.mode === 'duel' ? 'Deathmatch' : 'Crew vs Bots'}</h2>
            <p>
              {lobby.rules.seats} Players · {lobby.rules.seconds / 60} min ·{' '}
              {maps[lobby.rules.map].name}
              {lobby.rules.superpowers && ' · Superpowers on'}
              {lobby.rules.mode === 'bots' ? ` · ${DIFFICULTY_LABELS[lobby.rules.difficulty]}` : ''}
            </p>
            <div className="row">
              <label>In-Lobby Aircraft</label>
              <div className="segmented">
                {planes.map((p) => {
                  const unlocked = isPlaneUnlocked(p.id, pilotLog);
                  return (
                    <button
                      key={p.id}
                      disabled={!unlocked}
                      title={unlocked ? p.role : `Locked: ${p.unlockRequirement?.label}`}
                      className={activeCrewPlane === p.id ? 'active' : ''}
                      onClick={() => {
                        if (!unlocked) return;
                        onChangePlane(p.id);
                        runAction(() => crew.switchPlaneInLobby(p.id));
                      }}
                    >
                      {p.name}
                    </button>
                  );
                })}
              </div>
            </div>
            <ul className="crew-list">
              {lobby.members.map((m) => (
                <li key={m.id}>
                  <strong>
                    {m.name}
                    {m.id === lobby.host ? ' · Host' : ''} ({planes[m.plane]?.name ?? 'F-5'})
                  </strong>
                  <span style={{ color: m.online ? '#a7f0ba' : '#b7c9cf' }}>
                    {m.online ? 'Ready' : 'Waiting…'}
                  </span>
                </li>
              ))}
            </ul>
            <div className="btn-row">
              {lobby.host === crew.id && lobby.phase !== 'playing' && (
                <button
                  className="primary"
                  disabled={!lobby.members.every((m) => m.online)}
                  onClick={() => {
                    onActivateAudio();
                    crew.startMatch();
                  }}
                >
                  {lobby.phase === 'finished' ? 'Start Rematch' : 'Start Match'}
                </button>
              )}
              <button
                className="secondary"
                onClick={() => {
                  crew.disconnect();
                  setLobby(null);
                  void refresh();
                }}
              >
                Back to Crew
              </button>
              {lobby.host === crew.id && (
                <button
                  className="secondary"
                  onClick={() => runAction(async () => { await crew.closeRoom(); setLobby(null); await refresh(); })}
                >
                  Close Lobby
                </button>
              )}
            </div>
          </>
        ) : profile && (
          <>
            <span className="eyebrow">SQUADRON · PILOT CODE {profile.me.code}</span>
            <h2>{profile.me.name}</h2>
            <p>Share this code with a friend and keep this tab open. Reloading gives you a new callsign and code.</p>
            <div className="btn-row" style={{ marginBottom: 14 }}>
              <button
                className="secondary"
                onClick={() => {
                  const code = profile.me.code;
                  if (!navigator.clipboard) {
                    setNotice({ text: `Share this code: ${code}`, error: false });
                    return;
                  }
                  void navigator.clipboard.writeText(code)
                    .then(() => setNotice({ text: 'Pilot code copied.', error: false }))
                    .catch(() => setNotice({ text: `Share this code: ${code}`, error: false }));
                }}
              >
                Copy Code ({profile.me.code})
              </button>
            </div>

            <form
              className="crew-invite"
              style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 14 }}
              onSubmit={(e) => {
                e.preventDefault();
                runAction(async () => {
                  const res = await crew.invite(friendCode);
                  setFriendCode('');
                  setNotice({ text: res.message, error: false });
                  await refresh();
                });
              }}
            >
              <input
                value={friendCode}
                onChange={(e) => setFriendCode(e.target.value)}
                aria-label="Friend’s six-digit code"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                placeholder="6-digit friend code"
                required
              />
              <button className="primary" style={{ margin: 0 }} type="submit" disabled={busy}>
                Send Invite
              </button>
            </form>

            {invites.length > 0 && (
              <>
                <h3>Pending Requests</h3>
                <ul className="crew-list">
                  {invites.map((other) => (
                    <li key={other.id}>
                      <strong>{other.name}</strong>
                      {other.invited === profile.me.id ? (
                        <span>Sent</span>
                      ) : (
                        <div className="btn-row" style={{ margin: 0 }}>
                          <button
                            className="secondary"
                            onClick={() => runAction(async () => { await crew.respondFriend(other.id, true); await refresh(); })}
                          >
                            Accept
                          </button>
                          <button
                            className="secondary"
                            onClick={() => runAction(async () => { await crew.respondFriend(other.id, false); await refresh(); })}
                          >
                            Decline
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}

            {profile.rooms.length > 0 && (
              <>
                <h3>Active Lobbies</h3>
                <ul className="crew-list">
                  {profile.rooms.map((room) => (
                    <li key={room.id}>
                      <strong>
                        {room.rules.superpowers && 'Superpowers · '}{room.members[0]?.name} · {room.rules.mode === 'duel' ? 'Deathmatch' : 'vs Bots'}
                      </strong>
                      <button
                        className="primary"
                        style={{ margin: 0, padding: '6px 14px' }}
                        onClick={() =>
                          runAction(async () => {
                            onActivateAudio();
                            if (room.state === 'invited') await crew.respondRoom(room.id, true);
                            await crew.connect(room.id, activeCrewPlane);
                          })
                        }
                      >
                        {room.state === 'invited' ? 'Join' : 'Open'}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}

            <h3>Create Match</h3>
            <div className="crew-rules">
              <label>
                Players
                <select
                  value={rules.seats}
                  onChange={(e) => {
                    const nextSeats = Number(e.target.value) as 2 | 4;
                    setRules({ ...rules, seats: nextSeats });
                    setSelectedFriends((prev) => prev.slice(0, nextSeats - 1));
                  }}
                >
                  <option value={2}>2 Players</option>
                  <option value={4}>4 Players</option>
                </select>
              </label>
              <label>
                Mode
                <select
                  value={rules.mode}
                  onChange={(e) => setRules({ ...rules, mode: e.target.value as 'duel' | 'bots' })}
                >
                  <option value="duel">Deathmatch</option>
                  <option value="bots">Crew vs Bots</option>
                </select>
              </label>
              <label>
                Map
                <select
                  value={rules.map}
                  onChange={(e) => setRules({ ...rules, map: Number(e.target.value) as CrewRules['map'] })}
                >
                  {maps.map(map => <option key={map.id} value={map.id}>{map.name}</option>)}
                </select>
              </label>
              {rules.mode === 'bots' && (
                <label>
                  Bot difficulty
                  <select
                    value={rules.difficulty}
                    onChange={(e) => setRules({ ...rules, difficulty: e.target.value as CrewRules['difficulty'] })}
                  >
                    {Object.entries(DIFFICULTY_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Superpowers
                <select value={rules.superpowers ? 'on' : 'off'}
                  onChange={e => setRules({ ...rules, superpowers: e.target.value === 'on' })}>
                  <option value="off">Off</option>
                  <option value="on">On</option>
                </select>
              </label>
              <label>
                Length
                <select
                  value={rules.seconds}
                  onChange={(e) => setRules({ ...rules, seconds: Number(e.target.value) as 180 | 300 })}
                >
                  <option value={180}>3 min</option>
                  <option value={300}>5 min</option>
                </select>
              </label>
            </div>

            {friends.length > 0 ? (
              <ul className="crew-list">
                {friends.map((f) => (
                  <li key={f.id}>
                    <label style={{ display: 'flex', gap: 10, alignItems: 'center', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={selectedFriends.includes(f.id)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedFriends((prev) => [...prev.slice(0, rules.seats - 2), f.id]);
                          } else {
                            setSelectedFriends((prev) => prev.filter((x) => x !== f.id));
                          }
                        }}
                      />
                      <strong>{f.name}</strong>
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <p>Accepted crewmates will appear here.</p>
            )}

            <button
              className="primary"
              disabled={selectedFriends.length !== rules.seats - 1 || busy}
              onClick={() =>
                runAction(async () => {
                  onActivateAudio();
                  const { room } = await crew.createRoom(selectedFriends, rules);
                  await crew.connect(room.id, activeCrewPlane);
                })
              }
            >
              Create Lobby &amp; Invite
            </button>
          </>
        )}

        {notice.text && (
          <p role="status" style={{ color: notice.error ? '#ffb4a8' : '#bdeadf', marginTop: 14 }}>{notice.text}</p>
        )}
      </div>
    </div>
  );
};
