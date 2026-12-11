import { expect, test } from '@playwright/test';

test('shows browser capabilities before connecting or transferring', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  });
  await page.goto('/');
  const readiness = page.getByRole('region', { name: 'Возможности браузера' });
  await expect(readiness).toContainText('HTTPS или localhost: готово');
  await expect(readiness).toContainText('Web Crypto: готово');
  await expect(readiness).toContainText('Web Locks: готово');
  await expect(readiness).toContainText('IndexedDB: чтение и запись: готово');
  await expect(readiness).toContainText('Сохранение на диск: через память, до 128 МиБ');

  await page.getByRole('button', { name: 'Попробовать демо' }).click();
  await expect(readiness).toContainText('Сохранение на диск: через память, до 128 МиБ');
});

test('reports an IndexedDB write failure before connecting', async ({ page }) => {
  await page.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB);
    Object.defineProperty(indexedDB, 'open', {
      configurable: true,
      value(name: string, version?: number) {
        if (name.startsWith('cloud-tg-browser-check-')) {
          throw new Error('storage unavailable');
        }
        return open(name, version);
      },
    });
  });
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Возможности браузера' })).toContainText(
    'IndexedDB: чтение и запись: недоступно',
  );
});

test('follows the system theme and persists a manual choice', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  const root = page.locator('html');
  const system = page.getByRole('button', { name: 'Как в системе' });
  const light = page.getByRole('button', { name: 'Светлая тема' });
  const dark = page.getByRole('button', { name: 'Тёмная тема' });
  await expect(system).toHaveAttribute('aria-pressed', 'true');
  await expect(root).toHaveCSS('background-color', 'rgb(16, 24, 39)');
  await page.screenshot({ path: testInfo.outputPath('welcome-dark.png') });

  await light.click();
  await expect(root).toHaveCSS('background-color', 'rgb(247, 249, 252)');
  await expect(light).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(light).toHaveAttribute('aria-pressed', 'true');
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expect(root).toHaveCSS('background-color', 'rgb(247, 249, 252)');

  await dark.click();
  await expect(root).toHaveCSS('background-color', 'rgb(16, 24, 39)');
  await page.reload();
  await expect(dark).toHaveAttribute('aria-pressed', 'true');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveCSS('background-color', 'rgb(16, 24, 39)');
  await page.getByRole('button', { name: 'Попробовать демо' }).click();
  await expect(page.getByRole('table')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('workspace-dark.png') });
  await page.getByRole('button', { name: 'Удалить Начните здесь.md' }).click();
  await page.getByRole('dialog').screenshot({ path: testInfo.outputPath('delete-dark.png') });
  await page.getByRole('dialog').getByRole('button', { name: 'Отмена' }).click();

  await system.click();
  await expect(root).not.toHaveAttribute('data-theme');
  await expect(root).toHaveCSS('background-color', 'rgb(247, 249, 252)');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveCSS('background-color', 'rgb(16, 24, 39)');
  expect(await page.evaluate(() => localStorage.getItem('cloud-tg-theme'))).toBeNull();
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('opens without an account and supports keyboard-friendly authentication', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Мой диск.' })).toBeVisible();
  const connect = page.getByRole('button', { name: 'Подключить Telegram' }).last();
  await connect.focus();
  await connect.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('API ID', { exact: true }).fill('12345');
  await dialog.getByLabel('API Hash', { exact: true }).fill('x'.repeat(32));
  await dialog.getByRole('button', { name: 'Продолжить' }).click();
  await expect(dialog.getByRole('alert')).toContainText('32 шестнадцатеричных');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(connect).toBeFocused();
  expect(errors).toEqual([]);
});

