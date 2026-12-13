/* local-db.js — 独立版的本机数据库。
   提供和网页版相同的 window.claude.use('db') / use('downloads') 接口，数据存在本机浏览器里（localStorage），
   不会上传到任何地方。另外暴露 window.fxLocal，用于备份的导出 / 导入。 */
(function () {
  'use strict';
  var KEY = 'fxtracker:v1', EXP = 'fxtracker:lastExport';
  var COLS = ['accounts', 'orders', 'rules', 'config'];
  var ID_RE = { accounts: /^[A-Za-z0-9]{1,40}$/, orders: /^[A-Za-z0-9_-]{1,80}$/, rules: /^[A-Za-z0-9_-]{1,80}$/, config: /^[A-Za-z0-9_-]{1,40}$/ };

  var persistent = true;
  try { localStorage.setItem('__fx_t__', '1'); localStorage.removeItem('__fx_t__'); } catch (e) { persistent = false; }

  function emptyData() {
    var d = {};
    COLS.forEach(function (c) { d[c] = Object.create(null); });
    return d;
  }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function isObj(x) { return x && typeof x === 'object' && !Array.isArray(x); }

  var data = emptyData();

  function readFrom(raw) {
    var o = JSON.parse(raw), d = emptyData();
    COLS.forEach(function (c) {
      if (!isObj(o && o[c])) return;
      Object.keys(o[c]).forEach(function (id) { if (isObj(o[c][id])) d[c][id] = o[c][id]; });
    });
    return d;
  }
  function load() {
    if (!persistent) return;
    var raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) { return; }
    if (!raw) return;
    try { data = readFrom(raw); }
    catch (e) {
      /* 存储的内容坏了：先原样留一份，免得下一次保存把它盖掉 */
      console.error(e);
      try { localStorage.setItem(KEY + ':corrupt:' + Date.now(), raw); } catch (e2) {}
      data = emptyData();
    }
  }

  /* ---------- 监听 ---------- */
  var listeners = [];
  function snapDoc(c, id) {
    var d = data[c][id];
    return {
      id: id, exists: d !== undefined,
      data: function () { return d === undefined ? undefined : clone(d); },
      metadata: { fromCache: false }
    };
  }
  function collSnap(c) {
    var docs = Object.keys(data[c]).map(function (id) { return snapDoc(c, id); });
    return { docs: docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false } };
  }
  /* id 为空表示这个集合里的所有监听都要通知 */
  function notify(c, id) {
    listeners.slice().forEach(function (l) {
      if (l.c === c && (id == null || l.id == null || l.id === id)) Promise.resolve().then(l.fire);
    });
  }
  function notifyAll() { COLS.forEach(function (c) { notify(c, null); }); }

  /* ---------- 写入（同一时刻的多次写入合并成一次） ---------- */
  var flushP = null;
  function writeNow() {
    if (!persistent) throw new Error('浏览器禁用了本机存储');
    try { localStorage.setItem(KEY, JSON.stringify(data)); }
    catch (e) { throw new Error(e && e.name === 'QuotaExceededError' ? '本机存储空间已满' : ((e && e.message) || '写入失败')); }
  }
  function scheduleFlush() {
    if (!flushP) flushP = Promise.resolve().then(function () { flushP = null; writeNow(); });
    return flushP;
  }

  function docRef(c, id) {
    return {
      id: id,
      set: function (d) { data[c][id] = clone(d); notify(c, id); return scheduleFlush(); },
      delete: function () { delete data[c][id]; notify(c, id); return scheduleFlush(); },
      get: function () { return Promise.resolve(snapDoc(c, id)); },
      onSnapshot: function (next) {
        var l = { c: c, id: id, fire: function () { next(snapDoc(c, id)); } };
        listeners.push(l); setTimeout(l.fire, 0);
        return function () { listeners = listeners.filter(function (x) { return x !== l; }); };
      }
    };
  }
  var db = {
    collection: function (c) {
      if (COLS.indexOf(c) < 0) throw new Error('未知集合：' + c);
      return {
        doc: function (id) { return docRef(c, id); },
        onSnapshot: function (next) {
          var l = { c: c, id: null, fire: function () { next(collSnap(c)); } };
          listeners.push(l); setTimeout(l.fire, 0);
          return function () { listeners = listeners.filter(function (x) { return x !== l; }); };
        }
      };
    },
    doc: function (p) { var a = String(p).split('/'); return db.collection(a[0]).doc(a[1]); }
  };

  /* 另一个标签页 / 窗口改了数据 */
  window.addEventListener('storage', function (e) {
    if (e.key !== KEY) return;
    try { data = e.newValue ? readFrom(e.newValue) : emptyData(); notifyAll(); } catch (err) { console.error(err); }
  });

  /* ---------- 保存文件（备份 / CSV） ---------- */
  function isIOS() { return /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
  function save(opts) {
    var name = opts.filename;
    var type = /\.json$/i.test(name) ? 'application/json' : /\.csv$/i.test(name) ? 'text/csv' : 'application/octet-stream';
    var blob = new Blob([opts.data], { type: type + ';charset=utf-8' });
    var file = null;
    try { file = new File([blob], name, { type: type }); } catch (e) {}
    /* iPhone 上直接下载 blob 可能把应用带到一个回不来的页面，所以用系统分享面板（里面有「存储到文件」） */
    if (file && isIOS() && navigator.canShare && navigator.canShare({ files: [file] })) {
      return navigator.share({ files: [file] }).then(
        function () { return { status: 'saved' }; },
        function (e) { if (e && e.name === 'AbortError') return Promise.reject({ code: 'declined' }); throw e; }
      );
    }
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = name; a.rel = 'noopener';
      document.body.appendChild(a); a.click();
      setTimeout(function () { a.remove(); URL.revokeObjectURL(url); }, 4000);
      resolve({ status: 'saved' });
    });
  }

  /* ---------- 备份 ---------- */
  function counts(d) { return { accounts: Object.keys(d.accounts).length, orders: Object.keys(d.orders).length, rules: Object.keys(d.rules).length }; }
  function parseBackup(text) {
    var o;
    try { o = JSON.parse(text); } catch (e) { return { error: '这个文件不是有效的备份（读不出内容）。' }; }
    if (!isObj(o) || o.app !== 'fx-tracker' || !isObj(o.collections)) return { error: '这不是本应用导出的备份文件。' };
    var cols = {}, skipped = 0;
    COLS.forEach(function (c) {
      var src = o.collections[c], dst = {};
      if (isObj(src)) Object.keys(src).forEach(function (id) {
        if (ID_RE[c].test(id) && id !== '__proto__' && isObj(src[id])) dst[id] = src[id]; else skipped++;
      });
      cols[c] = dst;
    });
    var d = emptyData(); COLS.forEach(function (c) { Object.keys(cols[c]).forEach(function (id) { d[c][id] = 1; }); });
    return { cols: cols, counts: counts(d), skipped: skipped };
  }
  function replaceAll(cols) {
    var d = emptyData();
    COLS.forEach(function (c) { Object.keys(cols[c] || {}).forEach(function (id) { d[c][id] = clone(cols[c][id]); }); });
    data = d; notifyAll();
    return scheduleFlush();
  }
  function exportAll() {
    var cols = {}; COLS.forEach(function (c) { cols[c] = clone(data[c]); });
    return { app: 'fx-tracker', format: 1, exportedAt: new Date().toISOString(), collections: cols };
  }

  window.fxLocal = {
    persistent: persistent,
    parse: parseBackup,
    replaceAll: replaceAll,
    exportAll: exportAll,
    lastExport: function () { try { return localStorage.getItem(EXP); } catch (e) { return null; } },
    markExported: function () { try { localStorage.setItem(EXP, new Date().toISOString()); } catch (e) {} }
  };
  window.claude = {
    use: function (n) {
      return Promise.resolve(n === 'db' ? (persistent ? db : null) : n === 'downloads' ? { save: save } : null);
    }
  };

  load();

  /* 已经安装到主屏幕的话，请浏览器尽量别清掉这份数据 */
  try {
    var standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
    if (standalone && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
  } catch (e) {}
})();
