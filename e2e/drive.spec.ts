import { expect, test } from '@playwright/test';

test('opens without an account and supports keyboard-friendly authentication', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Мой диск.' })).toBeVisible();
  await page.getByRole('button', { name: 'Подключить Telegram' }).last().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('API ID', { exact: true }).fill('12345');
  await dialog.getByLabel('API Hash', { exact: true }).fill('x'.repeat(32));
  await dialog.getByRole('button', { name: 'Продолжить' }).click();
  await expect(dialog.getByRole('alert')).toContainText('32 шестнадцатеричных');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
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

test('loads Telegram WebAssembly from the static build and cancels a connection', async ({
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