test('uploads multiple parts, searches and restores exactly the original bytes', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
  });
  // Force the bounded Blob fallback so the test can inspect the resulting download.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Попробовать демо' }).click();
  await expect(page.getByRole('table')).toBeVisible();
  const original = Buffer.alloc(2 * 1024 * 1024 + 117);
  for (let index = 0; index < original.length; index += 1) {
    original[index] = index % 251;
  }
  await page.getByLabel('Файлы для резервного копирования').setInputFiles({
    name: 'round-trip.bin',
    mimeType: 'application/octet-stream',
    buffer: original,
  });
  const row = page.getByRole('row').filter({ hasText: 'round-trip.bin' });
  await expect(row).toContainText('3 частей');
  await expect(page.getByRole('status').filter({ hasText: 'Копии готовы' })).toBeVisible();
  await page.getByLabel('Поиск файлов', { exact: true }).fill('round-trip');
  await expect(page.getByRole('row')).toHaveCount(2);
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Восстановить round-trip.bin', exact: true }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe('round-trip.bin');
  const readable = await file.createReadStream();
  const received: Buffer[] = [];
  for await (const chunk of readable) {
    const bytes: unknown = chunk;
    if (!(bytes instanceof Uint8Array)) {
      throw new Error('Unexpected download bytes');
    }
    received.push(Buffer.from(bytes));
  }
  expect(Buffer.concat(received)).toEqual(original);
  await expect(page.getByRole('status')).toContainText('Все контрольные суммы совпали');
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('keeps folder progress height stable, pauses a worker and reuses the copy', async ({
  page,
}) => {
  await page.addInitScript(() => {
    function waitFor(event: string): Promise<void> {
      return new Promise((resolve) => {
        window.addEventListener(
          event,
          () => {
            resolve();
          },
          { once: true },
        );
      });
    }

    // eslint-disable-next-line @typescript-eslint/unbound-method -- Invoked with the original handle below.
    const getFile = FileSystemFileHandle.prototype.getFile;
    let holdFirstRead = true;
    FileSystemFileHandle.prototype.getFile = async function (
      this: FileSystemFileHandle,
    ): Promise<File> {
      if (holdFirstRead && this.name === 'archive.bin') {
        holdFirstRead = false;
        await waitFor('resume-test-folder-read');
      }
      return getFile.call(this);
    };

    // eslint-disable-next-line @typescript-eslint/unbound-method -- Invoked with the original blob below.
    const stream = Blob.prototype.stream;
    let holdFirstPart = true;
    Blob.prototype.stream = function (this: Blob): ReadableStream<Uint8Array<ArrayBuffer>> {
      if (!holdFirstPart || this.size !== 1024 * 1024) {
        return stream.call(this);
      }
      holdFirstPart = false;
      const readPart = this.arrayBuffer.bind(this);
      return new ReadableStream({
        async start(controller): Promise<void> {
          await waitFor('resume-test-part-check');
          controller.enqueue(new Uint8Array(await readPart()));
          controller.close();
        },
      });
    };

    const NativeWorker = window.Worker;
    let holdNextHash = true;
    window.Worker = class extends NativeWorker {
      public override postMessage(message: unknown): void {
        if (holdNextHash) {
          holdNextHash = false;
          return;
        }
        super.postMessage(message);
      }
    };
    let firstRestore = true;
    window.showDirectoryPicker = async ({ mode }): Promise<FileSystemDirectoryHandle> => {
      if (mode === 'readwrite' && firstRestore) {
        firstRestore = false;
        holdNextHash = true;
      }
      const root = await navigator.storage.getDirectory();
      return root.getDirectoryHandle('backup-source');
    };
  });
  await page.goto('/');
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const directory = await root.getDirectoryHandle('backup-source', { create: true });
    const file = await directory.getFileHandle('archive.bin', { create: true });
    const writable = await file.createWritable();
    await writable.truncate(16 * 1024 * 1024);
    await writable.close();
  });

  await page.getByRole('button', { name: 'Попробовать демо' }).click();
  await page.getByRole('button', { name: 'Выбрать папку' }).click();
  const save = page.getByRole('button', { name: 'Сохранить папку' });
  const card = page.getByRole('region', { name: 'Копирование папки' });
  const layout = (): Promise<{ readonly height: number; readonly panelTop: number }> =>
    card.evaluate((element) => {
      const heading = document.getElementById('folder-backup-title');
      if (!heading) {
        throw new Error('Expected the folder backup panel');
      }
      return {
        height: element.getBoundingClientRect().height,
        panelTop: heading.getBoundingClientRect().top + window.scrollY,
      };
    });

  await save.click();
  await expect(card.getByText('Проверяем копии и сохраняем файлы')).toBeVisible();
  await expect(card.getByRole('progressbar')).toHaveCount(0);
  const beforeProgress = await layout();
  const [worker] = await Promise.all([
    page.waitForEvent('worker'),
    page.evaluate(() => {
      window.dispatchEvent(new Event('resume-test-folder-read'));
    }),
  ]);
  await expect(card.getByRole('progressbar', { name: 'Проверяем содержимое файла' })).toBeVisible();
  expect(await layout()).toEqual(beforeProgress);
  await Promise.all([
    worker.waitForEvent('close'),
    page.getByRole('button', { name: 'Приостановить бэкап папки' }).click(),
  ]);
  await expect(page.getByRole('status')).toContainText('Копирование папки приостановлено.');

  await Promise.all([page.waitForEvent('worker'), save.click()]);
  await expect(card.getByRole('progressbar', { name: 'Проверяем исходный файл' })).toBeVisible();
  expect(await layout()).toEqual(beforeProgress);
  await expect(page.getByRole('region', { name: 'Текущая передача' })).toHaveCount(0);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('resume-test-part-check'));
  });
  await expect(page.getByRole('status')).toContainText(
    'Копия папки сохранена. Загружено файлов: 1.',
  );

  await page.getByRole('button', { name: 'Обновить копию' }).click();
  await expect(page.getByRole('status')).toContainText(
    'Копия папки актуальна. Загружено файлов: 0.',
  );

  const restore = page.getByRole('button', { name: /^Восстановить папку backup-source/u });
  const [verification] = await Promise.all([page.waitForEvent('worker'), restore.click()]);
  await Promise.all([
    verification.waitForEvent('close'),
    page.getByRole('button', { name: 'Приостановить восстановление папки' }).click(),
  ]);
  await expect(page.getByText('Восстановление остановлено', { exact: true })).toBeVisible();
  await Promise.all([page.waitForEvent('worker'), restore.click()]);
  await expect(page.getByText('Восстановление завершено', { exact: true })).toBeVisible();
  await expect(page.getByText('Записано 0 · Уже на диске 1', { exact: false })).toBeVisible();
});

