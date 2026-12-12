/* CardGen Unified - UI logic. All DOM built with textContent (no HTML injection). */
(function () {
  'use strict';

  var t = I18N.t;
  var state = {
    token: sessionStorage.getItem('cardgen.token') || null,
    data: null,
    lang: 'ar',
    lastBatch: null,
    currentBatch: null
  };

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /* ------------------------------------------------------------ utilities */

  function el(tag, props, children) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'text') node.textContent = v;
        else if (k === 'class') node.className = v;
        else if (k.indexOf('on') === 0) node.addEventListener(k.slice(2).toLowerCase(), v);
        else node.setAttribute(k, v);
      });
    }
    (children || []).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function money(minor) {
    return (Number(minor || 0) / 100).toFixed(2);
  }

  function fmtDate(iso, withTime) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    var locale = state.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
    var opts = { year: 'numeric', month: '2-digit', day: '2-digit' };
    if (withTime) { opts.hour = '2-digit'; opts.minute = '2-digit'; }
    return new Intl.DateTimeFormat(locale, opts).format(d);
  }

  function toast(msg, bad) {
    var root = $('#toast-root');
    var node = el('div', { class: 'toast' + (bad ? ' bad' : ''), text: msg });
    root.appendChild(node);
    setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 4200);
  }

  function presentCode(code, type) {
    if (!code) return '';
    var clean = String(code).toUpperCase().replace(/[\s\-_]/g, '');
    if (type === 'short') return clean.match(/.{1,5}/g).join('-');
    return clean;
  }

  function statusBadge(status) {
    var cls = status === 'active' ? 'ok' : status === 'used' ? 'info' : 'bad';
    return el('span', { class: 'badge ' + cls, text: t('status.' + status) });
  }

  /* ------------------------------------------------------------------ api */

  function api(path, opts) {
    opts = opts || {};
    var headers = { 'Accept': 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (state.token && !opts.noAuth) headers['X-CardGen-Token'] = state.token;
    return fetch(path, {
      method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'),
      headers: headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    }).then(function (res) {
      var type = res.headers.get('content-type') || '';
      if (type.indexOf('application/json') >= 0) {
        return res.json().then(function (data) {
          if (!res.ok) {
            var err = new Error(data.message || data.error || 'error');
            err.code = data.error;
            err.status = res.status;
            err.data = data;
            throw err;
          }
          return data;
        });
      }
      if (!res.ok) {
        var e = new Error('HTTP ' + res.status);
        e.status = res.status;
        throw e;
      }
      return res;
    });
  }

  function download(path, filename) {
    return fetch(path, { headers: { 'X-CardGen-Token': state.token } })
      .then(function (res) {
        if (!res.ok) {
          return res.json().then(function (d) { throw new Error(d.message || 'download failed'); });
        }
        var cd = res.headers.get('content-disposition') || '';
        var m = /filename="([^"]+)"/.exec(cd);
        return res.blob().then(function (blob) {
          saveBlob(blob, filename || (m ? m[1] : 'download'));
        });
      });
  }

  function saveBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = el('a', { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(url);
      if (a.parentNode) a.parentNode.removeChild(a);
    }, 1200);
  }

  /* --------------------------------------------------------------- screens */

  function setLang(lang, remember) {
    state.lang = lang;
    I18N.setLang(lang);
    if (remember) localStorage.setItem('cardgen.lang', lang);
    $('#lang-toggle').textContent = lang === 'ar' ? 'EN' : 'ع';
    $('#lock-lang').textContent = lang === 'ar' ? 'EN' : 'ع';
    if (state.data) {
      renderStats();
      renderBatches();
      renderProducts();
      renderSettings();
      if (state.currentBatch) openBatch(state.currentBatch, true);
    }
  }

  function showBoot() {
    $('#boot').hidden = false;
    $('#lock-screen').hidden = true;
    $('#app').hidden = true;
  }

  function showLock(mode) {
    $('#boot').hidden = true;
    $('#app').hidden = true;
    $('#lock-screen').hidden = false;
    var creating = mode === 'create';
    $('#confirm-wrap').hidden = !creating;
    $('#lang-wrap').hidden = !creating;
    $('#lock-submit').textContent = creating ? t('lock.create') : t('lock.unlock');
    $('#lock-hint').textContent = creating ? t('lock.hint') : '';
    $('#lock-password').value = '';
    $('#lock-confirm').value = '';
    $('#lock-error').textContent = '';
    $('#lock-password').focus();
  }

  function showApp() {
    $('#boot').hidden = true;
    $('#lock-screen').hidden = true;
    $('#app').hidden = false;
    var s = state.data && state.data.settings;
    $('#vault-state').textContent = s ? (state.lang === 'ar'
      ? 'مفتوحة · قفل تلقائي بعد ' + s.autoLockMinutes + ' دقيقة'
      : 'Unlocked · auto-lock after ' + s.autoLockMinutes + ' min') : '';
    $('#about-text').textContent = t('about.text');
  }

  /* ----------------------------------------------------------------- boot */

  function boot() {
    api('/api/state', { noAuth: true }).then(function (st) {
      var saved = localStorage.getItem('cardgen.lang');
      var lang = saved || (st.settings && st.settings.defaultLang) || 'ar';
      state.lang = lang;
      I18N.setLang(lang);
      $('#lang-toggle').textContent = lang === 'ar' ? 'EN' : 'ع';
      $('#lock-lang').textContent = lang === 'ar' ? 'EN' : 'ع';
      if (!st.initialized) return showLock('create');
      if (st.lockout && st.lockout.locked) {
        showLock('unlock');
        $('#lock-error').textContent = t('lock.lockedOut');
        return;
      }
      if (state.token) {
        return loadData().catch(function () {
          state.token = null;
          sessionStorage.removeItem('cardgen.token');
          showLock('unlock');
        });
      }
      showLock('unlock');
    }).catch(function (err) {
      $('#boot').hidden = true;
      showLock('unlock');
      $('#lock-error').textContent = err.message || t('err.generic');
    });
  }

  function loadData() {
    return api('/api/data').then(function (data) {
      state.data = data;
      showApp();
      renderStats();
      renderBatches();
      renderProducts();
      renderSettings();
      renderLogs();
    });
  }

  /* ---------------------------------------------------------------- stats */

  function renderStats() {
    var row = $('#stats-row');
    if (!row) return;
    clear(row);
    var st = (state.data && state.data.stats) || { batches: 0, cards: 0, used: 0, products: 0 };
    [['stats.batches', st.batches], ['stats.cards', st.cards], ['stats.used', st.used], ['stats.products', st.products]].forEach(function (pair) {
      row.appendChild(el('div', { class: 'stat' }, [
        el('div', { class: 'value', text: String(pair[1]) }),
        el('div', { class: 'label', text: t(pair[0]) })
      ]));
    });
  }

  /* --------------------------------------------------------------- batches */

  function renderBatches() {
    var tbody = $('#batch-table tbody');
    if (!tbody) return;
    clear(tbody);
    var batches = (state.data && state.data.batches) || [];
    if (!batches.length) {
      tbody.appendChild(el('tr', {}, [el('td', { colspan: '7', class: 'muted', text: t('batches.empty') })]));
      return;
    }
    batches.slice().reverse().forEach(function (b) {
      var status = el('span', {}, [
        el('span', { class: 'badge ok', text: String(b.active) + ' ' + t('status.active') }),
        document.createTextNode(' '),
        b.used ? el('span', { class: 'badge info', text: String(b.used) + ' ' + t('status.used') }) : null
      ]);
      tbody.appendChild(el('tr', {}, [
        el('td', {}, [el('strong', { text: b.name }), el('div', { class: 'muted tiny', text: b.prefix + '-' + String(b.seq).padStart(4, '0') })]),
        el('td', { text: (state.lang === 'ar' ? b.productNameAr : b.productNameEn) + ' · ' + t('codeType.' + b.codeType) }),
        el('td', { class: 'num', text: String(b.count) }),
        el('td', { class: 'num', text: money(b.valueMinor) + ' ' + b.currency }),
        el('td', {}, [status]),
        el('td', { class: 'tiny muted', text: fmtDate(b.createdAt, true) }),
        el('td', {}, [el('button', { class: 'ghost small', text: t('batches.open'), onclick: function () { openBatch(b.id); } })])
      ]));
    });
  }

  function openBatch(id, silent) {
    api('/api/batches/' + id).then(function (res) {
      state.currentBatch = id;
      $('#batch-list-view').hidden = true;
      $('#batch-detail-view').hidden = false;
      renderBatchDetail(res);
    }).catch(function (err) {
      if (!silent) toast(err.message || t('err.generic'), true);
    });
  }

  function renderBatchDetail(res) {
    var batch = res.batch;
    var codes = res.codes;
    $('#detail-title').textContent = batch.name;
    $('#detail-sub').textContent = (state.lang === 'ar' ? batch.productNameAr : batch.productNameEn) +
      ' · ' + t('codeType.' + batch.codeType) + ' · ' + batch.prefix + '-' + String(batch.seq).padStart(4, '0');

    var warn = $('#codes-warning');
    clear(warn);
    if (res.hasCodes) {
      warn.appendChild(el('div', { class: 'notice ok', text: res.codesStored ? t('batch.codesStored') : t('batch.codesWarning') }));
    } else {
      warn.appendChild(el('div', { class: 'notice warn', text: t('batch.noCodes') }));
    }

    // actions
    var actions = $('#detail-actions');
    clear(actions);
    if (res.hasCodes) {
      actions.appendChild(el('button', { class: 'ghost small', text: t('batch.exportCsv'), onclick: function () { download('/api/batches/' + batch.id + '/export.csv'); } }));
      actions.appendChild(el('button', { class: 'ghost small', text: t('batch.exportXlsx'), onclick: function () { download('/api/batches/' + batch.id + '/export.xlsx'); } }));
    }
    actions.appendChild(el('button', { class: 'ghost small', text: t('batch.exportManifest'), onclick: function () { download('/api/batches/' + batch.id + '/manifest.json'); } }));
    actions.appendChild(el('button', { class: 'ghost small', text: t('batch.exportStatus'), onclick: function () { download('/api/batches/' + batch.id + '/status.csv'); } }));
    if (res.hasCodes) {
      actions.appendChild(el('button', { class: 'primary small', text: t('batch.images'), onclick: function () { openImages(batch.id); } }));
    }

    var body = $('#detail-body');
    clear(body);

    var meta = el('div', { class: 'meta-grid' }, [
      metaBox(t('batches.col.count'), String(batch.count)),
      metaBox(t('batches.col.value'), money(batch.valueMinor) + ' ' + batch.currency),
      metaBox(t('batch.expiry'), batch.expiryDate || t('batch.noExpiry')),
      metaBox(t('batches.col.created'), fmtDate(batch.createdAt, true)),
      metaBox(t('products.fingerprint'), (batch.keyFingerprint || '').slice(0, 16) + '…', 'ltr'),
      metaBox(t('batches.col.status'), String(batch.cards.filter(function (c) { return c.status === 'active'; }).length) + ' ' + t('status.active'))
    ]);
    body.appendChild(meta);

    var table = el('table', { class: 'table' }, [
      el('thead', {}, [el('tr', {}, [
        el('th', { text: t('batch.col.serial') }),
        el('th', { text: t('batch.col.code') }),
        el('th', { text: t('batch.col.status') }),
        el('th', { text: t('batch.col.actions') })
      ])])
    ]);
    var tbody = el('tbody');
    batch.cards.forEach(function (card) {
      var codeText = codes && codes[card.serial] ? presentCode(codes[card.serial], batch.codeType) : '•••• ' + card.last4;
      var statusSelect = el('select', {
        class: 'small',
        onchange: function (ev) {
          var val = ev.target.value;
          api('/api/batches/' + batch.id + '/card-status', { body: { serial: card.serial, status: val } })
            .then(function () { toast(t('batch.statusChanged')); openBatch(batch.id, true); })
            .catch(function (err) { toast(err.message || t('err.generic'), true); });
        }
      }, ['active', 'used', 'void'].map(function (s) {
        return el('option', { value: s, selected: card.status === s ? 'selected' : null, text: t('status.' + s) });
      }));
      tbody.appendChild(el('tr', {}, [
        el('td', { class: 'mono', text: card.serial }),
        el('td', { class: 'code-cell', text: codeText }),
        el('td', {}, [statusBadge(card.status)]),
        el('td', {}, [statusSelect])
      ]));
    });
    table.appendChild(tbody);
    body.appendChild(el('div', { class: 'table-wrap' }, [table]));
  }

  function metaBox(k, v, dir) {
    return el('div', { class: 'meta' }, [
      el('div', { class: 'k', text: k }),
      el('div', { class: 'v' + (dir === 'ltr' ? ' ltr' : ''), text: v })
    ]);
  }

  /* ------------------------------------------------------- new batch modal */

  function newBatchModal() {
    var products = (state.data && state.data.products) || [];
    var currencies = (state.data && state.data.currencies) || ['EGP', 'USD'];
    var nameInput = el('input', { type: 'text', id: 'nb-name', maxlength: '120' });
    var productSelect = el('select', { id: 'nb-product' }, products.map(function (p) {
      return el('option', { value: p.id, text: (p.nameAr || p.nameEn) + ' — ' + p.nameEn + ' (' + t('codeType.' + p.codeType) + ')' });
    }));
    var countInput = el('input', { type: 'number', id: 'nb-count', min: '1', max: String((state.data && state.data.maxBatch) || 5000), value: '50' });
    var valueInput = el('input', { type: 'number', id: 'nb-value', min: '0.01', step: '0.01', value: '50' });
    var currencySelect = el('select', { id: 'nb-currency' }, currencies.map(function (c) {
      return el('option', { value: c, text: c });
    }));
    var expiryInput = el('input', { type: 'date', id: 'nb-expiry' });
    var noteInput = el('input', { type: 'text', id: 'nb-note', maxlength: '500' });
    var storeCheckbox = el('input', { type: 'checkbox', id: 'nb-store' });

    function syncCurrency() {
      var p = products.find(function (x) { return x.id === productSelect.value; });
      if (p && currencies.indexOf(p.currency) >= 0) currencySelect.value = p.currency;
    }
    productSelect.addEventListener('change', syncCurrency);
    syncCurrency();

    var error = el('p', { class: 'error' });

    var form = el('div', {}, [
      el('div', { class: 'form-grid' }, [
        el('label', { class: 'field' }, [el('span', { text: t('batch.name') }), nameInput]),
        el('label', { class: 'field' }, [el('span', { text: t('batch.product') }), productSelect]),
        el('label', { class: 'field' }, [el('span', { text: t('batch.count') }), countInput]),
        el('label', { class: 'field' }, [el('span', { text: t('batch.value') }), valueInput]),
        el('label', { class: 'field' }, [el('span', { text: t('batch.currency') }), currencySelect]),
        el('label', { class: 'field' }, [el('span', { text: t('batch.expiry') }), expiryInput])
      ]),
      el('label', { class: 'field' }, [el('span', { text: t('batch.note') }), noteInput]),
      el('label', { class: 'field' }, [
        el('span', {}, [storeCheckbox, document.createTextNode(' ' + t('batch.storeCodes'))]),
        el('span', { class: 'hint', text: t('batch.storeCodesHint') })
      ]),
      error
    ]);

    var submitBtn = el('button', { class: 'primary', text: t('batch.create') });
    var modal = openModal(t('batch.new.title'), form, [
      el('button', { class: 'ghost', text: t('common.cancel'), onclick: closeModal }),
      submitBtn
    ]);

    submitBtn.addEventListener('click', function () {
      error.textContent = '';
      var count = parseInt(countInput.value, 10);
      var value = Number(valueInput.value);
      if (!nameInput.value.trim()) { error.textContent = t('batch.name'); return; }
      if (!Number.isFinite(count) || count < 1) { error.textContent = t('batch.count'); return; }
      if (!Number.isFinite(value) || value <= 0) { error.textContent = t('batch.value'); return; }
      submitBtn.disabled = true;
      api('/api/batches', {
        body: {
          productId: productSelect.value,
          name: nameInput.value.trim(),
          count: count,
          valueMinor: Math.round(value * 100),
          currency: currencySelect.value,
          expiryDate: expiryInput.value || null,
          storeCodes: storeCheckbox.checked,
          note: noteInput.value.trim()
        }
      }).then(function (res) {
        closeModal();
        toast(t('batch.created', { n: res.batch.count }));
        return loadData().then(function () { openBatch(res.batch.id); });
      }).catch(function (err) {
        submitBtn.disabled = false;
        error.textContent = err.message || t('err.generic');
      });
    });
  }

  /* ------------------------------------------------------------- products */

  function renderProducts() {
    var wrap = $('#product-cards');
    if (!wrap) return;
    clear(wrap);
    var products = (state.data && state.data.products) || [];
    products.forEach(function (p) {
      var dl = el('dl', {}, [
        el('dt', { text: t('products.codeType') }), el('dd', { text: t('codeType.' + p.codeType) }),
        el('dt', { text: t('products.currency') }), el('dd', { text: p.currency }),
        el('dt', { text: t('products.prefix') }), el('dd', { text: p.prefix }),
        el('dt', { text: t('products.fingerprint') }), el('dd', { text: p.fingerprint })
      ]);
      wrap.appendChild(el('div', { class: 'product-card' }, [
        el('h3', { text: p.nameAr }),
        el('div', { class: 'en', text: p.nameEn }),
        dl,
        el('button', {
          class: 'ghost small',
          text: t('products.rotate'),
          onclick: function () {
            if (!window.confirm(t('products.rotateConfirm'))) return;
            api('/api/products/rotate', { body: { id: p.id } })
              .then(function () { toast(t('common.save')); return loadData(); })
              .catch(function (err) { toast(err.message || t('err.generic'), true); });
          }
        })
      ]));
    });
  }

  function newProductModal() {
    var nameAr = el('input', { type: 'text' });
    var nameEn = el('input', { type: 'text' });
    var codeType = el('select', {}, [
      el('option', { value: 'short', text: t('products.short') }),
      el('option', { value: 'long', text: t('products.long') })
    ]);
    var currency = el('select', {}, ((state.data && state.data.currencies) || ['EGP']).map(function (c) {
      return el('option', { value: c, text: c });
    }));
    var prefix = el('input', { type: 'text', maxlength: '4' });
    var note = el('input', { type: 'text', maxlength: '200' });
    var error = el('p', { class: 'error' });
    var form = el('div', {}, [
      el('div', { class: 'form-grid' }, [
        el('label', { class: 'field' }, [el('span', { text: t('products.nameAr') }), nameAr]),
        el('label', { class: 'field' }, [el('span', { text: t('products.nameEn') }), nameEn]),
        el('label', { class: 'field' }, [el('span', { text: t('products.codeType') }), codeType]),
        el('label', { class: 'field' }, [el('span', { text: t('products.currency') }), currency]),
        el('label', { class: 'field' }, [el('span', { text: t('products.prefix') }), prefix]),
        el('label', { class: 'field' }, [el('span', { text: t('products.note') }), note])
      ]),
      error
    ]);
    var save = el('button', { class: 'primary', text: t('common.save') });
    openModal(t('products.add'), form, [el('button', { class: 'ghost', text: t('common.cancel'), onclick: closeModal }), save]);
    save.addEventListener('click', function () {
      save.disabled = true;
      api('/api/products', {
        body: {
          nameAr: nameAr.value.trim(),
          nameEn: nameEn.value.trim(),
          codeType: codeType.value,
          currency: currency.value,
          prefix: prefix.value.trim(),
          note: note.value.trim()
        }
      }).then(function () {
        closeModal();
        return loadData();
      }).catch(function (err) {
        save.disabled = false;
        error.textContent = err.message || t('err.generic');
      });
    });
  }

  /* ---------------------------------------------------------------- images */

  function openImages(batchId) {
    api('/api/batches/' + batchId).then(function (res) {
      if (!res.codes) { toast(t('batch.noCodes'), true); return; }
      var batch = res.batch;
      var entries = batch.cards.filter(function (c) { return res.codes[c.serial]; }).map(function (c) {
        return { serial: c.serial, code: res.codes[c.serial] };
      });
      if (!entries.length) { toast(t('batch.noCodes'), true); return; }

      var previewWrap = el('div', { class: 'card-previews' });
      var hint = el('p', { class: 'muted small', text: t('image.hint') });
      var progress = el('p', { class: 'muted small' });
      var limit = 24;
      var body = el('div', {}, [hint, progress, previewWrap]);

      var zipBtn = el('button', { class: 'primary', text: t('batch.downloadZip') });
      var printBtn = el('button', { class: 'ghost', text: t('batch.print') });
      openModal(t('image.title') + ' — ' + batch.name, body, [
        el('button', { class: 'ghost', text: t('common.close'), onclick: closeModal }),
        printBtn, zipBtn
      ]);

      function cardFor(entry) {
        return {
          productAr: batch.productNameAr,
          productEn: batch.productNameEn,
          code: presentCode(entry.code, batch.codeType),
          codeType: batch.codeType,
          serial: entry.serial,
          valueText: money(batch.valueMinor),
          currency: batch.currency,
          expiry: batch.expiryDate || '',
          batchName: batch.name
        };
      }

      // previews (first N)
      entries.slice(0, limit).forEach(function (entry) {
        var canvas = CardRender.render(cardFor(entry));
        var cap = el('div', { class: 'cap' }, [
          el('span', { class: 'mono', text: entry.serial }),
          el('button', {
            class: 'ghost small', text: t('batch.downloadPng'),
            onclick: function () {
              CardRender.toBlob(canvas).then(function (blob) { saveBlob(blob, entry.serial + '.png'); });
            }
          })
        ]);
        previewWrap.appendChild(el('div', { class: 'card-preview' }, [canvas, cap]));
      });
      if (entries.length > limit) {
        progress.textContent = t('image.previewLimit', { n: limit, total: entries.length });
      }

      zipBtn.addEventListener('click', function () {
        zipBtn.disabled = true;
        var files = [];
        var i = 0;
        function step() {
          if (i >= entries.length) {
            var blob = ClientZip.zip(files);
            saveBlob(blob, batch.prefix + '-' + String(batch.seq).padStart(4, '0') + '-cards.zip');
            progress.textContent = '';
            zipBtn.disabled = false;
            return;
          }
          var entry = entries[i];
          var canvas = CardRender.render(cardFor(entry));
          CardRender.toBlob(canvas).then(function (blob) {
            return blob.arrayBuffer().then(function (buf) {
              files.push({ name: entry.serial + '.png', data: new Uint8Array(buf) });
              i++;
              if (i % 10 === 0 || i === entries.length) {
                progress.textContent = i + ' / ' + entries.length;
              }
              setTimeout(step, 0);
            });
          }).catch(function (err) {
            progress.textContent = err.message || t('err.generic');
            zipBtn.disabled = false;
          });
        }
        step();
      });

      printBtn.addEventListener('click', function () {
        var maxPrint = 400;
        var list = entries.slice(0, maxPrint);
        var area = $('#print-area');
        clear(area);
        var sheet = el('div', { class: 'print-sheet' });
        list.forEach(function (entry) {
          var canvas = CardRender.render(cardFor(entry));
          var img = el('img', { src: canvas.toDataURL('image/png'), alt: entry.serial });
          sheet.appendChild(el('div', { class: 'print-card' }, [img]));
        });
        area.appendChild(sheet);
        if (entries.length > maxPrint) {
          toast(state.lang === 'ar'
            ? 'الطباعة اتحددت في أول ' + maxPrint + ' كارت. اطبع الباقي من الدفعات.'
            : 'Print limited to the first ' + maxPrint + ' cards.', true);
        }
        setTimeout(function () { window.print(); }, 250);
      });
    }).catch(function (err) { toast(err.message || t('err.generic'), true); });
  }

  /* ----------------------------------------------------------------- modal */

  var modalNode = null;

  function openModal(title, body, actions) {
    closeModal();
    var box = el('div', { class: 'modal' }, [
      el('h2', { text: title }),
      body,
      el('div', { class: 'modal-actions' }, actions || [])
    ]);
    modalNode = el('div', { class: 'modal-backdrop' }, [box]);
    modalNode.addEventListener('click', function (ev) {
      if (ev.target === modalNode) closeModal();
    });
    $('#modal-root').appendChild(modalNode);
    return box;
  }

  function closeModal() {
    var root = $('#modal-root');
    clear(root);
    modalNode = null;
  }

  /* ----------------------------------------------------------------- verify */

  function doVerify() {
    var code = $('#verify-input').value.trim();
    var out = $('#verify-result');
    clear(out);
    if (!code) return;
    api('/api/verify', { body: { code: code } }).then(function (res) {
      var cls = res.found ? 'ok' : 'warn';
      var head = res.found ? t('verify.found') : t('verify.notFound');
      var rows = [];
      function row(k, v) {
        rows.push(el('div', { class: 'meta' }, [el('div', { class: 'k', text: k }), el('div', { class: 'v', text: String(v) })]));
      }
      row(t('verify.codeType'), res.codeType || '-');
      if (res.checksumValid !== null) row(t('verify.checksum'), res.checksumValid ? '✓' : '✗');
      if (res.signatureValid !== null) row(t('verify.signature'), res.signatureValid ? '✓' : '✗');
      if (res.product) row(t('verify.product'), res.product.nameAr + ' / ' + res.product.nameEn);
      if (res.card) {
        row(t('verify.serial'), res.card.serial);
        row(t('verify.status'), t('status.' + res.card.status));
      }
      if (res.batch) {
        row(t('verify.value'), money(res.batch.valueMinor) + ' ' + res.batch.currency);
        row(t('verify.batch'), res.batch.name);
        row(t('verify.expiry'), res.batch.expiryDate || t('batch.noExpiry'));
      }
      out.appendChild(el('div', { class: 'notice ' + cls, text: head }));
      out.appendChild(el('div', { class: 'meta-grid' }, rows));
    }).catch(function (err) { toast(err.message || t('err.generic'), true); });
  }

  /* ------------------------------------------------------------------- logs */

  function logFilters() {
    return {
      from: $('#log-from').value,
      to: $('#log-to').value,
      level: $('#log-level').value,
      category: $('#log-category').value,
      q: $('#log-q').value
    };
  }

  function logQuery() {
    var f = logFilters();
    var params = new URLSearchParams();
    Object.keys(f).forEach(function (k) { if (f[k]) params.set(k, f[k]); });
    return params.toString();
  }

  function renderLogs() {
    var tbody = $('#log-table tbody');
    if (!tbody) return;
    api('/api/logs?' + logQuery()).then(function (res) {
      clear(tbody);
      $('#log-count').textContent = t('logs.total') + ': ' + res.total;
      res.events.slice(0, 500).forEach(function (ev) {
        if (ev.corrupt) {
          tbody.appendChild(el('tr', {}, [el('td', { colspan: '4', class: 'error', text: 'corrupt line in ' + ev.file })]));
          return;
        }
        tbody.appendChild(el('tr', {}, [
          el('td', { class: 'tiny', text: fmtDate(ev.ts, true) }),
          el('td', {}, [el('span', { class: 'badge ' + (ev.level === 'error' ? 'bad' : ev.level === 'warn' ? 'warn' : 'info'), text: ev.level })]),
          el('td', { class: 'mono', text: ev.action }),
          (function () {
            var json = JSON.stringify(ev.details || {});
            return el('td', { class: 'tiny mono log-details', title: json, text: json.length > 180 ? json.slice(0, 180) + '…' : json });
          })()
        ]));
      });
    }).catch(function (err) { toast(err.message || t('err.generic'), true); });
  }

  function checkIntegrity() {
    api('/api/logs/integrity').then(function (res) {
      if (res.ok) {
        toast(t('logs.integrityOk', { n: res.checked }));
      } else {
        var b = res.brokenAt || {};
        toast(t('logs.integrityBad', { where: (b.file || '?') + ':' + (b.line || '?') + ' (' + (b.reason || '') + ')' }), true);
      }
    }).catch(function (err) { toast(err.message || t('err.generic'), true); });
  }

  /* --------------------------------------------------------------- settings */

  function renderSettings() {
    if (!state.data || !state.data.settings) return;
    var s = state.data.settings;
    $('#set-lang').value = s.defaultLang;
    $('#set-autolock').value = s.autoLockMinutes;
    $('#set-operator').value = s.operatorName || '';
    $('#about-text').textContent = t('about.text');
  }

  /* ------------------------------------------------------------- event wiring */

  function wire() {
    // lock screen
    $('#lock-lang').addEventListener('click', function () {
      setLang(state.lang === 'ar' ? 'en' : 'ar', true);
      var creating = !$('#confirm-wrap').hidden;
      showLock(creating ? 'create' : 'unlock');
    });

    $('#lock-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var creating = !$('#confirm-wrap').hidden;
      var pw = $('#lock-password').value;
      var err = $('#lock-error');
      err.textContent = '';
      if (pw.length < 8) { err.textContent = t('lock.err.weak'); return; }
      if (creating && pw !== $('#lock-confirm').value) { err.textContent = t('lock.err.mismatch'); return; }
      var btn = $('#lock-submit');
      btn.disabled = true;
      btn.textContent = t('lock.working');
      var req = creating
        ? api('/api/init', { noAuth: true, body: { password: pw, defaultLang: $('#lock-default-lang').value } })
        : api('/api/unlock', { noAuth: true, body: { password: pw } });
      req.then(function (res) {
        state.token = res.token;
        sessionStorage.setItem('cardgen.token', res.token);
        btn.disabled = false;
        return loadData();
      }).catch(function (e) {
        btn.disabled = false;
        btn.textContent = creating ? t('lock.create') : t('lock.unlock');
        if (e.code === 'locked_out') err.textContent = t('lock.lockedOut');
        else if (e.code === 'bad_password') err.textContent = t('lock.err.wrong');
        else err.textContent = e.message || t('err.generic');
      });
    });

    // top bar
    $('#lang-toggle').addEventListener('click', function () {
      setLang(state.lang === 'ar' ? 'en' : 'ar', true);
      if (state.data) { showApp(); }
    });
    $('#btn-lock').addEventListener('click', function () {
      api('/api/lock', { method: 'POST', body: {} }).catch(function () {}).then(function () {
        state.token = null;
        state.data = null;
        sessionStorage.removeItem('cardgen.token');
        showLock('unlock');
      });
    });

    // tabs
    $$('.tab').forEach(function (tab) {
      tab.addEventListener('click', function () {
        $$('.tab').forEach(function (x) { x.classList.remove('active'); });
        tab.classList.add('active');
        $$('.tab-panel').forEach(function (p) { p.classList.remove('active'); });
        $('#panel-' + tab.getAttribute('data-tab')).classList.add('active');
        if (tab.getAttribute('data-tab') === 'logs') renderLogs();
      });
    });

    // batches
    $('#btn-new-batch').addEventListener('click', newBatchModal);
    $('#btn-back').addEventListener('click', function () {
      state.currentBatch = null;
      $('#batch-detail-view').hidden = true;
      $('#batch-list-view').hidden = false;
    });

    // products
    $('#btn-new-product').addEventListener('click', newProductModal);

    // verify
    $('#btn-verify').addEventListener('click', doVerify);
    $('#btn-verify-clear').addEventListener('click', function () {
      $('#verify-input').value = '';
      clear($('#verify-result'));
    });

    // logs
    $('#btn-log-refresh').addEventListener('click', renderLogs);
    $('#btn-log-integrity').addEventListener('click', checkIntegrity);
    $('#btn-log-jsonl').addEventListener('click', function () { download('/api/logs/export?format=jsonl&' + logQuery()); });
    $('#btn-log-csv').addEventListener('click', function () { download('/api/logs/export?format=csv&' + logQuery()); });
    ['#log-from', '#log-to', '#log-level', '#log-category'].forEach(function (sel) {
      $(sel).addEventListener('change', renderLogs);
    });
    $('#log-q').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') renderLogs(); });

    // settings
    $('#btn-save-settings').addEventListener('click', function () {
      api('/api/settings', {
        body: {
          defaultLang: $('#set-lang').value,
          autoLockMinutes: parseInt($('#set-autolock').value, 10),
          operatorName: $('#set-operator').value
        }
      }).then(function (res) {
        state.data.settings = res.settings;
        toast(t('settings.saved'));
        showApp();
      }).catch(function (err) { toast(err.message || t('err.generic'), true); });
    });

    $('#btn-change-password').addEventListener('click', function () {
      api('/api/password', { body: { oldPassword: $('#pw-old').value, newPassword: $('#pw-new').value } })
        .then(function () {
          $('#pw-old').value = '';
          $('#pw-new').value = '';
          toast(t('settings.passwordChanged'));
        })
        .catch(function (err) { toast(err.message || t('err.generic'), true); });
    });

    $('#btn-backup').addEventListener('click', function () { download('/api/backup'); });

    // idle auto-lock: the server owns the decision, the client only reports
    // its own activity and shows the lock screen when the session is gone.
    var lastUserAction = Date.now();
    ['mousemove', 'keydown', 'click', 'touchstart', 'wheel'].forEach(function (ev) {
      document.addEventListener(ev, function () { lastUserAction = Date.now(); }, { passive: true });
    });

    function goLocked(message) {
      state.token = null;
      state.data = null;
      state.currentBatch = null;
      sessionStorage.removeItem('cardgen.token');
      showLock('unlock');
      if (message) $('#lock-error').textContent = message;
    }

    setInterval(function () {
      if (!state.token) return;
      api('/api/ping').catch(function (e) {
        if (e.status === 401) goLocked(t('err.session'));
      });
    }, 60000);

    setInterval(function () {
      if (!state.token || !state.data) return;
      var mins = (state.data.settings && state.data.settings.autoLockMinutes) || 15;
      if (Date.now() - lastUserAction > mins * 60000) {
        api('/api/lock', { method: 'POST', body: {} }).catch(function () {}).then(function () {
          goLocked(t('err.session'));
        });
      }
    }, 15000);
  }

  document.addEventListener('DOMContentLoaded', function () {
    wire();
    boot();
  });
})();
