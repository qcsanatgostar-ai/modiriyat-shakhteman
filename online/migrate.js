/* انتقال اطلاعات ساختمان قدیمی (نسخه ۱) به ساختار چندساختمانی (نسخه ۲)
 *
 * Classic script (no modules, no build step). Loaded by index.html after Firebase is ready.
 * Exposes window.legacyMigration = {status, run}. See docs/multi-building-spec.md.
 *
 * Safety rules this file follows:
 *  - Legacy documents (config/owner, roles/*, meta/*, months/*) are only ever READ, never written or deleted.
 *  - Bodies of meta/settings, meta/units and months/* are copied unchanged (same ids, same bodies).
 *  - Every step can be repeated: rerunning after a crash simply finishes the job.
 *  - config/migrated is the last write, and only after a read-back verification succeeded.
 *    Once config/migrated exists, run() copies nothing again (the new building may already hold newer data).
 *  - Only these Firebase functions are used: doc, getDoc, setDoc, collection, onSnapshot.
 */
(function (root) {
  'use strict';

  var DEFAULT_NAME = 'ساختمان من';
  var ROLES = ['admin', 'viewer', 'disabled'];
  var SNAPSHOT_TIMEOUT = 30000;

  /* ---------- pure helpers (also exported for tests) ---------- */
  function faNum(n) {
    return String(n).replace(/[0-9]/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[+d]; });
  }
  // JSON with sorted object keys, so two equal bodies compare equal whatever their key order
  function canon(v) {
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    if (v && typeof v === 'object') {
      return '{' + Object.keys(v).sort().filter(function (k) { return v[k] !== undefined; })
        .map(function (k) { return JSON.stringify(k) + ':' + canon(v[k]); }).join(',') + '}';
    }
    var s = JSON.stringify(v);
    return s === undefined ? 'null' : s;
  }
  function same(a, b) { return canon(a) === canon(b); }
  function str(v) { return typeof v === 'string' ? v : ''; }
  function ms(v) { return typeof v === 'number' && isFinite(v) ? v : null; }

  function buildingName(settingsBody) {
    var s = settingsBody && settingsBody.settings;
    var n = s && typeof s.name === 'string' ? s.name.trim() : '';
    return n || DEFAULT_NAME;
  }
  // a legacy roles/{uid} body -> a member body {role,name,email,created}; nothing else is kept
  function memberBody(legacy, opts) {
    legacy = legacy || {};
    opts = opts || {};
    var role = opts.forceAdmin ? 'admin' : (ROLES.indexOf(legacy.role) >= 0 ? legacy.role : 'disabled');
    var email = str(legacy.email) || str(opts.email);
    var name = str(legacy.name).trim() || email || 'کاربر';
    var created = ms(legacy.created);
    if (created === null) created = ms(opts.created);
    if (created === null) created = Date.now();
    return { role: role, name: name, email: email, created: created };
  }
  // the plan of every write, computed from the legacy data only (pure)
  function plan(src, ownerUid, ownerEmail) {
    var bid = 'm' + ownerUid;
    var name = src.settings ? buildingName(src.settings) : DEFAULT_NAME;
    var members = {};
    members[ownerUid] = memberBody(src.roles[ownerUid], { forceAdmin: true, email: ownerEmail, created: src.ownerCreated });
    Object.keys(src.roles).sort().forEach(function (uid) {
      if (uid === ownerUid) return;
      members[uid] = memberBody(src.roles[uid], { created: src.ownerCreated });
    });
    return { bid: bid, name: name, members: members };
  }

  /* ---------- Firestore helpers ---------- */
  function FBx() {
    var FB = root.FB;
    if (!FB) throw new Error('اتصال به سرور آماده نیست. چند لحظه بعد دوباره امتحان کنید.');
    return FB;
  }
  function code(e) { return (e && e.code) || ''; }
  function isDenied(e) { return /permission-denied/.test(code(e)); }
  function wait(t) { return new Promise(function (r) { setTimeout(r, t); }); }
  async function retry(fn) {
    for (var i = 0; ; i++) {
      try { return await fn(); } catch (e) {
        if (i < 2 && /unavailable|deadline-exceeded|aborted/.test(code(e))) { await wait(700 + Math.random() * 900); continue; }
        throw e;
      }
    }
  }
  async function get(FS, path) {
    var FB = FBx();
    var d = await retry(function () { return FB.getDoc(FB.doc(FS, path)); });
    return d.exists() ? d.data() : null;
  }
  async function put(FS, path, body) {
    var FB = FBx();
    await retry(function () { return FB.setDoc(FB.doc(FS, path), body); });
  }
  // one-off read of a whole collection: listen, take the first snapshot that comes from the server, stop
  function readCollection(FS, path) {
    var FB = FBx();
    return new Promise(function (resolve, reject) {
      var done = false, unsub = null, timer;
      function finish(err, val) {
        if (done) return;
        done = true; clearTimeout(timer);
        if (unsub) { try { unsub(); } catch (e) { } } // else: unsubscribed right after onSnapshot returns
        if (err) reject(err); else resolve(val);
      }
      timer = setTimeout(function () {
        var e = new Error('timeout'); e.code = 'deadline-exceeded'; finish(e);
      }, SNAPSHOT_TIMEOUT);
      try {
        unsub = FB.onSnapshot(FB.collection(FS, path), { includeMetadataChanges: true }, function (q) {
          if (q.metadata && q.metadata.fromCache) return; // cached copy may be incomplete; wait for the server
          var out = {};
          q.docs.forEach(function (d) { out[d.id] = d.data(); });
          finish(null, out);
        }, function (e) { finish(e || new Error('snapshot error')); });
        if (done && unsub) { try { unsub(); } catch (e) { } }
      } catch (e) { finish(e); }
    });
  }

  /* ---------- status ---------- */
  async function status(FS, user) {
    var out = { legacy: false, isOwner: false, migratedBid: null };
    var owner;
    try { owner = await get(FS, 'config/owner'); } catch (e) { out.error = code(e) || 'error'; return out; }
    if (!owner) return out;
    out.legacy = true;
    out.isOwner = !!(user && user.uid && owner.uid === user.uid);
    if (!user) return out;
    try {
      var m = await get(FS, 'config/migrated');
      if (m && typeof m.bid === 'string' && m.bid) out.migratedBid = m.bid;
    } catch (e) { if (!isDenied(e)) out.error = code(e) || 'error'; }
    return out;
  }

  /* ---------- run ---------- */
  function fail(msg, e) {
    var tech = e ? ' (' + (code(e) || (e && e.message) || 'نامشخص') + ')' : '';
    var err = new Error(msg + tech + '\nاطلاعات قبلی ساختمان دست‌نخورده باقی مانده و می‌توانید با خیال راحت دوباره امتحان کنید.');
    err.cause = e; err.code = 'migration-failed';
    return err;
  }

  async function run(FS, user, onProgress) {
    var say = function (t) { try { if (typeof onProgress === 'function') onProgress(t); } catch (e) { } };
    if (!user || !user.uid) throw fail('برای انتقال اطلاعات ابتدا وارد حساب مدیر اصلی شوید.');
    var uid = user.uid, step = '';
    try {
      step = 'خواندن مشخصات مدیر اصلی';
      say('در حال بررسی…');
      var ownerDoc = await get(FS, 'config/owner');
      if (!ownerDoc) throw fail('اطلاعات ساختمان قدیمی پیدا نشد؛ چیزی برای انتقال وجود ندارد.');
      if (ownerDoc.uid !== uid) throw fail('فقط مدیر اصلی ساختمان می‌تواند اطلاعات را منتقل کند.');
      var bid = 'm' + uid;

      step = 'بررسی انتقال قبلی';
      var done = await get(FS, 'config/migrated');
      if (done && typeof done.bid === 'string' && done.bid) {
        say('اطلاعات قبلاً منتقل شده است.');
        return done.bid;
      }

      /* 1) read everything from the legacy layout */
      step = 'خواندن اطلاعات قدیمی';
      say('در حال خواندن اطلاعات ساختمان…');
      var src = { ownerCreated: ms(ownerDoc.created) };
      src.settings = await get(FS, 'meta/settings');
      src.units = await get(FS, 'meta/units');
      say('در حال خواندن ماه‌ها…');
      src.months = await readCollection(FS, 'months');
      say('در حال خواندن کاربران…');
      src.roles = await readCollection(FS, 'roles');
      var monthIds = Object.keys(src.months).sort();
      var p = plan(src, uid, user.email);

      /* 2) the building, the owner's member doc */
      step = 'ساخت ساختمان جدید';
      say('در حال ساخت ساختمان «' + p.name + '»…');
      var bpath = 'buildings/' + bid, mine = bpath + '/members/' + uid;
      var myMember = null;
      try { myMember = await get(FS, mine); } catch (e) { if (!isDenied(e)) throw e; }
      if (!myMember) {
        var createErr = null;
        try {
          await put(FS, bpath, { name: p.name, ownerUid: uid, created: Date.now(), migratedFrom: 'legacy' });
        } catch (e) { createErr = e; } // e.g. it already exists from an interrupted earlier run
        try { await put(FS, mine, p.members[uid]); } catch (e) { throw createErr || e; }
      } else if (myMember.role !== 'admin') {
        throw fail('عضویت مدیر اصلی در ساختمان جدید درست نیست.');
      }
      var b = await get(FS, bpath);
      if (!b || b.ownerUid !== uid) throw fail('ساختمان جدید درست ساخته نشد.');
      var bname = str(b.name) || p.name; // never overwrite an existing building

      /* 3) data: same ids, same bodies */
      step = 'انتقال تنظیمات و واحدها';
      say('در حال انتقال تنظیمات و فهرست واحدها…');
      if (src.settings) await put(FS, bpath + '/meta/settings', src.settings);
      if (src.units) await put(FS, bpath + '/meta/units', src.units);
      for (var i = 0; i < monthIds.length; i++) {
        step = 'انتقال ماه ' + faNum(i + 1);
        say('در حال انتقال ماه ' + faNum(i + 1) + ' از ' + faNum(monthIds.length) + '…');
        await put(FS, bpath + '/months/' + monthIds[i], src.months[monthIds[i]]);
      }

      /* 4) other users: member docs (+ directory entries unless disabled) */
      var others = Object.keys(p.members).filter(function (u) { return u !== uid; });
      for (var j = 0; j < others.length; j++) {
        var ou = others[j], want = p.members[ou], mp = bpath + '/members/' + ou;
        step = 'انتقال کاربر ' + faNum(j + 1);
        say('در حال انتقال کاربر ' + faNum(j + 1) + ' از ' + faNum(others.length) + '…');
        var have = await get(FS, mp);
        if (!have || have.role !== want.role || have.name !== want.name || have.email !== want.email || have.created !== want.created) {
          await put(FS, mp, want);
        }
        if (want.role !== 'disabled') await put(FS, 'users/' + ou + '/buildings/' + bid, { name: bname, role: want.role, added: want.created });
      }

      /* 5) own directory entry (after the data, so the app lists the building only once it is filled) */
      step = 'ثبت ساختمان در فهرست شما';
      await put(FS, 'users/' + uid + '/buildings/' + bid, { name: bname, role: 'admin', added: p.members[uid].created });

      /* 6) verify by reading back */
      step = 'بررسی نهایی';
      say('در حال بررسی درستی اطلاعات منتقل‌شده…');
      var bad = [];
      if (src.settings && !same(await get(FS, bpath + '/meta/settings'), src.settings)) bad.push('تنظیمات');
      if (src.units && !same(await get(FS, bpath + '/meta/units'), src.units)) bad.push('واحدها');
      var copied = await readCollection(FS, bpath + '/months');
      var badMonths = monthIds.filter(function (id) { return !(id in copied) || !same(copied[id], src.months[id]); });
      if (badMonths.length) bad.push(faNum(badMonths.length) + ' ماه');
      var mem = await readCollection(FS, bpath + '/members');
      var badMem = Object.keys(p.members).filter(function (u) { return !mem[u] || mem[u].role !== p.members[u].role; });
      if (badMem.length) bad.push(faNum(badMem.length) + ' کاربر');
      if (bad.length) throw fail('بررسی نهایی نشان داد این بخش‌ها درست منتقل نشده‌اند: ' + bad.join('، ') + '.');

      /* 7) mark as done — the last write */
      step = 'ثبت پایان انتقال';
      await put(FS, 'config/migrated', { bid: bid, at: Date.now() });
      var check = await get(FS, 'config/migrated');
      if (!check || check.bid !== bid) throw fail('ثبت پایان انتقال انجام نشد.');
      say('انتقال کامل شد: ' + faNum(monthIds.length) + ' ماه و ' + faNum(Object.keys(p.members).length) + ' کاربر منتقل شد.');
      return bid;
    } catch (e) {
      if (e && e.code === 'migration-failed') throw e;
      var why = isDenied(e) ? 'اجازه این کار داده نشد' :
        /unavailable|network|deadline-exceeded/.test(code(e)) ? 'اتصال اینترنت برقرار نیست یا سرور پاسخ نداد' : 'خطای پیش‌بینی‌نشده';
      throw fail('انتقال اطلاعات در مرحله «' + step + '» متوقف شد: ' + why + '.', e);
    }
  }

  root.legacyMigration = { status: status, run: run, _test: { canon: canon, same: same, plan: plan, memberBody: memberBody, buildingName: buildingName, faNum: faNum } };
})(typeof window !== 'undefined' ? window : globalThis);
