**[What it does and how to use it](https://goragodwiriya.github.io/kit/en/)** · ภาษาไทยอยู่ด้านล่าง

## New in this version

- **Kit has an engine of its own**, on trial beside Claude Code. It talks to the model, edits files and runs commands by itself. Pick the engine below the message box, beside the model, or choose the one for new chats in *Settings → Engine*. Claude Code is still the one you start with, and your older chats stay with it
- **Rules and skills from your MCP servers.** Kit asks a server that knows the rules of a project for them before the AI begins, and its prompts work as skills: type `/` and the name
- **Programs that the AI leaves running**, such as a web server, are shown above the message box with a button that ends them (with Kit's engine)
- Write `@src/cart.js` or `@src` in a question, and the file or the list of files comes with it (with Kit's engine)
- **Safer with projects and pages of others.** Kit shows the hooks and rules that come with a project and asks before it uses them, asks before the AI opens an address that it wrote itself, and closes more files with passwords and keys. The AI tells you when a file or a page tried to give it orders. This works with both engines
- Below every answer you see which engine did it
- A button above the chat starts a new one in the same project
- Fixed: a project that you removed stayed on the list as long as it had chats. They are not deleted: the search finds them, and they come back when you add the folder again
- Fixed: a page with sample pictures did not open in the preview
- Fixed: "don't ask again" in a new chat also counted in chats that you began later, until Kit was closed

## Install

**Linux**: Ubuntu 22.04, Linux Mint 21, Debian 12 or newer (64-bit)

```bash
sudo apt install ./kit_amd64.deb
```

**Windows** 10 and 11 (64-bit): open `Kit-Setup-x64.exe`. The file isn't signed yet: when Windows warns you, click *More info*, then *Run anyway*. [Git for Windows](https://git-scm.com/downloads/win) is recommended: the Git panel needs it, and without it the AI uses PowerShell. Windows has no sandbox, so Kit asks before commands more often than on Linux.

The first time, Kit downloads Claude Code from npm (about 170 MB, once) and asks for your API key, for example from [OpenRouter](https://openrouter.ai/keys), or a model on your computer.

To update from 0.5.0, install this version over it. Your chats and settings stay. Check a download against `SHA256SUMS`.

---

## ภาษาไทย

**[หน้าแนะนำและวิธีใช้](https://goragodwiriya.github.io/kit/)**

### ใหม่ในรุ่นนี้

- **Kit มีเครื่องยนต์ของตัวเอง** อยู่ระหว่างทดลอง ใช้คู่กับ Claude Code ได้: คุยกับโมเดล แก้ไฟล์ และรันคำสั่งเอง · เลือกได้ใต้ช่องพิมพ์ข้างโมเดล หรือเลือกตัวสำหรับแชตใหม่ที่ *ตั้งค่า → เครื่องยนต์* · ค่าเริ่มต้นยังเป็น Claude Code และแชตเดิมใช้ตัวเดิมต่อ
- **กฎและ skill จากเซิร์ฟเวอร์ MCP ของคุณ**: Kit ขอกฎของโปรเจ็คจากเซิร์ฟเวอร์ที่มีให้ก่อน AI เริ่มงาน และ prompt ของเซิร์ฟเวอร์ใช้เป็น skill ได้ พิมพ์ `/` ตามด้วยชื่อ
- **โปรแกรมที่ AI เปิดทิ้งไว้** เช่นเว็บเซิร์ฟเวอร์ แสดงเหนือช่องพิมพ์พร้อมปุ่มปิด (เมื่อใช้เครื่องยนต์ของ Kit)
- พิมพ์ `@src/cart.js` หรือ `@src` ในคำถาม แล้วไฟล์หรือรายชื่อไฟล์จะไปกับคำถามเลย (เมื่อใช้เครื่องยนต์ของ Kit)
- **ปลอดภัยขึ้นเมื่อใช้โปรเจ็คและหน้าเว็บของคนอื่น**: Kit แสดง hook และกฎที่มากับโปรเจ็คแล้วถามก่อนใช้ ถามก่อน AI เปิดที่อยู่เว็บที่มันเขียนเอง และปิดไฟล์รหัสผ่านกับไฟล์กุญแจเพิ่มขึ้น · AI บอกคุณเมื่อไฟล์หรือหน้าเว็บพยายามสั่งมัน · มีผลกับเครื่องยนต์ทั้งสองตัว
- ใต้ทุกคำตอบบอกว่าเครื่องยนต์ตัวไหนทำ
- ปุ่มเหนือแชตเริ่มแชตใหม่ในโปรเจ็คเดิมได้เลย
- แก้แล้ว: โปรเจ็คที่เอาออกยังค้างในรายการตราบใดที่มีแชต · แชตไม่ถูกลบ ค้นเจอจากช่องค้นหา และกลับมาเมื่อเพิ่มโฟลเดอร์นั้นอีกครั้ง
- แก้แล้ว: หน้าที่มีรูปตัวอย่างเปิดดูตัวอย่างไม่ได้
- แก้แล้ว: "ไม่ต้องถามอีก" ในแชตใหม่ติดไปถึงแชตที่เริ่มทีหลัง จนกว่าจะปิด Kit

### ติดตั้ง

**Linux** Ubuntu 22.04, Linux Mint 21, Debian 12 ขึ้นไป (64 บิต): `sudo apt install ./kit_amd64.deb`

**Windows** 10 และ 11 (64 บิต): เปิด `Kit-Setup-x64.exe` · ไฟล์ยังไม่ได้เซ็นรับรอง เมื่อ Windows เตือนให้กด *ข้อมูลเพิ่มเติม* (More info) แล้วกด *เรียกใช้ต่อไป* (Run anyway) · ควรมี [Git สำหรับ Windows](https://git-scm.com/downloads/win) เพราะแผง Git ต้องใช้ ถ้าไม่มี AI ใช้ PowerShell · บน Windows ไม่มี sandbox จึงถามก่อนรันคำสั่งมากกว่าบน Linux

เปิดครั้งแรก Kit ดาวน์โหลด Claude Code จาก npm ครั้งเดียว ราว 170 MB แล้วให้วางคีย์ API ของคุณ เช่นจาก [OpenRouter](https://openrouter.ai/keys) หรือเลือกโมเดลที่รันในเครื่อง

อัปเดตจาก 0.5.0 โดยติดตั้งทับ แชตและค่าตั้งยังอยู่ · ตรวจไฟล์ที่ดาวน์โหลดได้จาก `SHA256SUMS`
