**[What it does and how to use it](https://goragodwiriya.github.io/kit/en/)** · ภาษาไทยอยู่ด้านล่าง

## New in this version

- **Kit speaks English and Thai.** It follows the language of your computer, and you can change it in *Settings → General* or on the first screen
- **Git beside the chat**: pull, push, commit and push, switch, make and merge branches, stash, undo the last commit, discard changes, and connect a project to a git server. When a command fails, the panel says what to do next
- The 445 sample pictures have English titles, so the AI finds them in both languages
- Fixed: a picture couldn't be saved on a computer without a Pictures folder

## Install

**Linux**: Ubuntu 22.04, Linux Mint 21, Debian 12 or newer (64-bit)

```bash
sudo apt install ./kit_amd64.deb
```

**Windows** 10 and 11 (64-bit): open `Kit-Setup-x64.exe`. The file isn't signed yet: when Windows warns you, click *More info*, then *Run anyway*. [Git for Windows](https://git-scm.com/downloads/win) is recommended: the Git panel needs it, and without it the AI uses PowerShell. Windows has no sandbox, so Kit asks before commands more often than on Linux.

The first time, Kit downloads Claude Code from npm (about 170 MB, once) and asks for your API key, for example from [OpenRouter](https://openrouter.ai/keys), or a model on your computer.

To update from 0.4.0, install this version over it. Your chats and settings stay. Check a download against `SHA256SUMS`.

---

## ภาษาไทย

**[หน้าแนะนำและวิธีใช้](https://goragodwiriya.github.io/kit/)**

### ใหม่ในรุ่นนี้

- **หน้าจอมีภาษาไทยและอังกฤษ** ใช้ตามภาษาของเครื่อง เปลี่ยนได้ใน *ตั้งค่า → ทั่วไป* หรือที่หน้าจอแรก
- **Git ข้างแชต**: pull, push, commit พร้อม push, เปลี่ยน สร้าง และรวม branch, stash, ถอน commit ล่าสุด, ทิ้งการแก้ และต่อโปรเจ็คกับเซิร์ฟเวอร์ git · เมื่อคำสั่งไม่สำเร็จ แผงบอกว่าต้องทำอะไรต่อ
- รูปตัวอย่าง 445 รูปมีชื่อภาษาอังกฤษด้วย AI จึงค้นได้ทั้งสองภาษา
- แก้แล้ว: บันทึกรูปไม่ได้ในเครื่องที่ไม่มีโฟลเดอร์รูปภาพ

### ติดตั้ง

**Linux** Ubuntu 22.04, Linux Mint 21, Debian 12 ขึ้นไป (64 บิต): `sudo apt install ./kit_amd64.deb`

**Windows** 10 และ 11 (64 บิต): เปิด `Kit-Setup-x64.exe` · ไฟล์ยังไม่ได้เซ็นรับรอง เมื่อ Windows เตือนให้กด *ข้อมูลเพิ่มเติม* (More info) แล้วกด *เรียกใช้ต่อไป* (Run anyway) · ควรมี [Git สำหรับ Windows](https://git-scm.com/downloads/win) เพราะแผง Git ต้องใช้ ถ้าไม่มี AI ใช้ PowerShell · บน Windows ไม่มี sandbox จึงถามก่อนรันคำสั่งมากกว่าบน Linux

เปิดครั้งแรก Kit ดาวน์โหลด Claude Code จาก npm ครั้งเดียว ราว 170 MB แล้วให้วางคีย์ API ของคุณ เช่นจาก [OpenRouter](https://openrouter.ai/keys) หรือเลือกโมเดลที่รันในเครื่อง

อัปเดตจาก 0.4.0 โดยติดตั้งทับ แชตและค่าตั้งยังอยู่ · ตรวจไฟล์ที่ดาวน์โหลดได้จาก `SHA256SUMS`
