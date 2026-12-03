import { describe, expect, it } from 'vitest';
import { fileId, isPhotoFile, photosIn } from './files';
import { createQueue } from './queue';
import { pickSource } from './thumbnails';

const file = (name: string, path = ''): File => {
  const f = new File(['x'], name);
  if (path) Object.defineProperty(f, 'webkitRelativePath', { value: path });
  return f;
};

describe('isPhotoFile', () => {
  it('accepts images and RAW files, in any letter case', () => {
    for (const name of ['a.jpg', 'a.JPEG', 'a.png', 'a.webp', 'DSC00677.ARW', 'x.cr3', 'y.DNG']) expect(isPhotoFile({ name })).toBe(true);
  });
  it('rejects everything else', () => {
    for (const name of ['notes.txt', 'movie.mp4', 'a.xmp', 'noextension', '.jpg.bak', 'thumbs.db']) expect(isPhotoFile({ name })).toBe(false);
  });
});

describe('photosIn', () => {
  it('keeps photos only and sorts like a file manager', () => {
    const names = photosIn([file('DSC10.JPG'), file('DSC9.JPG'), file('readme.txt'), file('DSC9.ARW'), file('dsc2.jpg')]).map((f) => f.name);
    expect(names).toEqual(['dsc2.jpg', 'DSC9.ARW', 'DSC9.JPG', 'DSC10.JPG']);
  });
  it('orders by folder first when files come from a folder', () => {
    const names = photosIn([file('b.jpg', 'trip/day2/b.jpg'), file('z.jpg', 'trip/day1/z.jpg'), file('a.jpg', 'trip/day2/a.jpg')]).map((f) => f.name);
    expect(names).toEqual(['z.jpg', 'a.jpg', 'b.jpg']);
  });
});

describe('fileId', () => {
  it('combines name, size and modification time', () => {
    expect(fileId({ name: 'a.jpg', size: 10, lastModified: 5 })).toBe('a.jpg:10:5');
  });
});

describe('createQueue', () => {
  it('never runs more jobs at once than allowed, and keeps the order', async () => {
    const queue = createQueue(2);
    let running = 0;
    let peak = 0;
    const started: number[] = [];
    const job = (n: number) => async (): Promise<number> => {
      started.push(n); running++; peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--; return n;
    };
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => queue.add(job(n))));
    expect(results).toEqual([1, 2, 3, 4, 5]);
    expect(started).toEqual([1, 2, 3, 4, 5]);
    expect(peak).toBe(2);
  });
  it('keeps going after a job fails', async () => {
    const queue = createQueue(1);
    const failing = queue.add(async () => { throw new Error('no'); });
    const fine = queue.add(async () => 'ok');
    await expect(Promise.resolve(failing.catch(() => 'failed'))).toBeTruthy();
    expect(await fine).toBe('ok');
  });
});

describe('pickSource', () => {
  it('takes the smallest image that is big enough', () => {
    expect(pickSource([160, 1616, 6000])).toBe(1);
  });
  it('takes the largest when none is big enough', () => {
    expect(pickSource([120, 160, 200])).toBe(2);
  });
  it('returns -1 for nothing', () => {
    expect(pickSource([])).toBe(-1);
  });
});
