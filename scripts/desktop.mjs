/** Puts Kit into the applications menu of this desktop, and into the menu of a folder in its file manager. Run it again when the folder has moved */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import electron from 'electron'; // the path of the program; downloads it when it is not there yet

const root = path.join(import.meta.dirname, '..');
const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share');
const write = (name, text) => {
  const file = path.join(data, name);
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, text);
  return file;
};

console.log(`เพิ่ม Kit ในเมนูโปรแกรมแล้ว: ${write('applications/kit.desktop', `[Desktop Entry]
Type=Application
Name=Kit
Comment=แชตกับ AI และให้ AI ทำงานกับโค้ดในเครื่อง
Exec="${electron}" "${root}"
Icon=${path.join(root, 'assets/icon.png')}
StartupWMClass=kit-ai
Categories=Development;
`)}`);

if (['/usr/bin/nemo', '/usr/local/bin/nemo'].some(f => fs.existsSync(f))) {
  write('icons/hicolor/512x512/apps/kit.png', fs.readFileSync(path.join(root, 'assets/icon.png'))); // an action takes the name of an icon only
  const action = (what, selection, extensions, folder) => write(`nemo/actions/kit-${what}.nemo_action`, `[Nemo Action]
Name=เปิดเป็นโปรเจ็คใน Kit
Comment=ให้ AI ทำงานกับโฟลเดอร์นี้ใน Kit
Exec="${electron}" "${root}" ${folder}
Selection=${selection}
Extensions=${extensions};
UriScheme=file
Icon-Name=kit
`);
  action('folder', 's', 'dir', '%F');
  action('here', 'none', 'any', '%P'); // on the empty part of an open folder
  console.log('คลิกขวาที่โฟลเดอร์ใน Nemo แล้วเลือก “เปิดเป็นโปรเจ็คใน Kit” ได้แล้ว');
}
