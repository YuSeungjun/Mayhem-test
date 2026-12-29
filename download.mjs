import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir, rename, rm, stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const run = promisify(execFile);
const root = path.dirname(fileURLToPath(import.meta.url));
// Only distribute application files. Settings, League credentials and the user's caches stay on their PC.
export const appFiles = ['아수라장 열기.cmd', 'server.mjs', 'sources.mjs', 'effects.mjs', 'league-client.mjs', 'spell-setup.mjs','download.mjs','version.mjs','updates.mjs',
  'remote.mjs', 'qr.mjs', 'webpush.mjs', 'relay/public/channel.mjs',
  'riotgames.pem', 'node-LICENSE.txt', 'overlay/MayhemOverlay.exe',
  'public/index.html', 'public/app.js', 'public/update.js', 'public/style.css', 'public/shop-preview.png', 'installer/mayhem.ico'];
export const installerName = 'Mayhem-Setup.exe';
const files = [...appFiles, 'release/'+installerName];
const folder = path.join(root, 'data', 'downloads');
const archive = path.join(folder, 'mayhem-overlay-win64.zip');
let pending;

async function buildArchive() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Windows x64 runtime required');
  const inputs = await Promise.all([...files.map(file=>path.join(root,file)),process.execPath].map(file=>stat(file)));
  const cached = await stat(archive).catch(()=>null);
  if (cached && inputs.every(file=>file.mtimeMs<=cached.mtimeMs)) return archive;
  await mkdir(folder,{recursive:true});
  const temporary = path.join(folder, randomUUID()+'.zip');
  try {
    await run('tar.exe',['-c','--format','zip','-f',temporary,'-C',root,...files,
      '-C',path.dirname(process.execPath),'node.exe'],{windowsHide:true});
    await rename(temporary,archive);
    return archive;
  } finally {
    await rm(temporary,{force:true});
  }
}

export function windowsDownload() {
  pending ??= buildArchive().finally(()=>{pending=undefined;});
  return pending;
}
