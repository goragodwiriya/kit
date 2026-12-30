/** Puts Kit into the applications menu of this desktop. Run it again when the folder has moved */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const file = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), 'applications/kit.desktop');
fs.mkdirSync(path.dirname(file), {recursive: true});
fs.writeFileSync(file, `[Desktop Entry]
Type=Application
Name=Kit
Comment=แชตกับ AI และให้ AI ทำงานกับโค้ดในเครื่อง
Exec="${path.join(root, 'node_modules/electron/dist/electron')}" "${root}"
Icon=${path.join(root, 'assets/icon.png')}
StartupWMClass=kit
Categories=Development;
`);
console.log(`เพิ่ม Kit ในเมนูโปรแกรมแล้ว: ${file}`);
