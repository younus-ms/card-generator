# بناء نسخة ويندوز (exe)

البرنامج بيشتغل مباشرة بـ `node main.js` أو `start.bat` على أي جهاز عليه Node.js 18+.
لو عايز ملف exe مستقل من غير ما تحتاج Node على جهاز المستخدم، فيه طريقتين.

> **ملاحظة صريحة:** الخطوات دي **ما اتنفذتش ولا اتحققت** أثناء بناء النسخة دي
> (البيئة اللي اتبنى فيها البرنامج كانت Linux). جرّبها على جهاز ويندوز.

## الطريقة 1: Node SEA (الطريقة الرسمية)

```
node --experimental-sea-config sea-config.json
node -e "require('fs').copyFileSync(process.execPath,'CardGenerator.exe')"
npx postject CardGenerator.exe NODE_SEA_BLOB sea-prep.blob --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
```

`sea-config.json`:

```json
{ "main": "main.js", "output": "sea-prep.blob", "disableExperimentalSEAWarning": true }
```

SEA بيضمّ `main.js` بس، فخلي مجلد `src` و`public` جنب الـ exe (البرنامج بيقرأ منهم نسبيًا).

## الطريقة 2: pkg (أسهل)

```
npm i -g pkg
pkg main.js --targets node18-win-x64 --output CardGenerator.exe
```

`pkg` بيضمّ `src` تلقائيًا لأنه `require`. لازم تضيف `public/` في `pkg.assets`:

```json
"pkg": { "assets": ["public/**/*"] }
```

## بعد البناء

- شغّل `CardGenerator.exe`، افتح `http://127.0.0.1:4200`.
- بيانات الخزنة بتتحفظ في مجلد `data` جنب الـ exe.
- الـ exe غير موقّع، فـ SmartScreen هيحذّر أول تشغيل («More info ← Run anyway»).
- جرّب على جهاز ويندوز نضيف من غير Node مثبت.