test('skips hashing confirmed folder files when fast resume is selected', async ({ page }) => {
  await page.addInitScript(() => {
    window.showDirectoryPicker = async (): Promise<FileSystemDirectoryHandle> => {
      const root = await navigator.storage.getDirectory();
      return root.getDirectoryHandle('resume-source');
    };

    // eslint-disable-next-line @typescript-eslint/unbound-method -- Invoked with the original handle below.
    const getFile = FileSystemFileHandle.prototype.getFile;
    let holdNextFile = true;
    FileSystemFileHandle.prototype.getFile = async function (
      this: FileSystemFileHandle,
    ): Promise<File> {
      if (this.name === 'next.txt' && holdNextFile) {
        holdNextFile = false;
        await new Promise<void>((resolve) => {
          window.addEventListener(
            'release-next-file',
            () => {
              resolve();
            },
            { once: true },
          );
        });
      }
      return getFile.call(this);
    };
  });

  await page.goto('/');
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const directory = await root.getDirectoryHandle('resume-source', { create: true });
    const done = await directory.getFileHandle('done.bin', { create: true });
    const bytes = await done.createWritable();
    await bytes.truncate(8 * 1024 * 1024);
    await bytes.close();
    const next = await directory.getFileHandle('next.txt', { create: true });
    const text = await next.createWritable();
    await text.write('следующий файл');
    await text.close();
  });

  await page.getByRole('button', { name: 'Попробовать демо' }).click();
  await page.getByRole('button', { name: 'Выбрать папку' }).click();
  const save = page.getByRole('button', { name: 'Сохранить папку' });
  const fastResume = page.getByRole('checkbox', { name: 'Быстрое продолжение' });
  await expect(fastResume).toHaveCount(0);
  await Promise.all([page.waitForEvent('worker'), save.click()]);
  const status = page.getByRole('region', { name: 'Копирование папки' });
  await expect(status.getByText('next.txt', { exact: true })).toBeVisible();
  await expect(status.getByText('Загружено 1 · Уже было 0')).toBeVisible();
  await status.getByRole('button', { name: 'Приостановить бэкап папки' }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('release-next-file')));
  await expect(page.getByRole('status')).toContainText('Копирование папки приостановлено.');

  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(worker.url()));
  await expect(fastResume).not.toBeChecked();
  await fastResume.check();
  await save.click();
  await expect(page.getByRole('status')).toContainText(
    'Копия папки сохранена. Загружено файлов: 1. Уже были в копии: 1.',
  );
  await expect(fastResume).not.toBeChecked();
  expect(workers).toEqual([]);
});

