import { zipSync } from 'fflate';
import { fileName, toCsv, toNetcdf } from '../lib/export';
import { allowed } from './access';
import { invalidate } from './state';
import { fetchPart, shownRuns, tracksOf, view } from './view';

/** Descargas: se arman en el navegador con las simulaciones prendidas. */

export const files = { busy: null as 'csv' | 'nc' | null, note: '' as '' | 'made' | 'failed' };

function save(data: Uint8Array, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const breathe = () => new Promise((ok) => setTimeout(ok, 30));

export async function download(kind: 'csv' | 'nc'): Promise<void> {
  if (files.busy || !allowed()) return;
  files.busy = kind;
  files.note = '';
  invalidate();
  try {
    if (!(await fetchPart('tracks'))) throw new Error('sin trayectorias');
    await breathe();
    const s = view.now?.summary;
    const runs = shownRuns();
    if (!s || !runs.length) return;
    if (kind === 'csv') save(toCsv(s, runs.map((run) => ({ run, tracks: tracksOf(run.id)! }))), fileName(s, 'csv'), 'text/csv');
    else if (runs.length === 1) save(toNetcdf(s, runs[0], tracksOf(runs[0].id)!), fileName(s, 'nc', runs[0]), 'application/x-netcdf');
    else {
      const box: Record<string, Uint8Array> = {};
      for (const run of runs) {
        box[fileName(s, 'nc', run)] = toNetcdf(s, run, tracksOf(run.id)!);
        await breathe();
      }
      save(zipSync(box, { level: 4 }), fileName(s, 'nc').replace(/\.nc$/, '.zip'), 'application/zip');
    }
    files.note = 'made';
  } catch (e) {
    console.warn(e);
    files.note = 'failed';
  } finally {
    files.busy = null;
    invalidate();
  }
}
