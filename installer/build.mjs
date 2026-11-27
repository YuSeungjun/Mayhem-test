import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, rename, rm, rmdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {appFiles, installerName} from '../download.mjs';
import {appVersion} from '../version.mjs';

// Build with node installer/build.mjs [path to Inno Setup 6 ISCC.exe].
const root = fileURLToPath(new URL('../',import.meta.url));
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(appVersion) ||
    appVersion.split('.').some(part=>Number(part)>65535)) throw Error('Invalid Windows version in version.mjs');
const releases = path.join(root,'release');
await mkdir(releases,{recursive:true});
const stage = await mkdtemp(path.join(releases,'build-'));
const include=path.join(stage,'files.iss');
const output=path.join(stage,installerName);
try {
  const files = [...appFiles.map(file=>[path.join(root,file),path.dirname(file)]),[process.execPath,'.']];
  const entries = files.map(([src,subdir])=>{
    const dest = subdir==='.'?'{app}':path.join('{app}',subdir);
    return 'Source: "'+src+'"; DestDir: "'+dest+'"; Flags: ignoreversion';
  });
  await writeFile(include,'\uFEFF'+entries.join('\r\n'),'utf8');
  execFileSync(process.argv[2]||'ISCC.exe', ['/Qp','/O'+stage,'/DAppFiles='+include,'/DAppRelease='+appVersion,
    '/F'+path.parse(installerName).name,path.join(root,'installer','mayhem.iss')],{stdio:'inherit',windowsHide:true});
  await rename(output,path.join(releases,installerName));
} finally {
  await rm(include,{force:true});
  await rm(output,{force:true});
  await rmdir(stage);
}