test('confirms deletion, removes only the selected backup and updates totals', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Попробовать демо' }).click();
  await expect(page.getByRole('table')).toBeVisible();
  const rows = page.getByRole('row');
  await expect(rows).toHaveCount(4);
  const remove = page.getByRole('button', { name: 'Удалить Начните здесь.md' });
  await remove.click();
  const dialog = page.getByRole('dialog', { name: 'Удалить копию?' });
  await expect(dialog).toContainText('Начните здесь.md');
  await dialog.screenshot({ path: testInfo.outputPath('delete-dialog.png') });
  await dialog.getByRole('button', { name: 'Отмена' }).click();
  await expect(rows).toHaveCount(4);
  await expect(remove).toBeFocused();
  await remove.click();
  await dialog.getByRole('button', { name: 'Удалить копию' }).click();
  await expect(rows).toHaveCount(3);
  await expect(page.getByRole('status')).toContainText('Копия «Начните здесь.md» удалена');
  await expect(page.getByText('2 из 2 файлов')).toBeVisible();
  await page.getByRole('button', { name: 'Обновить список из Telegram' }).click();
  await expect(rows).toHaveCount(3);
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('paginates the catalog and selects only files on the current page', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Попробовать демо' }).click();
  const rows = page.getByRole('row');
  await expect(rows).toHaveCount(4);
  await page.getByLabel('Файлы для резервного копирования').setInputFiles(
    Array.from({ length: 25 }, (_, index) => ({
      name: `Тестовая копия ${String(index + 1).padStart(3, '0')}.txt`,
      mimeType: 'text/plain',
      buffer: Buffer.from(`Файл ${String(index + 1)}`),
    })),
  );
  await expect(page.getByRole('status')).toContainText('Сохранено файлов: 25.');
  await page.getByLabel('Сортировка').selectOption('name');

  const pages = page.getByRole('navigation', { name: 'Страницы файлов' });
  const previous = pages.getByRole('button', { name: 'Предыдущая страница' });
  const next = pages.getByRole('button', { name: 'Следующая страница' });
  const selectAll = page.getByRole('checkbox', { name: 'Выбрать все видимые файлы' });
  await expect(previous).toBeDisabled();
  await expect(rows).toHaveCount(26);
  await selectAll.check();
  await expect(page.getByText('Выбрано: 25')).toBeVisible();

  await next.click();
  await expect(pages).toContainText('2 из 2');
  await expect(next).toBeDisabled();
  await expect(rows).toHaveCount(4);
  await expect(rows.filter({ hasText: 'Тестовая копия 025.txt' })).toBeVisible();
  await expect(selectAll).not.toBeChecked();
  await selectAll.check();
  await expect(page.getByText('Выбрано: 28')).toBeVisible();
  await page.getByRole('button', { name: 'Передачи', exact: true }).click();
  await expect(pages).toHaveCount(0);
  await page.getByRole('button', { name: 'Мой диск', exact: true }).click();
  await expect(pages).toContainText('2 из 2');
  await expect(page.getByText('Выбрано: 28')).toBeVisible();
  await expect(selectAll).toBeChecked();
  await expect(page.getByLabel('Сортировка')).toHaveValue('name');
  await previous.click();
  await selectAll.uncheck();
  await expect(page.getByText('Выбрано: 3')).toBeVisible();

  await next.click();
  await page.getByRole('button', { name: 'Документы', exact: true }).click();
  await expect(pages).toContainText('1 из 2');
  const search = page.getByRole('textbox', { name: 'Поиск файлов' });
  await search.fill('Тестовая копия 025');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'Тестовая копия 025.txt' })).toBeVisible();
  await expect(pages).toHaveCount(0);
  await search.clear();

  await next.click();
  await page.getByRole('button', { name: 'Удалить выбранные', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Удалить выбранные файлы' }).click();
  await expect(page.getByText('25 из 25 файлов')).toBeVisible();
  await expect(rows).toHaveCount(26);
  await expect(pages).toHaveCount(0);
});

