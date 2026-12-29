import { Crown, Lock, Mic, MicOff, MonitorUp, Unlock, UserMinus, Video, VideoOff, X } from 'lucide-react';
import { getAvatarGradient, getInitials } from '../lib/mediaUtils';
import type { Participant } from '../types';

interface ParticipantsDrawerProps {
  open: boolean;
  onClose: () => void;
  participants: Participant[];
  selfParticipantId: string;
  isHost: boolean;
  roomLocked: boolean;
  watchPartyActive?: boolean;
  onToggleLock: () => void;
  onMuteParticipant: (id: string) => void;
  onRemoveParticipant: (id: string) => void;
}

export function ParticipantsDrawer({
  open,
  onClose,
  participants,
  selfParticipantId,
  isHost,
  roomLocked,
  watchPartyActive = false,
  onToggleLock,
  onMuteParticipant,
  onRemoveParticipant,
}: ParticipantsDrawerProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/50 backdrop-blur-[2px]">
      <div className="flex h-full w-full max-w-sm flex-col bg-[#0f1626] border-l border-slate-800 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-white">
              Participants ({participants.length})
            </h2>
            <p className="text-xs text-slate-400">
              {roomLocked ? 'Room is locked to new joins' : 'Password required to join'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800 hover:text-white transition cursor-pointer"
            aria-label="Close participants panel"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Host access control */}
        {isHost && (
          <div className="border-b border-slate-800 px-5 py-3">
            <button
              type="button"
              onClick={onToggleLock}
              className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-medium transition cursor-pointer border ${
                roomLocked
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                  : 'border-slate-700/80 bg-slate-800/50 text-slate-200 hover:bg-slate-800'
              }`}
            >
              <span className="flex items-center gap-2">
                {roomLocked ? <Lock className="h-4 w-4" /> : <Unlock className="h-4 w-4" />}
                <span>{roomLocked ? 'Room Locked' : 'Lock Room Access'}</span>
              </span>
              <span className="text-xs opacity-75">
                {roomLocked ? 'Tap to unlock' : 'Prevent new joins'}
              </span>
            </button>
          </div>
        )}

        {/* Participant list (includes yourself clearly labeled) */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2">
          {participants.map((p) => {
            const isSelf = p.id === selfParticipantId;
            return (
              <div
                key={p.id}
                className="flex items-center gap-3 rounded-xl border border-slate-800/80 bg-[#131c31] px-3 py-2.5"
              >
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${getAvatarGradient(
                    p.id
                  )} text-sm font-semibold text-white`}
                >
                  {getInitials(p.displayName)}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-white">
                      {p.displayName}
                      {isSelf ? ' (You)' : ''}
                    </span>
                    {p.isHost && (
                      <Crown className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                    )}
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-400">
                    {p.isScreenSharing && (
                      <span className="inline-flex items-center gap-1 text-indigo-300">
                        <MonitorUp className="h-3 w-3" />
                        Sharing
                      </span>
                    )}
                    {!p.connected && (
                      <span className="text-amber-300">Reconnecting&hellip;</span>
                    )}
                    {p.connected && !p.isScreenSharing && !watchPartyActive && (
                      <span>{p.isHost ? 'Host' : 'Member'}</span>
                    )}
                    {p.connected && watchPartyActive && (
                      <span
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          p.syncStatus === 'buffering'
                            ? 'bg-amber-500/20 text-amber-300'
                            : p.syncStatus === 'adjusting'
                            ? 'bg-indigo-500/20 text-indigo-300'
                            : p.syncStatus === 'no-source'
                            ? 'bg-rose-500/20 text-rose-300'
                            : 'bg-emerald-500/15 text-emerald-300'
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            p.syncStatus === 'buffering'
                              ? 'bg-amber-400 animate-pulse'
                              : p.syncStatus === 'adjusting'
                              ? 'bg-indigo-400'
                              : p.syncStatus === 'no-source'
                              ? 'bg-rose-400'
                              : 'bg-emerald-400'
                          }`}
                        />
                        {p.syncStatus === 'buffering'
                          ? 'Buffering'
                          : p.syncStatus === 'adjusting'
                          ? 'Syncing'
                          : p.isHost
                          ? 'Host · Live'
                          : 'Live · Synced'}
                      </span>
                    )}
                  </div>
                </div>

                {/* Media status icons */}
                <div className="flex items-center gap-1">
                  {isHost && !isSelf && p.micEnabled ? (
                    <button
                      type="button"
                      onClick={() => onMuteParticipant(p.id)}
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800 text-slate-200 hover:bg-amber-500/20 hover:text-amber-300 transition cursor-pointer"
                      title={`Mute ${p.displayName}`}
                    >
                      <Mic className="h-4 w-4" />
                    </button>
                  ) : (
                    <span
                      className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                        p.micEnabled ? 'text-slate-300' : 'text-rose-400 bg-rose-500/10'
                      }`}
                    >
                      {p.micEnabled ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
                    </span>
                  )}

                  <span
                    className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                      p.camEnabled ? 'text-slate-300' : 'text-slate-500'
                    }`}
                  >
                    {p.camEnabled ? <Video className="h-4 w-4" /> : <VideoOff className="h-4 w-4" />}
                  </span>

                  {isHost && !isSelf && (
                    <button
                      type="button"
                      onClick={() => onRemoveParticipant(p.id)}
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800 text-rose-400 hover:bg-rose-500/20 hover:text-rose-300 transition cursor-pointer"
                      title={`Remove ${p.displayName}`}
                    >
                      <UserMinus className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div className="border-t border-slate-800 px-5 py-3 text-[11px] text-slate-400">
          Host mute sends a mute request directly to the participant&rsquo;s device. No audio, video, or history is stored.
        </div>
      </div>
    </div>
  );
}
