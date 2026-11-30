import { ArrowLeft, Download, File, Film, ImageIcon } from 'lucide-react';
import Image from 'next/image';
import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';

import { BackupError } from '@/domain/errors';
import type { CatalogEntry } from '@/domain/manifest';
import type { BackupTransport, TransferProgress } from '@/domain/ports';
import type { LoadedFilePreview, PreviewFile } from '@/infrastructure/file-preview';
import { loadFilePreview, loadFileThumbnail, previewEntry } from '@/infrastructure/file-preview';

import { formatBytes } from './format';

type PreviewKind = LoadedFilePreview['kind'];
export type ThumbnailLoader = (file: PreviewFile, signal: AbortSignal) => Promise<Blob | undefined>;

export function createThumbnailLoader(transport: BackupTransport): ThumbnailLoader {
  // Queue visible thumbnails so browsing a list of media starts one download at a time.
  let pending = Promise.resolve();
  const cache = new Map<number, Blob>();
  return (file, signal) => {
    const thumbnail = pending.then(async () => {
      if (signal.aborted) {
        return undefined;
      }
      const { messageId } = previewEntry(file);
      const cached = cache.get(messageId);
      if (cached) {
        return cached;
      }
      const scope = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      const blob = await loadFileThumbnail(file, transport, scope);
      if (blob && !scope.aborted) {
        cache.set(messageId, blob);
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

export function FileThumbnail({
  file,
  kind,
  load,
}: {
  readonly file: PreviewFile;
  readonly kind: PreviewKind | undefined;
  readonly load: ThumbnailLoader;
}): JSX.Element {
  const container = useRef<HTMLSpanElement>(null);
  const [thumbnail, setThumbnail] = useState<{
    readonly file: PreviewFile;
    readonly load: ThumbnailLoader;
    readonly src: string;
  }>();
  const media = kind === 'image' || kind === 'video';
  const src =
    media && thumbnail?.file === file && thumbnail.load === load ? thumbnail.src : undefined;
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
              setThumbnail({ file, load, src: url });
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
    <span className="file-thumbnail" ref={container}>
      {src ? (
        <>
          <Image src={src} alt="" fill unoptimized />
          {kind === 'video' && (
            <span className="file-thumbnail-film">
              <Film size={15} aria-hidden="true" />
            </span>
          )}
        </>
      ) : (
        <span className="file-thumbnail-placeholder">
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

export function FilePreview({
  file,
  transport,
  busy,
  backLabel,
  onBack,
  onDownload,
}: {
  readonly file: PreviewFile;
  readonly transport: BackupTransport;
  readonly busy: boolean;
  readonly backLabel: string;
  readonly onBack: () => void;
  readonly onDownload: () => void;
}): JSX.Element {
  const { name, size } = previewEntry(file);
  const heading = useRef<HTMLHeadingElement>(null);
  const [state, setState] = useState<PreviewState>({ status: 'loading' });
  useEffect(() => {
    heading.current?.focus();
    const controller = new AbortController();
    let url: string | undefined;
    void loadFilePreview(file, transport, controller.signal, (progress) => {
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
    <div className="file-preview">
      <div className="file-preview-toolbar">
        <button type="button" className="button button-secondary button-small" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" />
          {backLabel}
        </button>
        <div className="file-preview-title">
          <h2 ref={heading} tabIndex={-1}>
            {name}
          </h2>
          <span className="muted">{formatBytes(size)}</span>
        </div>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={busy}
          onClick={onDownload}
        >
          <Download size={16} aria-hidden="true" />
          Скачать файл
        </button>
      </div>
      {state.status === 'loading' && (
        <div className="file-preview-status" role="status">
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
        <p className="file-preview-status" role="alert">
          {state.message}
        </p>
      )}
      {state.status === 'text' && <pre className="file-preview-text">{state.text}</pre>}
      {state.status === 'media' && (
        <figure className="file-preview-media">
          <div className="file-preview-image">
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

export function FilePreviewDialog({
  file,
  transport,
  busy,
  onClose,
  onDownload,
}: {
  readonly file: CatalogEntry;
  readonly transport: BackupTransport;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onDownload: () => void;
}): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return (): void => {
      element?.close();
    };
  }, []);

  function close(): void {
    dialog.current?.close();
    onClose();
  }

  return (
    <dialog
      ref={dialog}
      className="file-preview-dialog"
      aria-label={file.name}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <FilePreview
        file={file}
        transport={transport}
        busy={busy}
        backLabel="К списку"
        onBack={close}
        onDownload={() => {
          close();
          onDownload();
        }}
      />
    </dialog>
  );
}
