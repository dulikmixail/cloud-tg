import { ArrowLeft, Download, File, Film, ImageIcon } from 'lucide-react';
import Image from 'next/image';
import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';

import { formatBytes } from '@/components/format';
import { BackupError } from '@/domain/errors';
import type { FolderFile } from '@/domain/folder-manifest';
import type { BackupTransport, TransferProgress } from '@/domain/ports';
import type { FolderFilePreview } from '@/infrastructure/folder-preview';
import { loadFolderFilePreview, loadFolderThumbnail } from '@/infrastructure/folder-preview';

type PreviewKind = FolderFilePreview['kind'];
type ThumbnailLoader = (file: FolderFile, signal: AbortSignal) => Promise<Blob | undefined>;

export function createThumbnailLoader(transport: BackupTransport): ThumbnailLoader {
  // Queue visible thumbnails so a directory full of photos cannot start many downloads at once.
  let pending = Promise.resolve();
  const cache = new Map<string, Blob>();
  return (file, signal) => {
    const thumbnail = pending.then(async () => {
      const cached = cache.get(file.path);
      if (cached) {
        return cached;
      }
      const scope = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      const blob = await loadFolderThumbnail(file, transport, scope);
      if (blob && !scope.aborted) {
        cache.set(file.path, blob);
        const oldest = cache.keys().next();
        if (cache.size > 72 && !oldest.done) {
          cache.delete(oldest.value);
        }
      }
      return blob;
    });
    pending = thumbnail.then(
      () => undefined,
      () => undefined,
    );
    return thumbnail;
  };
}

export function FolderThumbnail({
  file,
  kind,
  load,
}: {
  readonly file: FolderFile;
  readonly kind: PreviewKind | undefined;
  readonly load: ThumbnailLoader;
}): JSX.Element {
  const container = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string>();
  const media = kind === 'image' || kind === 'video';
  useEffect(() => {
    const target = container.current;
    if (!target || !media) {
      return;
    }
    const controller = new AbortController();
    let url: string | undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        void load(file, controller.signal).then(
          (blob) => {
            if (blob && !controller.signal.aborted) {
              url = URL.createObjectURL(blob);
              setSrc(url);
            }
          },
          () => undefined,
        );
      }
    });
    observer.observe(target);
    return (): void => {
      controller.abort();
      observer.disconnect();
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [file, load, media]);

  const Icon = kind === 'video' ? Film : kind === 'image' ? ImageIcon : File;
  return (
    <span className="folder-thumbnail">
      {src ? (
        <>
          <Image src={src} alt="" fill unoptimized />
          {kind === 'video' && (
            <span className="folder-thumbnail-film">
              <Film size={15} aria-hidden="true" />
            </span>
          )}
        </>
      ) : (
        <span ref={container} className="folder-thumbnail-placeholder">
          <Icon size={32} strokeWidth={1.5} aria-hidden="true" />
        </span>
      )}
    </span>
  );
}

type PreviewState =
  | { readonly status: 'loading'; readonly progress?: TransferProgress }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'media'; readonly kind: 'image' | 'video'; readonly src: string }
  | { readonly status: 'text'; readonly text: string };

export function FolderPreview({
  file,
  transport,
  busy,
  onBack,
  onDownload,
}: {
  readonly file: FolderFile;
  readonly transport: BackupTransport;
  readonly busy: boolean;
  readonly onBack: () => void;
  readonly onDownload: (file: FolderFile) => void;
}): JSX.Element {
  const { name, size } = file.backup;
  const heading = useRef<HTMLHeadingElement>(null);
  const [state, setState] = useState<PreviewState>({ status: 'loading' });
  useEffect(() => {
    heading.current?.focus();
    const controller = new AbortController();
    let url: string | undefined;
    void loadFolderFilePreview(file, transport, controller.signal, (progress) => {
      if (!controller.signal.aborted) {
        setState({ status: 'loading', progress });
      }
    }).then(
      (preview) => {
        if (controller.signal.aborted) {
          return;
        }
        if (preview.kind === 'text') {
          setState({ status: 'text', text: preview.text });
        } else {
          url = URL.createObjectURL(preview.data);
          setState({ status: 'media', kind: preview.kind, src: url });
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({
            status: 'error',
            message:
              error instanceof BackupError
                ? error.message
                : 'Не удалось открыть предпросмотр. Можно скачать оригинал.',
          });
        }
      },
    );
    return (): void => {
      controller.abort();
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [file, transport]);

  return (
    <div className="folder-preview">
      <div className="folder-preview-toolbar">
        <button type="button" className="button button-secondary button-small" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" />К папке
        </button>
        <div className="folder-preview-title">
          <h2 ref={heading} tabIndex={-1}>
            {name}
          </h2>
          <span className="muted">{formatBytes(size)}</span>
        </div>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={busy}
          onClick={() => {
            onDownload(file);
          }}
        >
          <Download size={16} aria-hidden="true" />
          Скачать файл
        </button>
      </div>
      {state.status === 'loading' && (
        <div className="folder-browser-status" role="status">
          Готовим предпросмотр…
          {state.progress && (
            <progress
              max={state.progress.totalBytes || 1}
              value={state.progress.completedBytes}
              aria-label="Получаем файл для предпросмотра"
            />
          )}
        </div>
      )}
      {state.status === 'error' && (
        <p className="folder-browser-status" role="alert">
          {state.message}
        </p>
      )}
      {state.status === 'text' && <pre className="folder-preview-text">{state.text}</pre>}
      {state.status === 'media' && (
        <figure className="folder-preview-media">
          <div className="folder-preview-image">
            <Image
              src={state.src}
              alt={state.kind === 'video' ? `Кадр из видео ${name}` : name}
              fill
              unoptimized
              onError={() => {
                setState({ status: 'error', message: 'Браузер не смог открыть изображение.' });
              }}
            />
          </div>
          {state.kind === 'video' && <figcaption className="muted">Кадр из видео</figcaption>}
        </figure>
      )}
    </div>
  );
}
