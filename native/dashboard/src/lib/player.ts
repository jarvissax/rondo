// The Rondo's player from the page: play/pause (answered at once on the page), previous, next, seek,
// volume. Its answer is the player's new state.
import { post, isPairing, reason } from './api';
import { t } from './i18n';
import { poll, position, setPlayer, status, type Player } from './state';
import { toast } from '../ui/toast';

export async function playerAction(action: string, extra: Record<string, unknown> = {}): Promise<boolean> {
  const p = status()?.player;
  if (!p) return false;
  if (action === 'toggle') setPlayer({ ...p, positionMs: position(), playing: !p.playing });  // answer the tap at once
  try {
    setPlayer(await post<Player>('/api/player', { action, ...extra }));
    return true;
  } catch (e) {
    if (!isPairing(e)) toast(t('overview.couldntControl', { reason: reason(e) }), 'err');
    void poll();
    return false;
  }
}

// an audiobook's player shows its chapter, in listening time at its speed (as the Rondo does)
export const bookPos = (p: Player, pos: number) => (p.book ? Math.max(0, pos - p.book.chapterStartMs) * 100 / (p.speed || 100) : pos);
export const bookLen = (p: Player) => (p.book ? Math.max(0, p.book.chapterEndMs - p.book.chapterStartMs) * 100 / (p.speed || 100) : p.durationMs || 0);
