import { readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

test('browses a saved folder, previews its media, and downloads a single file', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
  });
  await page.addInitScript(() => {
    window.showDirectoryPicker = async (): Promise<FileSystemDirectoryHandle> =>
      (await navigator.storage.getDirectory()).getDirectoryHandle('Снимок SSD');
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  });
  await page.goto('/');
  const photoBytes = await page.evaluate(async () => {
    async function writeFile(
      directory: FileSystemDirectoryHandle,
      name: string,
      content: Blob | string,
    ): Promise<void> {
      const handle = await directory.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
    }

    const root = await navigator.storage.getDirectory();
    const source = await root.getDirectoryHandle('Снимок SSD', { create: true });
    await source.getDirectoryHandle('Пустая', { create: true });
    const media = await source.getDirectoryHandle('Медиа', { create: true });
    await writeFile(media, '_Заметки.txt', 'Копия с SSD');
    await writeFile(media, '._Без пары.txt', 'Отдельный файл');

    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 96;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Canvas unavailable');
    }
    context.fillStyle = '#396bbc';
    context.fillRect(0, 0, 128, 96);
    context.fillStyle = '#ffe9bf';
    context.fillRect(26, 22, 76, 52);
    const photo = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/png');
    });
    if (!photo) {
      throw new Error('Could not create the photo fixture');
    }
    await writeFile(media, 'Фото.png', photo);
    const appleDouble = new Uint8Array(4096);
    const header = new DataView(appleDouble.buffer);
    header.setUint32(0, 0x00051607);
    header.setUint32(4, 0x00020000);
    await writeFile(media, '._Видео.webm', new Blob([appleDouble]));
    await writeFile(media, '._Фото.png', 'Обычный файл с таким именем');

    const stream = canvas.captureStream(12);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    const recording = new Promise<Blob>((resolve, reject) => {
      recorder.addEventListener(
        'dataavailable',
        (event) => {
          resolve(event.data);
        },
        { once: true },
      );
      recorder.addEventListener(
        'error',
        () => {
          reject(new Error('Could not record fixture'));
        },
        { once: true },
      );
    });
    recorder.start();
    for (let frame = 0; frame < 12; frame += 1) {
      await new Promise<number>((resolve) => {
        requestAnimationFrame(resolve);
      });
      context.fillStyle = '#21433a';
      context.fillRect(frame * 4, 74, 40, 12);
    }
    recorder.stop();
    // An EBML Void element makes the video larger than the preview's byte budget.
    const paddingSize = 18 * 1024 * 1024;
    const voidHeader = new Uint8Array(5);
    voidHeader[0] = 0xec;
    new DataView(voidHeader.buffer).setUint32(1, 0x10000000 | paddingSize);
    const video = await recording;
    await writeFile(
      media,
      'Видео.webm',
      new Blob([video, voidHeader, new Uint8Array(paddingSize)], { type: video.type }),
    );
    stream.getTracks().forEach((track) => {
      track.stop();
    });
    return Array.from(new Uint8Array(await photo.arrayBuffer()));
  });

  await page.getByRole('button', { name: 'Попробовать демо' }).click();
  await page.getByRole('button', { name: 'Выбрать папку' }).click();
  await page.getByRole('button', { name: 'Сохранить папку' }).click();
  await expect(page.getByRole('status')).toContainText(
    'Копия папки сохранена. Загружено файлов: 5.',
  );
  await page.getByRole('button', { name: /^Открыть папку Снимок SSD ·/u }).click();
  await page.getByRole('button', { name: 'Открыть папку Пустая' }).click();
  await expect(page.getByText('Папка пуста')).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Путь к папке' })
    .getByRole('button', { name: 'Снимок SSD' })
    .click();
  await page.getByRole('button', { name: 'Открыть папку Медиа' }).click();

  const sidecar = page.getByRole('button', { name: 'Скачать ._Фото.png', exact: true });
  const showSystemFiles = page.getByRole('checkbox', { name: 'Показать служебные файлы (1)' });
  await expect(sidecar).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Скачать ._Без пары.txt' })).toBeVisible();
  await showSystemFiles.check();
  await expect(sidecar).toBeVisible();
  await expect(page.getByRole('button', { name: 'Скачать ._Видео.webm' })).toHaveCount(0);
  await showSystemFiles.uncheck();
  await expect(sidecar).toHaveCount(0);

  const photo = page.getByRole('button', { name: 'Открыть Фото.png' });
  const video = page.getByRole('button', { name: 'Открыть Видео.webm' });
  await expect(photo.locator('img')).toHaveJSProperty('naturalWidth', 128);
  await expect(video.locator('img')).toHaveJSProperty('naturalWidth', 128);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: testInfo.outputPath('folder-gallery.png') });

  await photo.click();
  await expect(page.getByAltText('Фото.png')).toHaveJSProperty('naturalWidth', 128);
  await page.getByRole('button', { name: 'К папке', exact: true }).click();
  await video.click();
  await expect(page.getByAltText('Кадр из видео Видео.webm')).toHaveJSProperty('naturalWidth', 128);
  await page.getByRole('button', { name: 'К папке', exact: true }).click();
  await page.getByRole('button', { name: 'Открыть _Заметки.txt' }).click();
  await expect(page.locator('pre')).toHaveText('Копия с SSD');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Скачать файл', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('_Заметки.txt');
  expect(await readFile(await download.path(), 'utf8')).toBe('Копия с SSD');
  await expect(page.getByRole('status')).toContainText('Все контрольные суммы совпали.');
  await page.getByRole('button', { name: 'К бэкапам', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Мои бэкапы' })).toBeVisible();

  await page.getByLabel('Файлы для резервного копирования').setInputFiles({
    name: 'Отдельное фото.png',
    mimeType: 'image/png',
    buffer: Buffer.from(photoBytes),
  });
  await expect(page.getByRole('status')).toContainText('Сохранено файлов: 1.');
  const table = page.getByRole('table');
  const tablePhoto = table.getByRole('button', { name: 'Открыть Отдельное фото.png' });
  const tableVideo = table.getByRole('button', { name: 'Открыть Видео.webm' });
  await tablePhoto.scrollIntoViewIfNeeded();
  await expect(tablePhoto.locator('img')).toHaveJSProperty('naturalWidth', 128);
  await tablePhoto.click();
  const photoPreview = page.getByRole('dialog', { name: 'Отдельное фото.png' });
  await expect(photoPreview.getByAltText('Отдельное фото.png')).toHaveJSProperty(
    'naturalWidth',
    128,
  );
  await page.keyboard.press('Escape');
  await expect(photoPreview).toHaveCount(0);
  await expect(tablePhoto).toBeFocused();

  await tableVideo.scrollIntoViewIfNeeded();
  await expect(tableVideo.locator('img')).toHaveJSProperty('naturalWidth', 128);
  await tableVideo.click();
  const videoPreview = page.getByRole('dialog', { name: 'Видео.webm' });
  await expect(videoPreview.getByAltText('Кадр из видео Видео.webm')).toHaveJSProperty(
    'naturalWidth',
    128,
  );
  await videoPreview.screenshot({ path: testInfo.outputPath('catalog-video-preview.png') });
  await videoPreview.getByRole('button', { name: 'К списку', exact: true }).click();
  await expect(videoPreview).toHaveCount(0);

  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const source = await root.getDirectoryHandle('Снимок SSD');
    const media = await source.getDirectoryHandle('Медиа');
    const metadata = await (await media.getFileHandle('._Видео.webm')).getFile();
    const replacement = await (await media.getFileHandle('._Фото.png')).createWritable();
    await replacement.write(metadata);
    await replacement.close();
  });
  await page.getByRole('button', { name: 'Обновить копию', exact: true }).click();
  await expect(page.getByRole('status')).toContainText(
    'Копия папки сохранена. Загружено файлов: 0. Уже были в копии: 4.',
  );
  await page.getByRole('button', { name: /^Открыть папку Снимок SSD ·/u }).click();
  await page.getByRole('button', { name: 'Открыть папку Медиа' }).click();
  await expect(showSystemFiles).toHaveCount(0);
  await expect(sidecar).toHaveCount(0);
  expect(errors).toEqual([]);
});
