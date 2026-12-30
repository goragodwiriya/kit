รุ่นแรกที่มีตัวติดตั้ง สำหรับ Linux และ Windows · [หน้าแนะนำและวิธีใช้](https://goragodwiriya.github.io/kit/)

## ติดตั้ง

**Linux** Ubuntu 22.04, Linux Mint 21, Debian 12 ขึ้นไป (64 บิต)

```bash
sudo apt install ./kit_amd64.deb
```

**Windows** 10 และ 11 (64 บิต): เปิด `Kit-Setup-x64.exe` · ไฟล์ยังไม่ได้เซ็นรับรอง เมื่อ Windows เตือนให้กด *ข้อมูลเพิ่มเติม* (More info) แล้วกด *เรียกใช้ต่อไป* (Run anyway) · ควรมี [Git สำหรับ Windows](https://git-scm.com/downloads/win) ถ้าไม่มี AI ใช้ PowerShell · บน Windows ไม่มี sandbox จึงถามก่อนรันคำสั่งมากกว่าบน Linux

เปิดครั้งแรก Kit ดาวน์โหลด Claude Code จาก npm ครั้งเดียว ราว 170 MB แล้วให้วางคีย์ API ของคุณ เช่นจาก [OpenRouter](https://openrouter.ai/keys) หรือเลือกโมเดลที่รันในเครื่อง

## ใหม่ในรุ่นนี้

- ตัวติดตั้งสำหรับ Linux และ Windows พร้อมเมนูคลิกขวาที่โฟลเดอร์ (Nemo และ File Explorer)
- พิมพ์สั่งเพิ่มได้ระหว่างที่ AI ทำงาน
- ตั้งวงเงินต่อเดือน เมื่อใช้ครบ Kit หยุดส่งคำขอที่มีค่าใช้จ่าย
- สำเนาแชตทุกวันไปโฟลเดอร์ที่เลือก เก็บย้อนหลัง 14 วัน และกู้คืนได้

ตรวจไฟล์ที่ดาวน์โหลดได้จาก `SHA256SUMS`

---

*First release with installers for Linux and Windows. Kit is a desktop chat with AI models that can also work on the code in your folders; the interface is in Thai. The Windows installer is not signed yet: choose “More info”, then “Run anyway”. You need your own API key, or a model on your computer.*
