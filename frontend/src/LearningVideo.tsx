import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { api } from './academicShared';

export function youtubeId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    const parts = parsed.pathname.split('/').filter(Boolean);
    const id =
      host === 'youtu.be'
        ? parts[0]
        : [
              'youtube.com',
              'www.youtube.com',
              'm.youtube.com',
              'www.youtube-nocookie.com',
              'youtube-nocookie.com',
            ].includes(host)
          ? parsed.pathname === '/watch'
            ? parsed.searchParams.get('v')
            : ['embed', 'shorts', 'live'].includes(parts[0])
              ? parts[1]
              : null
          : null;
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function timestamp(seconds: number): string {
  const n = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(n / 3600);
  const mins = Math.floor(n / 60) % 60;
  const secs = n % 60;
  return (
    (hours ? `${hours}:${String(mins).padStart(2, '0')}` : String(mins)) +
    ':' +
    String(secs).padStart(2, '0')
  );
}

export function parseTimestamp(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+(?::\d{1,2}){0,2}$/.test(trimmed)) return null;
  const parts = trimmed.split(':').map(Number);
  if (parts.slice(1).some((n) => n >= 60)) return null;
  const total = parts.reduce((acc, part) => acc * 60 + part, 0);
  return Number.isSafeInteger(total) && total <= 604800 ? total : null;
}

export function watchUrl(id: string, seconds: number): string {
  return `https://www.youtube.com/watch?v=${id}${seconds > 0 ? `&t=${Math.floor(seconds)}s` : ''}`;
}

type YTPlayer = {
  getCurrentTime: () => number;
  getPlayerState: () => number;
  seekTo?: (seconds: number, allowSeekAhead?: boolean) => void;
  playVideo?: () => void;
  destroy: () => void;
};

type YTPlayerOptions = {
  events: {
    onReady: () => void;
    onStateChange: (event: { data: number }) => void;
    onError: () => void;
  };
};

type YTApi = {
  Player: new (element: HTMLIFrameElement, options: YTPlayerOptions) => YTPlayer;
};

type YTWindow = Window & {
  YT?: YTApi;
  onYouTubeIframeAPIReady?: () => void;
};

let ytApiPromise: Promise<YTApi> | null = null;

function loadYouTubeApi(): Promise<YTApi> {
  const win = window as YTWindow;
  if (win.YT?.Player) return Promise.resolve(win.YT);
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<YTApi>((resolve, reject) => {
    const previous = win.onYouTubeIframeAPIReady;
    const timer = window.setTimeout(() => reject(new Error('YouTube player did not load')), 15000);
    win.onYouTubeIframeAPIReady = () => {
      try {
        previous?.();
      } finally {
        window.clearTimeout(timer);
        if (win.YT?.Player) resolve(win.YT);
        else reject(new Error('YouTube player unavailable'));
      }
    };
    let script = document.querySelector<HTMLScriptElement>('script[data-learning-youtube]');
    if (!script) {
      script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.dataset.learningYoutube = 'true';
      document.head.appendChild(script);
    }
    script.addEventListener(
      'error',
      () => {
        window.clearTimeout(timer);
        reject(new Error('YouTube player unavailable'));
      },
      { once: true },
    );
  }).catch((err) => {
    ytApiPromise = null;
    document.querySelector('script[data-learning-youtube]')?.remove();
    throw err;
  });

  return ytApiPromise;
}

export type LearningVideoStatusInfo = {
  watching: boolean;
  savedSeconds: number;
  status: string;
  error: string;
};

export type LearningVideoHandle = {
  getCurrentSeconds: () => number;
  seekTo: (seconds: number) => void;
  setManualSeconds: (seconds: number) => void;
  openPlayer: () => void;
  closePlayer: () => void;
};

export type LearningVideoProps = {
  taskId: number;
  url: string;
  seconds: number;
  autoStart?: boolean;
  onSaved: (seconds: number) => void;
  onTimeUpdate?: (seconds: number) => void;
  onStatusChange?: (info: LearningVideoStatusInfo) => void;
};