test('selects multiple files across a filter and deletes them together', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Попробовать демо' }).click();
  await expect(page.getByRole('table')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Выбрать Начните здесь.md' }).check();
  await page.getByRole('checkbox', { name: 'Выбрать Настройки проекта.json' }).check();
  await expect(page.getByText('Выбрано: 2')).toBeVisible();

  await page.getByLabel('Поиск файлов', { exact: true }).fill('Начните');
  const selectAll = page.getByRole('checkbox', { name: 'Выбрать все видимые файлы' });
  await expect(selectAll).toBeChecked();
  await selectAll.uncheck();
  await expect(page.getByText('Выбрано: 1')).toBeVisible();
  await selectAll.check();
  await expect(page.getByText('Выбрано: 2')).toBeVisible();
  await page.getByRole('button', { name: 'Удалить выбранные' }).click();
  const dialog = page.getByRole('dialog', { name: 'Удалить выбранные копии?' });
  await expect(dialog.getByRole('list', { name: 'Файлы для удаления' })).toContainText(
    'Начните здесь.md',
  );
  await expect(dialog.getByRole('list', { name: 'Файлы для удаления' })).toContainText(
    'Настройки проекта.json',
  );
  await dialog.screenshot({ path: testInfo.outputPath('bulk-delete-dialog.png') });
  await dialog.getByRole('button', { name: 'Отмена' }).click();
  await expect(page.getByText('Выбрано: 2')).toBeVisible();
  await page.getByRole('button', { name: 'Удалить выбранные' }).click();
  await dialog.getByRole('button', { name: 'Удалить выбранные файлы' }).click();
  await expect(page.getByRole('status')).toContainText('Удалено файлов: 2');
  await expect(page.getByText('Выбрано: 2')).toHaveCount(0);
  await page.getByLabel('Поиск файлов', { exact: true }).fill('');
  await expect(page.getByRole('row')).toHaveCount(2);
  await expect(page.getByRole('row').filter({ hasText: 'Личные заметки.txt' })).toBeVisible();
  await page.getByRole('button', { name: 'Обновить список из Telegram' }).click();
  await expect(page.getByRole('row')).toHaveCount(2);
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('confirms deletion of the entire Cloud TG drive only after the checkbox and phrase', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Попробовать демо' }).click();
  const rows = page.getByRole('row');
  await expect(rows).toHaveCount(4);
  const open = page.getByRole('button', { name: 'Очистить диск Cloud TG', exact: true });
  const dialog = page.getByRole('dialog');
  const next = dialog.getByRole('button', { name: 'Продолжить' });
  const acknowledgement = dialog.getByRole('checkbox');
  const phrase = dialog.getByRole('textbox', { name: 'Введите ОЧИСТИТЬ ДИСК' });
  const remove = dialog.getByRole('button', { name: 'Очистить диск', exact: true });

  await open.click();
  await expect(next).toBeDisabled();
  await acknowledgement.check();
  await next.click();
  await expect(remove).toBeDisabled();
  await phrase.fill('очистить диск');
  await expect(remove).toBeDisabled();
  await phrase.fill('ОЧИСТИТЬ ДИСК');
  await expect(remove).toBeEnabled();
  await dialog.getByRole('button', { name: 'Отмена' }).click();
  await expect(rows).toHaveCount(4);

  await open.click();
  await expect(acknowledgement).not.toBeChecked();
  await acknowledgement.check();
  await next.click();
  await phrase.fill('ОЧИСТИТЬ ДИСК');
  await remove.click();
  await expect(page.getByText('Удалено документов: 6.', { exact: false })).toBeVisible();
  await expect(page.getByText('0 из 0 файлов', { exact: true })).toBeVisible();
});

test('shows transfer speed and clears a stalled rate while restoring', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
  });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: (): Promise<unknown> =>
        Promise.resolve({
          createWritable: (): Promise<unknown> => {
            let writes = 0;
            return Promise.resolve({
              write(): Promise<void> {
                writes += 1;
                if (writes === 2) {
                  return new Promise<void>((resolve) => {
                    window.addEventListener(
                      'resume-test-restore',
                      () => {
                        resolve();
                      },
                      { once: true },
                    );
                  });
                }
                return Promise.resolve();
              },
              close: (): Promise<void> => Promise.resolve(),
              abort: (): Promise<void> => Promise.resolve(),
            });
          },
        }),
      configurable: true,
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Попробовать демо' }).click();
  await expect(page.getByRole('table')).toBeVisible();
  await page.getByLabel('Файлы для резервного копирования').setInputFiles({
    name: 'speed.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.alloc(2 * 1024 * 1024 + 117, 17),
  });
  await expect(page.getByRole('status')).toContainText('Копии готовы');
  await page.getByRole('button', { name: 'Восстановить speed.bin', exact: true }).click();
  const speed = page.getByLabel('Скорость передачи', { exact: true });
  await expect(speed).toContainText('/с');
  await expect(speed).not.toHaveText('Скорость: 0 Б/с');
  await page.getByRole('region', { name: 'Текущая передача' }).screenshot({
    path: testInfo.outputPath('transfer-speed.png'),
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await expect(speed).toHaveText('Скорость: 0 Б/с');
  await page.evaluate(() => window.dispatchEvent(new Event('resume-test-restore')));
  await expect(page.getByRole('status')).toContainText('Все контрольные суммы совпали');
  await expect(speed).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('filters, shows help and exports an independent manifest', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Попробовать демо' }).click();
  await expect(page.getByRole('table')).toBeVisible();
  await page.getByRole('button', { name: 'Изображения', exact: true }).click();
  await expect(page.getByText('Ничего не найдено')).toBeVisible();
  await page.getByRole('button', { name: 'Все', exact: true }).click();
  const downloaded = page.waitForEvent('download');
  await page
    .getByRole('button', { name: 'Скачать описание Начните здесь.md', exact: true })
    .click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toMatch(/\.cloudtg\.json$/u);
  await page.getByRole('button', { name: 'Как это работает', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Один файл в интерфейсе/u })).toBeVisible();
});

