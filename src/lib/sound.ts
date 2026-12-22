/**
 * Tiny module-level sound-mute store shared by the intro player and the
 * persistent background MusicPlayer, so one "sound off" control mutes the
 * whole site consistently and the preference survives the intro unmount.
 */
type Listener = (muted: boolean) => void;

let muted = false;
const listeners = new Set<Listener>();

export function isSoundMuted(): boolean {
  return muted;
}

export function setSoundMuted(next: boolean): void {
  if (muted === next) return;
  muted = next;
  listeners.forEach((listener) => {
    try {
      listener(muted);
    } catch {
      /* keep notifying the rest even if one subscriber throws */
    }
  });
}

export function toggleSoundMuted(): void {
  setSoundMuted(!muted);
}

export function subscribeSoundMuted(listener: Listener): () => void {
  listeners.add(listener);
  listener(muted);
  return () => {
    listeners.delete(listener);
  };
}
