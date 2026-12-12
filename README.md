# مولد كروت الشحن الموحّد (CardGen) / CardGen Unified

![screenshot](docs/screenshot.png)

---

## العربية

### ما هو المشروع

برنامج أوفلاين لتوليد وإدارة كروت الشحن والاشتراكات، مع تتبع الاستخدام. Node.js بس، بدون أي مكتبة خارجية وبدون إنترنت، بيفتح على `http://127.0.0.1:4200`.

الصورة اللي فوق من التشغيل الفعلي: نافذة «دفعة جديدة» بعد فتح الخزنة، وفيها المشروع (قراءة، مدرّبي، الدعم الفني) وعدد الكروت والقيمة والعملة.

### اللي بيعمل

- مشاريع متعددة بمفاتيح منفصلة (قراءة، مدرّبي، الدعم الفني)، وإضافة مشروع جديد بمفتاح Ed25519 خاص بيه.
- توليد دفعات: اسم، عدد لحد 5000، قيمة، عملة، تاريخ انتهاء، ملاحظة، وسريال متسلسل لكل كارت.
- نوعين كود: كود قصير 25 خانة في 5 مجموعات بـ 120 بت عشوائية آمنة وخانة تحقق، وكود موقّع أوفلاين 127 حرف بتوقيع Ed25519.
- تصدير: CSV بـ BOM للعربي في Excel، وملف Excel `.xlsx` بشيتين، وملف استيراد موقّع، وملف حالة الكروت.
- صور كروت PNG لكل كارت، والدفعة كلها ZIP، وطباعة A4 (كارت 85.6×54 مم، 2 في الصف).
- خزنة AES-256-GCM بمفتاح من scrypt، نسخ احتياطية تلقائية، تغيير كلمة سر، قفل يدوي وقفل تلقائي بعد سكون.
- الأكواد بتظهر وقت الإنشاء، وافتراضيًا بيتخزن هاش SHA-256 بس، مع خيار «احتفظ بالأكواد مشفّرة».
- سجلات JSONL يومية بسلسلة بصمات SHA-256، وتصدير، وفحص سلامة بيكشف أي تعديل.
- عربي وإنجليزي مع لغة افتراضية من الإعدادات، وتحقق من كارت من داخل البرنامج.

### التشغيل

المتطلب: Node.js 18 أو أحدث. مافيش `npm install`.

```bash
node main.js                # ثم افتح http://127.0.0.1:4200
node main.js --port 4300    # بورت تاني
npm test                    # 40 اختبار
```

أول تشغيل بيطلب كلمة سر للخزنة (8 حروف أو أكتر). لو نسيتها ما فيش استرجاع للأكواد.

### اللي اتجرّب واللي ما اتجرّبش

اتجرّب هنا في 12 ديسمبر 2026 على Node 22.24 لينكس:

- `npm test`: 40 اختبار ناجح، 0 فاشل.
- تشغيل `node main.js --port 4200`، إنشاء الخزنة، وفتح نافذة دفعة جديدة، وتصويرها. الصورة فوق من الجلسة دي.

ما اتجرّبش (زي ما هو مكتوب في `SUMMARY-AR.md`):

- الطباعة على طابعة حقيقية، اتعرض شكل صفحة الطباعة على الشاشة بس.
- QR بكاميرا موبايل حقيقية، اتفك بماسح zxing من صور الكروت.
- فتح ملف Excel في Excel نفسه، الملف اتفحص إنه ZIP/XML سليم بس.
- نسخة ويندوز exe، خطوات البناء في `docs/BUILD-WINDOWS.md` وما اتنفذتش هنا.
- متصفحات غير Chrome/Edge، وشاشة لمس.
- دفعة 5000 كارت مرة واحدة، اتجرّب لحد 300 في الاختبارات الآلية.

### الملفات الجاهزة على Drive

https://drive.google.com/drive/folders/1FdMw-cCvz7b4AtrEDPT7D8s9dhYMkQH5

- `CardGen-Unified-v2.0.zip` نسخة كاملة

---

## English

### What this is

An offline generator and manager for prepaid and subscription cards, with usage tracking. Node.js only, no external packages, no internet, served at `http://127.0.0.1:4200`.

The image above is a real run: the new batch dialog after unlocking the vault, with the project (reading, training, support), card count, value and currency.

### What works

- Multiple projects with separate keys (reading, training, support), and new projects with their own Ed25519 key.
- Batch generation: name, count up to 5000, value, currency, expiry date, note, and a serial number per card.
- Two code types: a 25-character short code in five groups with 120 bits of secure randomness and a check character, and a 127-character offline-signed code with an Ed25519 signature.
- Exports: CSV with a BOM for Arabic in Excel, a two-sheet `.xlsx`, a signed import file, and a card status file.
- Card images as PNG per card, the whole batch as ZIP, and A4 print sheets (85.6×54 mm cards, two per row).
- A vault with AES-256-GCM and a scrypt-derived key, automatic backups, password change, manual lock and idle auto-lock.
- Codes are shown when created. By default only a SHA-256 hash is stored, with an option to keep the codes encrypted for re-export.
- Daily JSONL logs with a SHA-256 hash chain, export, and an integrity check that detects tampering.
- Arabic and English with a configurable default language, plus in-app card verification.

### How to run

Requirement: Node.js 18 or newer. No `npm install`.

```bash
node main.js                # then open http://127.0.0.1:4200
node main.js --port 4300    # another port
npm test                    # 40 tests
```

The first run asks for a vault password (8 characters or more). If it is lost, the codes cannot be recovered.

### What was tested and what was not

Tested here on December 12, 2026, on Node 22.24 on Linux:

- `npm test`: 40 tests passed, 0 failed.
- Ran `node main.js --port 4200`, created the vault, opened the new batch dialog and captured it. The image above is that session.

Not tested (as stated in `SUMMARY-AR.md`):

- Printing on a real printer; only the print sheet layout on screen was checked.
- Scanning the QR with a real phone camera; it was decoded with zxing from card images.
- Opening the `.xlsx` in Excel itself; the file was only checked to be valid ZIP/XML.
- The Windows exe build. The steps are in `docs/BUILD-WINDOWS.md` and were not run here.
- Browsers other than Chrome and Edge, and touch screens.
- A 5000-card batch; automated tests went up to 300 cards.

### Files on Drive

https://drive.google.com/drive/folders/1FdMw-cCvz7b4AtrEDPT7D8s9dhYMkQH5

- `CardGen-Unified-v2.0.zip`: the full build
