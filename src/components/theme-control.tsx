'use client';

import { Monitor, Moon, Sun } from 'lucide-react';
import type { JSX } from 'react';
import { useEffect, useState, useSyncExternalStore } from 'react';

type ThemePreference = 'system' | 'light' | 'dark';
const KEY = 'cloud-tg-theme';
const CHANGE_EVENT = 'cloud-tg-theme-change';

function readPreference(): ThemePreference {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  } catch {
    return 'system';
  }
}

function applyPreference(preference: ThemePreference): void {
  if (preference === 'system') {
    delete document.documentElement.dataset['theme'];
  } else {
    document.documentElement.dataset['theme'] = preference;
  }
  const dark =
    preference === 'dark' ||
    (preference === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', dark ? '#101827' : '#f7f9fc');
}

export function ThemeControl(): JSX.Element {
  const [unavailablePreference, setUnavailablePreference] = useState<ThemePreference | undefined>();
  const storedPreference = useSyncExternalStore<ThemePreference>(
    (notify) => {
      const onStorage = (event: StorageEvent): void => {
        if (event.key === KEY) {
          notify();
        }
      };
      window.addEventListener('storage', onStorage);
      window.addEventListener(CHANGE_EVENT, notify);
      return (): void => {
        window.removeEventListener('storage', onStorage);
        window.removeEventListener(CHANGE_EVENT, notify);
      };
    },
    readPreference,
    () => 'system',
  );
  const preference = unavailablePreference ?? storedPreference;

  useEffect(() => {
    // The inline head script already applied a stored choice before hydration.
    // Keep it while useSyncExternalStore switches from its server snapshot.
    if (unavailablePreference !== undefined || preference === readPreference()) {
      applyPreference(preference);
    }
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const followSystem = (): void => {
      if (preference === 'system' && readPreference() === 'system') {
        applyPreference('system');
      }
    };
    media.addEventListener('change', followSystem);
    return (): void => {
      media.removeEventListener('change', followSystem);
    };
  }, [preference, unavailablePreference]);

  function choose(next: ThemePreference): void {
    applyPreference(next);
    try {
      if (next === 'system') {
        localStorage.removeItem(KEY);
      } else {
        localStorage.setItem(KEY, next);
      }
    } catch {
      // The current tab still uses the chosen theme when storage is unavailable.
      setUnavailablePreference(next);
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }

  return (
    <div className="theme-control" role="group" aria-label="Тема оформления">
      {(
        [
          ['system', Monitor, 'Как в системе'],
          ['light', Sun, 'Светлая тема'],
          ['dark', Moon, 'Тёмная тема'],
        ] as const
      ).map(([value, Icon, label]) => (
        <button
          key={value}
          type="button"
          aria-label={label}
          aria-pressed={preference === value}
          title={label}
          className={preference === value ? 'theme-option active' : 'theme-option'}
          onClick={() => {
            choose(value);
          }}
        >
          <Icon size={16} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
