import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { HearingExportItem } from '../../shared/ordin-discovery';
import {
  recordingKind,
  recordingPreviewSeconds,
} from '../../shared/ordin-recordings';
import { recordingPreview } from '../evidence/recording-playback';
import { OriginalError } from './original';
import { runPdfJob } from './run-pdf-worker';
import type { DiscoveryStore } from './store';

export function validHearingExport(
  value: unknown
): value is HearingExportItem[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item: HearingExportItem) => {
      if (
        !item ||
        item.status !== 'admitted' ||
        typeof item.fileId !== 'string' ||
        !item.fileId ||
        item.fileId.length > 256 ||
        typeof item.digest !== 'string' ||
        !/^[0-9a-f]{64}$/.test(item.digest)
      )
        return false;
      if (item.mode === 'page')
        return (
          Number.isSafeInteger(item.page) &&
          item.page > 0 &&
          item.page <= 2147483647
        );
      if (
        !Number.isFinite(item.start) ||
        item.start < 0 ||
        (item.track !== undefined &&
          (!Number.isSafeInteger(item.track) || item.track < 0))
      )
        return false;
      return (
        item.mode === 'frame' ||
        (item.mode === 'interval' &&
          Number.isFinite(item.end) &&
          item.end > item.start &&
          item.end - item.start <= recordingPreviewSeconds)
      );
    })
  );
}

// Only generated numeric asset names are included, never filenames, labels,
// narrative, paths, transcript text or matter identifiers.
function player(assets: string[], codecs: string[]) {
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; media-src 'self' file:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'">
<title>Ordin • Hearing</title>
<style>
body{margin:0;color:#eee;background:#121313;font:14px system-ui;display:grid;grid-template-rows:minmax(0,1fr) auto;height:100vh}
main,footer{display:flex;align-items:center;justify-content:center;gap:14px;min-height:0}
footer{padding:10px;flex-wrap:wrap;border-top:1px solid #333}
button{background:#272828;border:1px solid #494949;color:inherit;border-radius:8px;padding:9px 16px;font:inherit}
button:enabled:hover{background:#393939}button:disabled{opacity:.45}
video,img{max-width:100%;max-height:100%;object-fit:contain}
audio{width:min(640px,90vw)}
</style>
<main id="stage"></main><footer>
<button id="back">Previous</button><span id="position" aria-live="polite"></span>
<button id="next">Next</button><button id="toggle">Show</button></footer>
<script>
const items=${JSON.stringify(assets)};
const codecs=${JSON.stringify(codecs)};
const get=id=>document.getElementById(id),stage=get('stage');
let index=0,watchdog;
function render(show){
 clearTimeout(watchdog);
 const old=stage.firstElementChild;
 if(old && old.pause)old.pause();
 stage.replaceChildren();
 get('position').textContent=(index+1)+' / '+items.length;
 get('next').disabled=index===items.length-1;
 get('back').disabled=index===0;
 get('toggle').textContent=show?'Blank':'Show';
 if(!show)return;
 const src=items[index];
 const el=document.createElement(src.endsWith('.png')?'img':src.endsWith('.wav')?'audio':'video');
 el.controls=true;
 el.alt='Exhibit '+(index+1);
 const video=src.endsWith('.webm');
 const help=' Keep all exhibit files beside Hearing.html and open it locally in a current version of Chrome.';
 const failed=message=>{
   if(stage.firstElementChild!==el)return;
   clearTimeout(watchdog);
   if(el.pause)el.pause();
   stage.textContent=message+help;
 };
 if(video && !el.canPlayType('video/webm; codecs="'+codecs[index]+'"')){
   stage.textContent='This browser does not report support for this WebM video.'+help;
   return;
 }
 el.onerror=()=>failed(video?'The browser could not load or decode this video.':'This exhibit could not be opened.');
 if(video){
   el.preload='auto';
   el.onloadeddata=()=>{if(stage.firstElementChild===el)clearTimeout(watchdog)};
   watchdog=setTimeout(()=>failed('The video did not finish loading.'),15000);
 }
 stage.append(el);
 el.src=src;
}
function move(delta){
 if(index+delta<0||index+delta>=items.length)return;
 index+=delta;render(true);
}
get('back').onclick=()=>move(-1);
get('next').onclick=()=>move(1);
get('toggle').onclick=()=>render(!stage.firstChild);
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'||e.key==='b')render(false);
 if(e.target.matches('video,audio'))return;
 if(e.key==='ArrowLeft')move(-1);
 if(e.key==='ArrowRight')move(1);
});
render(false);
</script></html>`;
}
export async function exportHearingFolder(
  destination: string,
  store: Pick<DiscoveryStore, 'withOriginal' | 'originalDigest'>,
  projectId: string,
  items: HearingExportItem[],
  signal: AbortSignal
) {
  if (!validHearingExport(items)) throw new Error('Invalid hearing selection.');
  signal.throwIfAborted();
  await mkdir(destination, { mode: 0o700 });
  try {
    const assets: string[] = [];
    const codecs: string[] = [];
    for (const item of items) {
      signal.throwIfAborted();
      const data = await store.withOriginal(
        projectId,
        item.fileId,
        async original => {
          // withOriginal already hashes the source before and after reading it.
          // Only legacy links without a stored hash need a separate digest.
          const digest =
            original.sha256 ??
            (await store.originalDigest(projectId, item.fileId));
          if (digest !== item.digest) throw new OriginalError('changed');
          signal.throwIfAborted();
          if (item.mode === 'page') {
            if (original.file.sourceFormat !== 'pdf')
              throw new Error('PDF required.');
            const bytes = await runPdfJob<Uint8Array>(
              {
                kind: 'png',
                filename: original.path,
                page: item.page,
                edge: 2400,
              },
              signal
            );
            return { bytes, mime: 'image/png' };
          }
          if (
            item.mode === 'frame' &&
            recordingKind(original.file.name) !== 'video'
          )
            throw new Error('Video required.');
          return recordingPreview(
            original.path,
            original.file.name,
            item.start,
            signal,
            item.track,
            undefined,
            item.mode === 'interval' ? item.end : undefined,
            item.mode === 'frame'
          );
        }
      );
      signal.throwIfAborted();
      const suffix =
        data.mime === 'image/png'
          ? 'png'
          : data.mime === 'video/webm'
            ? 'webm'
            : 'wav';
      const name =
        'Exhibit-' + String(assets.length + 1).padStart(3, '0') + '.' + suffix;
      if (!data.bytes.byteLength) throw new Error('Empty exhibit.');
      await writeFile(path.join(destination, name), data.bytes, {
        flag: 'wx',
        mode: 0o600,
      });
      assets.push(name);
      codecs.push(
        'codecs' in data && typeof data.codecs === 'string' ? data.codecs : ''
      );
    }
    signal.throwIfAborted();
    await writeFile(
      path.join(destination, 'Hearing.html'),
      player(assets, codecs),
      {
        flag: 'wx',
        mode: 0o600,
      }
    );
    signal.throwIfAborted();
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}
