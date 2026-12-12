/*
 * Card image renderer. Draws one prepaid card at 1012x638 (85.6 x 54 mm at
 * 300 dpi) in the design the owner picked: green gradient, gold frame, yellow
 * value badge, QR code, bilingual text.
 */
(function (global) {
  'use strict';

  var W = 1012;
  var H = 638;
  var GOLD = '#d9b64a';
  var DARK = '#06301f';
  var AR_FONT = '"Segoe UI", Tahoma, "Noto Sans Arabic", "Noto Naskh Arabic", Arial, sans-serif';
  var MONO = '"Cascadia Mono", Consolas, "Courier New", monospace';

  function roundRect(ctx, x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  function text(ctx, str, x, y, opts) {
    opts = opts || {};
    ctx.save();
    ctx.font = (opts.weight ? opts.weight + ' ' : '') + (opts.size || 16) + 'px ' + (opts.mono ? MONO : AR_FONT);
    ctx.fillStyle = opts.color || '#ffffff';
    ctx.textAlign = opts.align || 'right';
    ctx.textBaseline = opts.baseline || 'alphabetic';
    ctx.direction = opts.dir || 'rtl';
    if (opts.alpha !== undefined) ctx.globalAlpha = opts.alpha;
    ctx.fillText(str, x, y);
    ctx.restore();
  }

  function wrapMonospace(ctx, str, maxWidth, fontSize) {
    ctx.save();
    ctx.font = fontSize + 'px ' + MONO;
    var lines = [];
    var line = '';
    for (var i = 0; i < str.length; i++) {
      var test = line + str[i];
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = str[i];
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
    ctx.restore();
    return lines;
  }

  function fitCode(ctx, code, maxWidth, maxLines) {
    for (var size = 34; size >= 10; size -= 1) {
      var lines = wrapMonospace(ctx, code, maxWidth, size);
      if (lines.length <= maxLines) return { lines: lines, size: size };
    }
    return { lines: wrapMonospace(ctx, code, maxWidth, 10), size: 10 };
  }

  function drawQr(ctx, value, x, y, size) {
    var qr = global.QR.encode(value, {});
    var quiet = 2;
    var total = qr.size + quiet * 2;
    var cell = Math.floor(size / total);
    var drawSize = cell * total;
    var ox = x + Math.floor((size - drawSize) / 2);
    var oy = y + Math.floor((size - drawSize) / 2);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox, oy, drawSize, drawSize);
    ctx.fillStyle = DARK;
    for (var r = 0; r < qr.size; r++) {
      for (var c = 0; c < qr.size; c++) {
        if (qr.modules[r][c]) {
          ctx.fillRect(ox + (c + quiet) * cell, oy + (r + quiet) * cell, cell, cell);
        }
      }
    }
    return qr;
  }

  function render(card) {
    var canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas.getContext('2d');

    var bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#12724b');
    bg.addColorStop(0.45, '#0a5136');
    bg.addColorStop(1, '#05301f');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    var glow = ctx.createRadialGradient(W * 0.85, -H * 0.2, 40, W * 0.85, -H * 0.2, H * 1.5);
    glow.addColorStop(0, 'rgba(255,255,255,0.16)');
    glow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.globalAlpha = 0.07;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    for (var i = 0; i < 7; i++) {
      ctx.beginPath();
      ctx.arc(W - 120, H - 40, 90 + i * 34, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    var frame = ctx.createLinearGradient(0, 0, W, H);
    frame.addColorStop(0, '#f7e3a1');
    frame.addColorStop(0.5, GOLD);
    frame.addColorStop(1, '#f7e3a1');
    ctx.strokeStyle = frame;
    ctx.lineWidth = 6;
    roundRect(ctx, 14, 14, W - 28, H - 28, 30);
    ctx.stroke();
    ctx.save();
    ctx.globalAlpha = 0.4;
    ctx.lineWidth = 1.5;
    roundRect(ctx, 31, 31, W - 62, H - 62, 22);
    ctx.stroke();
    ctx.restore();

    text(ctx, card.productAr || '', W - 64, 96, { size: 40, weight: '700', align: 'right', dir: 'rtl' });
    text(ctx, card.productEn || '', W - 64, 132, { size: 21, align: 'right', dir: 'ltr', color: 'rgba(233,246,238,0.82)' });

    var badgeX = 64;
    var badgeY = 46;
    var badgeW = 250;
    var badgeH = 122;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.28)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 4;
    var badge = ctx.createLinearGradient(badgeX, badgeY, badgeX, badgeY + badgeH);
    badge.addColorStop(0, '#ffe27a');
    badge.addColorStop(1, '#f0b429');
    ctx.fillStyle = badge;
    roundRect(ctx, badgeX, badgeY, badgeW, badgeH, 20);
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = 'rgba(120,86,0,0.25)';
    ctx.lineWidth = 1.5;
    roundRect(ctx, badgeX, badgeY, badgeW, badgeH, 20);
    ctx.stroke();

    text(ctx, 'قيمة الشحن', badgeX + badgeW / 2, badgeY + 32, { size: 14, weight: '600', align: 'center', dir: 'rtl', color: '#5b4200' });
    text(ctx, 'Value', badgeX + badgeW / 2, badgeY + 50, { size: 11, align: 'center', dir: 'ltr', color: 'rgba(91,66,0,0.75)' });
    text(ctx, card.valueText, badgeX + badgeW / 2, badgeY + 96, { size: 40, weight: '700', align: 'center', dir: 'ltr', color: '#3a2a00' });
    text(ctx, card.currency || '', badgeX + badgeW / 2, badgeY + 116, { size: 13, weight: '600', align: 'center', dir: 'ltr', color: 'rgba(58,42,0,0.8)' });

    ctx.save();
    ctx.strokeStyle = 'rgba(247,227,161,0.45)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(64, 186);
    ctx.lineTo(W - 64, 186);
    ctx.stroke();
    ctx.restore();

    var panelX = 64;
    var panelY = 204;
    var panelW = 620;
    var panelH = 196;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.22)';
    ctx.shadowBlur = 12;
    ctx.fillStyle = 'rgba(255,255,255,0.97)';
    roundRect(ctx, panelX, panelY, panelW, panelH, 16);
    ctx.fill();
    ctx.restore();

    text(ctx, 'كود الكارت', panelX + panelW - 20, panelY + 30, { size: 13, weight: '600', align: 'right', dir: 'rtl', color: '#5b6b62' });
    text(ctx, 'Card code', panelX + 20, panelY + 30, { size: 11, align: 'left', dir: 'ltr', color: '#8a9a91' });

    var fitted = fitCode(ctx, card.code, panelW - 44, card.codeType === 'long' ? 3 : 1);
    var lineHeight = Math.round(fitted.size * 1.34);
    var blockHeight = fitted.lines.length * lineHeight;
    var startY = panelY + 34 + Math.max(10, (panelH - 50 - blockHeight) / 2) + fitted.size;
    ctx.save();
    ctx.font = fitted.size + 'px ' + MONO;
    ctx.fillStyle = '#0b3d29';
    ctx.textAlign = 'left';
    ctx.direction = 'ltr';
    ctx.textBaseline = 'alphabetic';
    for (var li = 0; li < fitted.lines.length; li++) {
      ctx.fillText(fitted.lines[li], panelX + 22, startY + li * lineHeight);
    }
    ctx.restore();

    var qrBoxX = 712;
    var qrBoxY = 204;
    var qrBoxSize = 196;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.22)';
    ctx.shadowBlur = 12;
    ctx.fillStyle = '#ffffff';
    roundRect(ctx, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 16);
    ctx.fill();
    ctx.restore();
    try {
      drawQr(ctx, card.code, qrBoxX + 10, qrBoxY + 10, qrBoxSize - 20);
    } catch (e) {
      /* code too long for the QR encoder: the text code is still on the card */
    }
    text(ctx, 'امسح الكود', qrBoxX + qrBoxSize / 2, qrBoxY + qrBoxSize + 22, { size: 13, align: 'center', dir: 'rtl', color: 'rgba(233,246,238,0.9)' });
    text(ctx, 'Scan to redeem', qrBoxX + qrBoxSize / 2, qrBoxY + qrBoxSize + 38, { size: 10.5, align: 'center', dir: 'ltr', color: 'rgba(233,246,238,0.6)' });

    text(ctx, 'امسح رمز QR جوه التطبيق، أو اكتب الكود في خانة الشحن.', W - 64, 470, { size: 16.5, align: 'right', dir: 'rtl', color: '#eefaf3' });
    text(ctx, 'Scan the QR code in the app, or type the code in the redeem field.', W - 64, 494, { size: 12.5, align: 'right', dir: 'ltr', color: 'rgba(233,246,238,0.7)' });

    ctx.save();
    ctx.strokeStyle = 'rgba(247,227,161,0.35)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(64, 528);
    ctx.lineTo(W - 64, 528);
    ctx.stroke();
    ctx.restore();

    text(ctx, 'S/N ' + card.serial, 64, 566, { size: 14.5, align: 'left', dir: 'ltr', color: 'rgba(233,246,238,0.92)', mono: true });
    text(ctx, card.expiry ? ('ينتهي ' + card.expiry) : 'بدون تاريخ انتهاء', W - 64, 566, { size: 14, align: 'right', dir: 'rtl', color: 'rgba(233,246,238,0.85)' });
    if (card.batchName) {
      text(ctx, card.batchName, W / 2, 566, { size: 12.5, align: 'center', dir: 'rtl', color: 'rgba(233,246,238,0.6)' });
    }
    text(ctx, 'CardGen Unified · cardgen', W - 64, 600, { size: 10.5, align: 'right', dir: 'ltr', color: 'rgba(233,246,238,0.38)' });

    return canvas;
  }

  function toBlob(canvas) {
    return new Promise(function (resolve) { canvas.toBlob(resolve, 'image/png'); });
  }

  global.CardRender = { render: render, toBlob: toBlob, W: W, H: H };
})(window);