test('streams into a writable file and commits only at completion', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: (options: { readonly suggestedName: string }): Promise<unknown> => {
        sessionStorage.setItem('test-destination', options.suggestedName);
        return Promise.resolve({
          createWritable: (): Promise<unknown> =>
            Promise.resolve({
              write(bytes: Uint8Array): Promise<void> {
                const text = sessionStorage.getItem('test-written') ?? '';
                sessionStorage.setItem('test-written', text + new TextDecoder().decode(bytes));
                return Promise.resolve();
              },
              close(): Promise<void> {
                sessionStorage.setItem('test-committed', 'yes');
                return Promise.resolve();
              },
              abort(): Promise<void> {
                sessionStorage.setItem('test-aborted', 'yes');
                return Promise.resolve();
              },
            }),
        });
      },
      configurable: true,
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Попробовать демо' }).click();
  await expect(page.getByRole('table')).toBeVisible();
  const content = 'Проверка потокового восстановления: 1234567890';
  await page
    .getByLabel('Файлы для резервного копирования')
    .setInputFiles({ name: 'stream.txt', mimeType: 'text/plain', buffer: Buffer.from(content) });
  await expect(page.getByRole('status')).toContainText('Копии готовы');
  await page.getByRole('button', { name: 'Восстановить stream.txt', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Все контрольные суммы совпали');
  expect(
    await page.evaluate(() => ({
      name: sessionStorage.getItem('test-destination'),
      text: sessionStorage.getItem('test-written'),
      committed: sessionStorage.getItem('test-committed'),
      aborted: sessionStorage.getItem('test-aborted'),
    })),
  ).toEqual({ name: 'stream.txt', text: content, committed: 'yes', aborted: null });
});

test('opens browser QR sign-in, switches to phone login and cancels the connection', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
  });
  // No real Telegram requests or account credentials are used by this test.
  await page.routeWebSocket(/.*/u, async (socket) => {
    await socket.close();
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Подключить Telegram' }).last().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('API ID', { exact: true }).fill('1');
  await dialog.getByLabel('API Hash', { exact: true }).fill('0'.repeat(32));
  const wasm = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('.wasm'),
  );
  await dialog.getByRole('button', { name: 'Продолжить' }).click();
  expect((await wasm).ok()).toBe(true);
  await expect(dialog.getByRole('heading', { name: 'Вход по QR-коду' })).toBeVisible();
  await expect(dialog.getByLabel('API ID', { exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Войти по номеру' }).click();
  await expect(dialog.getByLabel('Номер телефона', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Закрыть подключение' }).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const { held } = await navigator.locks.query();
        return held?.some((lock) => lock.name === 'cloud-tg-telegram-session') ?? false;
      }),
    )
    .toBe(false);
  expect(errors).toEqual([]);
});
