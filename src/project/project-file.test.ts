import { describe, expect, it } from 'vitest';
import { defaultState } from '../state/edit-state';
import { isProjectFile, readProject, writeProject } from './project-file';

describe('project file', () => {
  const history = { entries: [{ label: 'Open', state: defaultState() }, { label: 'Edit', state: defaultState() }], index: 1 };

  it('recognizes the extension', () => {
    expect(isProjectFile('Trip.RAWIT')).toBe(true);
    expect(isProjectFile('Trip.json')).toBe(false);
  });

  it('round-trips the photo, history and layer pictures', async () => {
    const photo = new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: 'image/x-raw' });
    const picture = new Blob([new Uint8Array([9, 8])], { type: 'image/png' });
    const file = writeProject({ name: 'DSC1.ARW', lastModified: 123, photo, history, pictures: [{ id: 'img-a', blob: picture }] });
    const read = await readProject(file);
    expect(read).not.toBeNull();
    expect(read?.name).toBe('DSC1.ARW');
    expect(read?.lastModified).toBe(123);
    expect(Array.from(new Uint8Array((await read?.photo?.arrayBuffer()) ?? new ArrayBuffer(0)))).toEqual([1, 2, 3, 4, 5]);
    expect(read?.photo?.type).toBe('image/x-raw');
    expect(read?.pictures.map((p) => p.id)).toEqual(['img-a']);
    expect(Array.from(new Uint8Array((await read?.pictures[0].blob.arrayBuffer()) ?? new ArrayBuffer(0)))).toEqual([9, 8]);
    expect(read?.history.index).toBe(1);
    expect(read?.history.entries.length).toBe(2);
  });

  it('keeps a project of the test image, which has no photo file', async () => {
    const read = await readProject(writeProject({ name: 'Test image', lastModified: 0, photo: null, history, pictures: [] }));
    expect(read?.photo).toBeNull();
  });

  it('rejects other files and cut-off files', async () => {
    expect(await readProject(new Blob(['{"not":"a project"}']))).toBeNull();
    const whole = writeProject({ name: 'a.jpg', lastModified: 1, photo: new Blob([new Uint8Array(100)]), history, pictures: [] });
    expect(await readProject(whole.slice(0, whole.size - 10))).toBeNull();
  });
});