const LearningVideo = forwardRef<LearningVideoHandle, LearningVideoProps>(function LearningVideo(
  { taskId, url, seconds, autoStart = false, onSaved, onTimeUpdate, onStatusChange },
  ref,
) {
  const videoId = youtubeId(url);
  const [watching, setWatching] = useState(() => Boolean(autoStart));
  const [savedSeconds, setSavedSeconds] = useState(seconds);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const hostRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayer | null>(null);
  const playerReadyRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(null);
  const lastSavedRef = useRef(seconds);
  const liveSecondsRef = useRef(seconds);

  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const onTimeUpdateRef = useRef(onTimeUpdate);
  onTimeUpdateRef.current = onTimeUpdate;
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  // Serialize playback saves so older interval ticks never overwrite newer bookmarks.
  const pendingSaveRef = useRef<Promise<void>>(Promise.resolve());
  const queuedSecondsRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (autoStart) {
      setWatching(true);
    }
  }, [autoStart]);

  useEffect(() => {
    onStatusChangeRef.current?.({ watching, savedSeconds, status, error });
  }, [watching, savedSeconds, status, error]);

  useEffect(() => {
    if (seconds !== lastSavedRef.current && !watching) {
      lastSavedRef.current = seconds;
      liveSecondsRef.current = seconds;
      setSavedSeconds(seconds);
      onTimeUpdateRef.current?.(seconds);
    }
  }, [seconds, watching]);

  const savePosition = useCallback(
    (value: number, force = false) => {
      const clamped = Math.floor(value);
      if (!Number.isFinite(clamped) || clamped < 0 || clamped > 604800) return;
      if (clamped === queuedSecondsRef.current || (!force && Math.abs(clamped - lastSavedRef.current) < 1)) {
        return;
      }
      queuedSecondsRef.current = clamped;
      pendingSaveRef.current = pendingSaveRef.current
        .catch(() => {})
        .then(async () => {
          try {
            await api(`/learning/tasks/${taskId}/playback`, 'PUT', { seconds: clamped, url });
            lastSavedRef.current = clamped;
            if (mountedRef.current) {
              setSavedSeconds(clamped);
              setStatus(`Autosaved ${timestamp(clamped)}`);
              setError('');
              onSavedRef.current(clamped);
            }
          } catch {
            if (mountedRef.current) {
              setError('Could not save playback position. Retry or set timestamp manually.');
              setStatus('');
            }
          } finally {
            if (queuedSecondsRef.current === clamped) {
              queuedSecondsRef.current = null;
            }
          }
        });
    },
    [taskId, url],
  );

  useImperativeHandle(
    ref,
    () => ({
      getCurrentSeconds: () => {
        if (watching && playerReadyRef.current && playerRef.current) {
          try {
            const current = Math.max(0, Math.floor(playerRef.current.getCurrentTime()));
            if (Number.isFinite(current)) {
              liveSecondsRef.current = current;
              return current;
            }
          } catch {
            // Fall back to last known live/saved timestamp.
          }
        }
        return liveSecondsRef.current;
      },
      seekTo: (targetSeconds: number) => {
        const clamped = Math.max(0, Math.min(604800, Math.floor(targetSeconds)));
        liveSecondsRef.current = clamped;
        lastSavedRef.current = clamped;
        setSavedSeconds(clamped);
        setError('');
        onTimeUpdateRef.current?.(clamped);
        savePosition(clamped, true);

        if (!watching) {
          pendingSeekRef.current = clamped;
          setStatus(`Jumping to ${timestamp(clamped)}…`);
          setWatching(true);
          return;
        }
        if (playerReadyRef.current && playerRef.current?.seekTo) {
          try {
            playerRef.current.seekTo(clamped, true);
            playerRef.current.playVideo?.();
            setStatus(`Jumped to ${timestamp(clamped)}`);
          } catch {
            pendingSeekRef.current = clamped;
          }
        } else {
          pendingSeekRef.current = clamped;
          setStatus(`Jumping to ${timestamp(clamped)}…`);
        }
      },
      setManualSeconds: (targetSeconds: number) => {
        const clamped = Math.max(0, Math.min(604800, Math.floor(targetSeconds)));
        if (watching) setWatching(false);
        pendingSeekRef.current = null;
        liveSecondsRef.current = clamped;
        onTimeUpdateRef.current?.(clamped);
        savePosition(clamped, true);
      },
      openPlayer: () => setWatching(true),
      closePlayer: () => setWatching(false),
    }),
    [watching, savePosition],
  );

  useEffect(() => {
    if (!watching || !videoId || !hostRef.current) return;
    let active = true;
    let started = false;
    playerReadyRef.current = false;
    playerRef.current = null;

    const container = hostRef.current;
    const startAt = pendingSeekRef.current ?? lastSavedRef.current;
    const iframe = document.createElement('iframe');
    const params = new URLSearchParams({
      enablejsapi: '1',
      origin: window.location.origin,
      playsinline: '1',
      start: String(startAt),
    });
    iframe.src = `https://www.youtube.com/embed/${videoId}?${params.toString()}`;
    iframe.title = 'YouTube learning video';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.allow =
      'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen';
    iframe.allowFullscreen = true;
    container.replaceChildren(iframe);

    const capturePosition = (force = false) => {
      if (!playerReadyRef.current || !started || !playerRef.current) return;
      try {
        const nowSec = Math.max(0, Math.floor(playerRef.current.getCurrentTime()));
        if (Number.isFinite(nowSec)) {
          liveSecondsRef.current = nowSec;
          onTimeUpdateRef.current?.(nowSec);
          savePosition(nowSec, force);
        }
      } catch {
        // Ignore transient YouTube API read failures.
      }
    };

    loadYouTubeApi()
      .then((yt) => {
        if (!active) return;
        const player = new yt.Player(iframe, {
          events: {
            onReady: () => {
              if (!active) return;
              playerReadyRef.current = true;
              if (pendingSeekRef.current !== null && player.seekTo) {
                const target = pendingSeekRef.current;
                pendingSeekRef.current = null;
                try {
                  player.seekTo(target, true);
                  setStatus(`Jumped to ${timestamp(target)}`);
                } catch {
                  setStatus(
                    lastSavedRef.current > 0
                      ? `Autosaved ${timestamp(lastSavedRef.current)}`
                      : 'Autosave ready',
                  );
                }
              } else {
                setStatus(
                  lastSavedRef.current > 0
                    ? `Autosaved ${timestamp(lastSavedRef.current)}`
                    : 'Autosave ready',
                );
              }
            },
            onStateChange: (event) => {
              if (!active) return;
              if (event.data === 1) {
                started = true;
                setStatus('Watching · autosave on');
              } else if (event.data === 2 || event.data === 0) {
                capturePosition(true);
              }
            },
            onError: () => {
              if (active) {
                setError('This video could not be embedded. Open it on YouTube from the ⋯ menu.');
              }
            },
          },
        });
        playerRef.current = player;
      })
      .catch(() => {
        if (active) {
          setError('The embedded player is unavailable. Open on YouTube or set a timestamp from ⋯.');
        }
      });

    // Update live clock every 1s while playing so "+ Note at <mm:ss>" stays fresh.
    const liveClockTimer = window.setInterval(() => {
      if (!playerReadyRef.current || !playerRef.current) return;
      try {
        const state = playerRef.current.getPlayerState();
        if (state === 1 || state === 2) {
          const sec = Math.max(0, Math.floor(playerRef.current.getCurrentTime()));
          if (Number.isFinite(sec) && sec !== liveSecondsRef.current) {
            liveSecondsRef.current = sec;
            onTimeUpdateRef.current?.(sec);
          }
        }
      } catch {
        // Ignore polling errors while player initializes.
      }
    }, 1000);

    const autosaveTimer = window.setInterval(() => {
      if (playerRef.current?.getPlayerState() === 1) {
        capturePosition(false);
      }
    }, 10000);

    const handleLeave = () => capturePosition(true);
    const handleVisibility = () => {
      if (document.hidden) handleLeave();
    };
    window.addEventListener('pagehide', handleLeave);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      active = false;
      capturePosition(true);
      playerReadyRef.current = false;
      window.clearInterval(liveClockTimer);
      window.clearInterval(autosaveTimer);
      window.removeEventListener('pagehide', handleLeave);
      document.removeEventListener('visibilitychange', handleVisibility);
      try {
        playerRef.current?.destroy();
      } catch {
        // Ignore destroy errors during unmount.
      }
      playerRef.current = null;
      container.replaceChildren();
    };
  }, [watching, videoId, taskId, url, savePosition]);

  if (!videoId) return null;

  return (
    <div className="learning-video-frameless">
      {!watching ? (
        <div className="learning-video-cover">
          <div className="learning-video-cover-copy">
            <button type="button" onClick={() => setWatching(true)}>
              {savedSeconds > 0 ? `Resume video at ${timestamp(savedSeconds)}` : 'Watch here'} →
            </button>
            <p className="muted">
              Playback bookmarks stay locally in Personal OS.
            </p>
          </div>
        </div>
      ) : (
        <div className="learning-player" ref={hostRef} data-testid="learning-video-player" />
      )}

      {error && (
        <p className="error learning-video-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
});

export default LearningVideo;
