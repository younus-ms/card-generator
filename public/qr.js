/*
 * Minimal QR Code encoder (byte mode, error correction level M, versions 1-10).
 * No dependencies, runs in the browser and in Node (for tests).
 * Used to put a scannable copy of each card code on the exported card image.
 */
(function (global) {
  'use strict';

  var EXP = new Uint8Array(512);
  var LOG = new Uint8Array(256);
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  // level M: [totalCodewords, ecPerBlock, blocks1, dataPerBlock1, blocks2, dataPerBlock2]
  var ECC_M = {
    1: [26, 10, 1, 16, 0, 0],
    2: [44, 16, 1, 28, 0, 0],
    3: [70, 26, 1, 44, 0, 0],
    4: [100, 18, 2, 32, 0, 0],
    5: [134, 24, 2, 43, 0, 0],
    6: [172, 16, 4, 27, 0, 0],
    7: [196, 18, 4, 31, 0, 0],
    8: [242, 22, 2, 38, 2, 39],
    9: [292, 22, 3, 36, 2, 37],
    10: [346, 26, 4, 43, 1, 44]
  };

  var ALIGN = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
    7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]
  };

  var ECC_FORMAT_BITS_M = 0; // L=1, M=0, Q=3, H=2

  function dataCodewords(version) {
    var t = ECC_M[version];
    return t[2] * t[3] + t[4] * t[5];
  }

  function utf8Bytes(text) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text);
    var s = unescape(encodeURIComponent(text));
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  function rsDivisor(degree) {
    var result = [];
    for (var i = 0; i < degree - 1; i++) result.push(0);
    result.push(1); // monic, highest degree first
    var root = 1;
    for (var d = 0; d < degree; d++) {
      for (var j = 0; j < result.length; j++) {
        result[j] = gfMul(result[j], root);
        if (j + 1 < result.length) result[j] ^= result[j + 1];
      }
      root = gfMul(root, 2);
    }
    return result;
  }

  function rsRemainder(data, divisor) {
    var result = divisor.map(function () { return 0; });
    for (var i = 0; i < data.length; i++) {
      var factor = data[i] ^ result.shift();
      result.push(0);
      for (var j = 0; j < divisor.length; j++) result[j] ^= gfMul(divisor[j], factor);
    }
    return result;
  }

  function getBit(x, i) {
    return ((x >>> i) & 1) !== 0;
  }

  function encode(text, opts) {
    opts = opts || {};
    var bytes = utf8Bytes(String(text));
    var version = opts.version || 0;
    var minVersion = opts.minVersion || 1;
    var maxVersion = opts.maxVersion || 10;

    function capacityBits(v) { return dataCodewords(v) * 8; }
    function neededBits(v) {
      var countBits = v <= 9 ? 8 : 16;
      return 4 + countBits + bytes.length * 8;
    }

    if (!version) {
      for (var v = minVersion; v <= maxVersion; v++) {
        if (neededBits(v) <= capacityBits(v)) { version = v; break; }
      }
    }
    if (!version) throw new Error('QR: data too long for versions up to ' + maxVersion);
    if (neededBits(version) > capacityBits(version)) throw new Error('QR: data too long for version ' + version);

    var bits = [];
    function append(val, len) {
      for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    }
    append(4, 4);
    append(bytes.length, version <= 9 ? 8 : 16);
    for (var i = 0; i < bytes.length; i++) append(bytes[i], 8);
    var capacity = capacityBits(version);
    append(0, Math.min(4, capacity - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);
    var padBytes = [0xec, 0x11];
    var padIndex = 0;
    while (bits.length < capacity) append(padBytes[padIndex++ % 2], 8);
    var dataCw = [];
    for (var b = 0; b < bits.length; b += 8) {
      var byteVal = 0;
      for (var k = 0; k < 8; k++) byteVal = (byteVal << 1) | bits[b + k];
      dataCw.push(byteVal);
    }

    var t = ECC_M[version];
    var ecLen = t[1];
    var blocks = [];
    var offset = 0;
    var spec = [[t[2], t[3]], [t[4], t[5]]];
    for (var g = 0; g < 2; g++) {
      for (var bi = 0; bi < spec[g][0]; bi++) {
        var dLen = spec[g][1];
        var dat = dataCw.slice(offset, offset + dLen);
        offset += dLen;
        var div = rsDivisor(ecLen);
        blocks.push({ data: dat, ec: rsRemainder(dat, div) });
      }
    }
    var maxData = Math.max.apply(null, blocks.map(function (x) { return x.data.length; }));
    var out = [];
    for (var c = 0; c < maxData; c++) {
      for (var bl = 0; bl < blocks.length; bl++) {
        if (c < blocks[bl].data.length) out.push(blocks[bl].data[c]);
      }
    }
    for (var e = 0; e < ecLen; e++) {
      for (var bl2 = 0; bl2 < blocks.length; bl2++) out.push(blocks[bl2].ec[e]);
    }

    var size = 17 + 4 * version;
    var modules = [];
    var isFunction = [];
    for (var r = 0; r < size; r++) {
      modules.push(new Array(size).fill(false));
      isFunction.push(new Array(size).fill(false));
    }
    function setFn(col, row, dark) {
      if (col < 0 || row < 0 || col >= size || row >= size) return;
      modules[row][col] = !!dark;
      isFunction[row][col] = true;
    }

    // timing patterns first, finders overwrite the parts that cross them
    for (var ti = 0; ti < size; ti++) {
      setFn(6, ti, ti % 2 === 0);
      setFn(ti, 6, ti % 2 === 0);
    }

    function drawFinder(cx, cy) {
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          var dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFn(cx + dx, cy + dy, dist !== 2 && dist !== 4);
        }
      }
    }
    drawFinder(3, 3);
    drawFinder(size - 4, 3);
    drawFinder(3, size - 4);

    var alignPos = ALIGN[version];
    for (var ai = 0; ai < alignPos.length; ai++) {
      for (var aj = 0; aj < alignPos.length; aj++) {
        var ax = alignPos[ai];
        var ay = alignPos[aj];
        if ((ax === 6 && ay === 6) || (ax === 6 && ay === size - 7) || (ax === size - 7 && ay === 6)) continue;
        for (var dy2 = -2; dy2 <= 2; dy2++) {
          for (var dx2 = -2; dx2 <= 2; dx2++) {
            setFn(ax + dx2, ay + dy2, Math.max(Math.abs(dx2), Math.abs(dy2)) !== 1);
          }
        }
      }
    }

    for (var fi = 0; fi <= 8; fi++) {
      if (fi !== 6) { setFn(8, fi, false); setFn(fi, 8, false); }
    }
    for (var fj = 0; fj < 8; fj++) setFn(size - 1 - fj, 8, false);
    for (var fk = 0; fk < 8; fk++) setFn(8, size - 1 - fk, false);
    setFn(8, size - 8, true);

    if (version >= 7) {
      var vbits = versionInfoBits(version);
      for (var vi = 0; vi < 18; vi++) {
        var bit = getBit(vbits, vi);
        var a = size - 11 + (vi % 3);
        var bb = Math.floor(vi / 3);
        setFn(a, bb, bit);
        setFn(bb, a, bit);
      }
    }

    var bitIndex = 0;
    var totalBits = out.length * 8;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var jj = 0; jj < 2; jj++) {
          var x = right - jj;
          var upward = ((right + 1) & 2) === 0;
          var y = upward ? size - 1 - vert : vert;
          if (!isFunction[y][x] && bitIndex < totalBits) {
            var byteIdx = bitIndex >>> 3;
            modules[y][x] = getBit(out[byteIdx], 7 - (bitIndex & 7));
            bitIndex++;
          }
        }
      }
    }

    var chosenMask = opts.mask;
    if (chosenMask === undefined || chosenMask === null || chosenMask < 0) {
      var best = null;
      for (var m = 0; m < 8; m++) {
        applyMask(modules, isFunction, size, m);
        drawFormat(modules, isFunction, size, m, setFn);
        var score = penalty(modules, size);
        applyMask(modules, isFunction, size, m);
        if (!best || score < best.score) best = { mask: m, score: score };
      }
      chosenMask = best.mask;
    }
    applyMask(modules, isFunction, size, chosenMask);
    drawFormat(modules, isFunction, size, chosenMask, setFn);

    return { version: version, size: size, modules: modules, mask: chosenMask };
  }

  function drawFormat(modules, isFunction, size, mask, setFn) {
    var data = (ECC_FORMAT_BITS_M << 3) | mask;
    var rem = data;
    for (var i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    var bits = ((data << 10) | rem) ^ 0x5412;
    for (var j = 0; j <= 5; j++) setFn(8, j, getBit(bits, j));
    setFn(8, 7, getBit(bits, 6));
    setFn(8, 8, getBit(bits, 7));
    setFn(7, 8, getBit(bits, 8));
    for (var k = 9; k < 15; k++) setFn(14 - k, 8, getBit(bits, k));
    for (var m2 = 0; m2 < 8; m2++) setFn(size - 1 - m2, 8, getBit(bits, m2));
    for (var n = 8; n < 15; n++) setFn(8, size - 15 + n, getBit(bits, n));
    setFn(8, size - 8, true);
  }

  function versionInfoBits(version) {
    var rem = version;
    for (var i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    return (version << 12) | rem;
  }

  function applyMask(modules, isFunction, size, mask) {
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        if (isFunction[y][x]) continue;
        var invert = false;
        switch (mask) {
          case 0: invert = (x + y) % 2 === 0; break;
          case 1: invert = y % 2 === 0; break;
          case 2: invert = x % 3 === 0; break;
          case 3: invert = (x + y) % 3 === 0; break;
          case 4: invert = (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0; break;
          case 5: invert = ((x * y) % 2) + ((x * y) % 3) === 0; break;
          case 6: invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break;
          case 7: invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0; break;
        }
        if (invert) modules[y][x] = !modules[y][x];
      }
    }
  }

  function penalty(modules, size) {
    var score = 0;
    for (var y = 0; y < size; y++) {
      var runColor = modules[y][0];
      var runLen = 1;
      for (var x = 1; x < size; x++) {
        if (modules[y][x] === runColor) runLen++;
        else {
          if (runLen >= 5) score += 3 + (runLen - 5);
          runColor = modules[y][x];
          runLen = 1;
        }
      }
      if (runLen >= 5) score += 3 + (runLen - 5);
    }
    for (var x2 = 0; x2 < size; x2++) {
      var c2 = modules[0][x2];
      var l2 = 1;
      for (var y2 = 1; y2 < size; y2++) {
        if (modules[y2][x2] === c2) l2++;
        else {
          if (l2 >= 5) score += 3 + (l2 - 5);
          c2 = modules[y2][x2];
          l2 = 1;
        }
      }
      if (l2 >= 5) score += 3 + (l2 - 5);
    }
    for (var y3 = 0; y3 < size - 1; y3++) {
      for (var x3 = 0; x3 < size - 1; x3++) {
        var c3 = modules[y3][x3];
        if (c3 === modules[y3][x3 + 1] && c3 === modules[y3 + 1][x3] && c3 === modules[y3 + 1][x3 + 1]) score += 3;
      }
    }
    var pat1 = [true, false, true, true, true, false, true, false, false, false, false];
    var pat2 = [false, false, false, false, true, false, true, true, true, false, true];
    function matches(get, start) {
      var ok1 = true, ok2 = true;
      for (var i = 0; i < 11; i++) {
        var v = get(start + i);
        if (v !== pat1[i]) ok1 = false;
        if (v !== pat2[i]) ok2 = false;
      }
      return ok1 || ok2;
    }
    for (var y4 = 0; y4 < size; y4++) {
      for (var x4 = 0; x4 <= size - 11; x4++) {
        if (matches(function (i) { return modules[y4][i]; }, x4)) score += 40;
      }
    }
    for (var x5 = 0; x5 < size; x5++) {
      for (var y5 = 0; y5 <= size - 11; y5++) {
        if (matches(function (i) { return modules[i][x5]; }, y5)) score += 40;
      }
    }
    var dark = 0;
    for (var y6 = 0; y6 < size; y6++) for (var x6 = 0; x6 < size; x6++) if (modules[y6][x6]) dark++;
    var total = size * size;
    var k = Math.floor(Math.abs(dark * 20 - total * 10) / total);
    score += k * 10;
    return score;
  }

  var api = { encode: encode, dataCodewords: dataCodewords, ECC_M: ECC_M };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.QR = api;
})(typeof window !== 'undefined' ? window : globalThis);
