<div dir="rtl">

# مولد كروت الشحن الموحّد (CardGen)

</div>

# CardGen Unified

> **توليد وإدارة كروت الشحن والاشتراكات بدون إنترنت، بخزنة مشفّرة.**
>
> Generate and manage recharge and subscription cards offline, with an encrypted vault.

<div dir="rtl">

## عن المشروع

برنامج أوفلاين لتوليد كروت الشحن والاشتراكات وتتبع استخدامها: دفعات كروت لكل مشروع، قيم وعملات، خزنة مشفّرة بكلمة مرور، نسخ احتياطي تلقائي، وسجل استخدام. بيشتغل على `127.0.0.1` بدون إنترنت ولا مكتبات خارجية. موجّه لأصحاب المتاجر والخدمات اللي بيبيعوا كروت أو أكواد اشتراك وبيحتاجوا تتبعها بدون نظام كبير.

</div>

## About

An offline tool to generate recharge and subscription cards and track their use: card batches per project, values and currencies, a password-encrypted vault, automatic backups, and a usage log. It runs on `127.0.0.1` with no internet and no external libraries. For shop and service owners who sell cards or subscription codes and need to track them without a big system.

<div dir="rtl">

## لقطات من التطبيق

</div>

<table>
<tr><td align="center"><img src="docs/screenshots/01-vault-setup.png" width="440" alt="Vault setup"><br><sub>إنشاء الخزنة · Vault setup</sub></td><td align="center"><img src="docs/screenshots/02-dashboard.png" width="440" alt="Dashboard"><br><sub>اللوحة · Dashboard</sub></td></tr>
<tr><td align="center"><img src="docs/screenshots/03-generate.png" width="440" alt="New card batch"><br><sub>دفعة كروت جديدة · New card batch</sub></td><td align="center"><img src="docs/screenshots/04-history.png" width="440" alt="History"><br><sub>السجل · History</sub></td></tr>
<tr><td align="center"><img src="docs/screenshots/05-mobile.png" width="440" alt="Mobile view"><br><sub>على الموبايل · Mobile view</sub></td><td></td></tr>
</table>

<div dir="rtl">

## المزايا

- دفعات كروت لكل مشروع بعدد وقيمة وعملة
- خزنة مشفّرة AES-256-GCM بكلمة مرور
- قفل يدوي وقفل تلقائي عند الخمول
- نسخ احتياطي تلقائي واستعادة
- سجل استخدام وتتبع حالة كل كرت
- واجهة عربي/إنجليزي وبدون إنترنت

</div>

## Features

- Card batches per project with count, value and currency
- An AES-256-GCM vault protected by a password
- Manual lock and idle auto-lock
- Automatic backups and restore
- Usage log and per-card status
- Arabic/English UI, fully offline

<div dir="rtl">

## التشغيل

</div>

```bash
node main.js            # http://127.0.0.1:4200
node main.js --port 4300 --data-dir ./data
```

<div dir="rtl">

أول تشغيل بيطلب كلمة مرور للخزنة (٨ حروف أو أكثر)؛ من غيرها الأكواد لا يمكن استعادتها.

</div>

First run asks for a vault password (8+ characters); without it the codes cannot be recovered.

## Tech stack

Node.js (no external libraries), HTML/CSS/JavaScript, JSON storage

---

<div dir="rtl">

التوثيق التفصيلي السابق (واجهات API، الأمان، تفاصيل البناء) محفوظ كما هو في [`docs/README-full.md`](docs/README-full.md).

</div>

**Full previous documentation** (API, security notes, build details) is preserved in [`docs/README-full.md`](docs/README-full.md).

---

<div dir="rtl">

الملفات التنفيذية الجاهزة (APK / HTML مبني / ZIP) تُطلب من صاحب المشروع.

</div>
