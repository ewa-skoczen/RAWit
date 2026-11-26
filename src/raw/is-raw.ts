/** File extensions of RAW formats that LibRaw can read (the list is generous on purpose). */
export const RAW_EXTENSIONS: readonly string[] = [
  '3fr', 'arw', 'cr2', 'cr3', 'crw', 'dcr', 'dng', 'erf', 'iiq', 'k25', 'kdc', 'mef', 'mos',
  'mrw', 'nef', 'nrw', 'orf', 'pef', 'raf', 'raw', 'rw2', 'rwl', 'sr2', 'srf', 'srw', 'x3f',
];

const known = new Set(RAW_EXTENSIONS);

export function isRawFile(fileName: string): boolean {
  const dot = fileName.lastIndexOf('.');
  return dot !== -1 && known.has(fileName.slice(dot + 1).toLowerCase());
}
