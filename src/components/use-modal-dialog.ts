'use client';

import type { RefObject, SyntheticEvent } from 'react';
import { useLayoutEffect, useRef } from 'react';

export function useModalDialog(onDismiss: () => void): {
  readonly ref: RefObject<HTMLDialogElement | null>;
  readonly onCancel: (event: SyntheticEvent<HTMLDialogElement>) => void;
} {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return (): void => {
      // Close while still attached so the browser restores focus to the opener.
      dialog?.close();
    };
  }, []);

  return {
    ref,
    onCancel(event): void {
      event.preventDefault();
      onDismiss();
    },
  };
}
