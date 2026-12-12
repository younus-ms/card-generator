# مواصفات الأكواد وملف الاستيراد

الملف ده للمطوّر اللي هيستقبل الكروت في تطبيق تاني (مدرّبي، الدعم الفني، قراءة، أو أي تطبيق جديد).

## 1) الكود القصير (25 خانة)

```
XXXXX-XXXXX-XXXXX-XXXXX-XXXXX
```

- الأبجدية (Crockford base32): `0123456789ABCDEFGHJKMNPQRSTVWXYZ` — 32 رمز، بدون `I` و`L` و`O` و`U`.
- أول 24 رمز عشوائي آمن من `crypto.randomBytes` = **120 بت**.
- الرمز 25 هو **خانة تحقق**: `sum(index_i * (i زوجي ? 1 : 2)) mod 32`، حيث `index_i` هو ترتيب الرمز في الأبجدية.
  بتكشف أي حرف غلط وأي تبديل بين حرفين متجاورين.

قبل التحقق: شيل المسافات والشرطات، حوّل لحروف كبيرة، وبدّل `O→0` و`I/L→1` و`U→V`.
بعد كده احسب `sha256` للكود المطبّع وابحث عنه في الهاشات اللي جاية من الملف الموقّع.

## 2) الكود الموقّع أوفلاين (127 حرف)

```
base32( payload[15] || signature[64] )
```

| الجزء | البايتات | المعنى |
|---|---|---|
| version | 1 | حاليًا `2` |
| productTag | 2 | أول بايتين من `sha256(publicKey SPKI DER)` |
| valueMinor | 4 | القيمة بأصغر وحدة (قروش/سنت) — big endian |
| expiryDays | 2 | عدد الأيام من تاريخ التوليد (0 = بدون انتهاء) — big endian |
| random | 6 | عشوائي آمن |
| signature | 64 | توقيع **Ed25519** على الـ 15 بايت حمولة |

التحقق في التطبيق الأوفلاين:

1. فك base32 (نفس الأبجدية)، لازم الطول 79 بايت بالظبط.
2. تحقق من التوقيع على أول 15 بايت بمفتاح المشروع العام (SPKI DER base64).
3. اقرأ القيمة والانتهاء من الحمولة، وتأكد إن `productTag` بتاع المشروع ده.

## 3) ملف الاستيراد الموقّع (`manifest.json`)

```json
{
  "format": "cardgen-batch",
  "version": 2,
  "product": {
    "nameEn": "Mudarribi", "nameAr": "مدرّبي", "prefix": "MUD",
    "codeType": "short", "currency": "USD",
    "publicKey": "<SPKI DER base64>", "fingerprint": "<sha256 أول 32 hex>"
  },
  "batch": {
    "id": "b...", "name": "عرض نوفمبر", "valueMinor": 5000, "currency": "USD",
    "expiryDate": "2027-12-31", "count": 6, "createdAt": "2026-12-12T16:05:00.000Z"
  },
  "cards": [{ "serial": "MUD-0001-00001", "hash": "<sha256 hex>", "last4": "HD0B", "status": "active" }],
  "cardsDigest": "<sha256 hex>",
  "signature": "<base64 ed25519>"
}
```

**الملف فيه هاشات بس، مفيش أي كود صالح** — فلو السيرفر اتخترق، اللي بيتسرق ملفات مش كروت.

### حساب التوقيع

```
cardsDigest = sha256( cards.map(c => c.serial + ":" + c.hash).join("\n") )

signed = [
  "cardgen-batch-v2",
  batch.id,
  product.prefix,
  product.codeType,
  product.publicKey,
  String(batch.valueMinor),
  batch.currency,
  batch.expiryDate || "",
  String(batch.count),
  batch.createdAt,
  cardsDigest
].join("\n")

signature = ed25519_sign(privateKey, utf8(signed))   // base64
```

### التحقق (Node.js)

```js
const crypto = require('crypto');

function verifyManifest(m) {
  const digest = crypto.createHash('sha256')
    .update(m.cards.map(c => c.serial + ':' + c.hash).join('\n'), 'utf8').digest('hex');
  if (digest !== m.cardsDigest) return { ok: false, reason: 'cards_modified' };
  const signed = [
    'cardgen-batch-v2', m.batch.id, m.product.prefix, m.product.codeType,
    m.product.publicKey, String(m.batch.valueMinor), m.batch.currency,
    m.batch.expiryDate || '', String(m.batch.count), m.batch.createdAt, digest
  ].join('\n');
  const key = crypto.createPublicKey({ key: Buffer.from(m.product.publicKey, 'base64'), format: 'der', type: 'spki' });
  return crypto.verify(null, Buffer.from(signed, 'utf8'), key, Buffer.from(m.signature, 'base64'))
    ? { ok: true } : { ok: false, reason: 'bad_signature' };
}
```

جاهز للاستخدام: `node tools/verify-import.js path/to/import.json`

### الشحن في التطبيق

1. تحقق من التوقيع (فوق).
2. أول مرة للمشروع: قارن `fingerprint` ببصمة المفتاح اللي عندك، واعتمدها.
3. لما العميل يدخل كود: طبّعه، احسب `sha256`، دوّر عليه في `cards[].hash`.
4. لو موجود وحالته `active` (ومش منتهي): اشحن القيمة، وحدّث حالته محليًا لمنع الاستخدام مرتين.

## 4) ملفات التصدير

| الملف | الأعمدة |
|---|---|
| `*.csv` (UTF-8 BOM) | serial, code, value, currency, expiry, status, product_en, product_ar, batch, created_at |
| `*-status.csv` | serial, last4, value, currency, expiry, status, used_at, note, batch |
| `*.xlsx` | شيت **Cards** (Serial, Code, Value, Currency, Expiry, Status, Last 4) + شيت **Batch** (بيانات الدفعة) |

## 5) السجلات

`data/logs/events-YYYY-MM-DD.jsonl` — سطر لكل حدث:

```json
{"ts":"2026-12-12T16:05:00.000Z","seq":12,"level":"info","category":"batch",
 "action":"batch.created","actor":"operator","details":{"count":6,"product":"Mudarribi"},
 "prev":"<hash السطر السابق>","hash":"<sha256(prev + '|' + JSON([ts,seq,level,category,action,actor,details]))>"}
```

سطر `app.started` أول كل تشغيل بيمثل بداية سلسلة جديدة، والسلسلة بتتكمل بين التشغيلات.
