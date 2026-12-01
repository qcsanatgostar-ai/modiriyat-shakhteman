/* Dev-only tests for online/migrate.js — run with: node online/migrate.test.js
 * Uses an in-memory fake of the Firebase functions plus a small imitation of the security rules
 * described in docs/multi-building-spec.md. Not loaded by the app. */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/* ---------- load migrate.js as a classic script ---------- */
function load() {
  const win = {};
  const ctx = vm.createContext({ window: win, setTimeout, clearTimeout, Promise, Date, Math, JSON, Error, Object, Array, String, isFinite });
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'migrate.js'), 'utf8'), ctx, { filename: 'migrate.js' });
  return win;
}

/* ---------- fake Firestore with rules ---------- */
const clone = v => JSON.parse(JSON.stringify(v));
function err(code) { const e = new Error(code); e.code = code; return e; }
function makeFS(seed) {
  const store = new Map(Object.entries(clone(seed)));
  return { store, auth: null, failWrite: null, writes: [], violations: [] };
}
const keysOk = (o, allowed) => Object.keys(o).every(k => allowed.includes(k));
function rules(FS) {
  const uid = FS.auth && FS.auth.uid;
  const S = FS.store;
  const g = p => S.has(p) ? S.get(p) : null;
  const legacyOwner = () => (g('config/owner') || {}).uid;
  const legacyMember = () => uid && (legacyOwner() === uid || ['admin', 'viewer'].includes((g('roles/' + uid) || {}).role));
  const mrole = (bid, u) => (g(`buildings/${bid}/members/${u}`) || {}).role;
  const isAdm = bid => uid && mrole(bid, uid) === 'admin';
  const isMem = bid => uid && ['admin', 'viewer'].includes(mrole(bid, uid));
  return {
    read(p, isList) {
      const s = p.split('/');
      if (p === 'config/owner') return true;
      if (!uid) return false;
      if (p === 'config/migrated') return true;
      if (['roles', 'meta', 'months'].includes(s[0])) return legacyMember();
      if (s[0] === 'buildings') {
        const bid = s[1];
        if (s.length === 2) return isMem(bid);
        if (s[2] === 'members') return isList ? isAdm(bid) : (s[3] === uid || isAdm(bid));
        if (s[2] === 'meta' || s[2] === 'months') return isMem(bid);
      }
      if (s[0] === 'users') return s[1] === uid;
      return false;
    },
    write(p, d) {
      const s = p.split('/');
      if (!uid) return false;
      const exists = S.has(p), old = g(p);
      if (p === 'config/migrated') return !exists && legacyOwner() === uid && keysOk(d, ['bid', 'at']) && typeof d.bid === 'string' && typeof d.at === 'number';
      if (['config', 'roles', 'meta', 'months'].includes(s[0])) { FS.violations.push(p); return false; }
      if (s[0] === 'buildings') {
        const bid = s[1], b = g('buildings/' + bid);
        if (s.length === 2) {
          if (!keysOk(d, ['name', 'ownerUid', 'created', 'migratedFrom']) || typeof d.name !== 'string' || typeof d.created !== 'number') return false;
          if (!exists) return d.ownerUid === uid;
          return isAdm(bid) && d.ownerUid === old.ownerUid && d.created === old.created && d.migratedFrom === old.migratedFrom;
        }
        if (s[2] === 'members') {
          const m = s[3];
          if (!keysOk(d, ['role', 'name', 'email', 'created', 'inviteCode']) || !['admin', 'viewer', 'disabled'].includes(d.role)
            || typeof d.name !== 'string' || typeof d.email !== 'string' || typeof d.created !== 'number') return false;
          if (!b) return false;
          if (!exists) return (uid === m && b.ownerUid === m && d.role === 'admin') || (isAdm(bid) && m !== b.ownerUid);
          return isAdm(bid) && m !== uid && m !== b.ownerUid;
        }
        if (s[2] === 'meta') return ['settings', 'units'].includes(s[3]) && isAdm(bid);
        if (s[2] === 'months') return isAdm(bid);
        return false;
      }
      if (s[0] === 'users' && s[2] === 'buildings' && s.length === 4) {
        const bid = s[3];
        if (!keysOk(d, ['name', 'role', 'added'])) return false;
        return (s[1] === uid && !!mrole(bid, uid)) || isAdm(bid);
      }
      return false;
    }
  };
}
function fakeFB() {
  const snap = (id, data) => ({ id, exists: () => data !== null, data: () => data === null ? undefined : clone(data), metadata: { fromCache: false } });
  return {
    doc: (FS, p) => ({ FS, path: p }),
    collection: (FS, p) => ({ FS, path: p, col: true }),
    async getDoc(ref) {
      await null;
      if (!rules(ref.FS).read(ref.path, false)) throw err('permission-denied');
      return snap(ref.path.split('/').pop(), ref.FS.store.has(ref.path) ? ref.FS.store.get(ref.path) : null);
    },
    async setDoc(ref, body) {
      await null;
      const FS = ref.FS;
      if (FS.failWrite) { const c = FS.failWrite(ref.path); if (c) throw err(c); }
      if (!rules(FS).write(ref.path, body)) throw err('permission-denied');
      FS.writes.push(ref.path);
      FS.store.set(ref.path, clone(body));
    },
    async deleteDoc() { throw new Error('deleteDoc must not be used by the migration'); },
    onSnapshot(ref, a, b, c) {
      const [opts, next, error] = typeof a === 'function' ? [{}, a, b] : [a, b, c];
      const FS = ref.FS; let live = true;
      const depth = ref.path.split('/').length + 1;
      const list = () => [...FS.store.keys()].filter(k => k.startsWith(ref.path + '/') && k.split('/').length === depth).sort();
      setTimeout(() => {
        if (!live) return;
        if (!rules(FS).read(ref.path + '/x', true)) { error(err('permission-denied')); return; }
        const docs = list();
        // first an incomplete cached result (only when the caller asked for metadata changes), then the server result
        if (opts && opts.includeMetadataChanges) next({ metadata: { fromCache: true }, docs: docs.slice(0, 1).map(k => snap(k.split('/').pop(), FS.store.get(k))) });
        setTimeout(() => { if (live) next({ metadata: { fromCache: false }, docs: list().map(k => snap(k.split('/').pop(), FS.store.get(k))) }); }, 1);
      }, 1);
      return () => { live = false; };
    }
  };
}

/* ---------- realistic v1 data ---------- */
const OWNER = 'Uowner123', ADMIN2 = 'Uadmin456', VIEWER = 'Uviewer789', DIS = 'Udisabled0';
function seed() {
  const d = {
    'config/owner': { uid: OWNER, created: 1700000000000 },
    ['roles/' + OWNER]: { role: 'admin', name: 'علی رضایی', email: 'ali@example.com', created: 1700000000001 },
    ['roles/' + ADMIN2]: { role: 'admin', name: 'مریم احمدی', email: 'maryam@example.com', created: 1700000100000, extraJunk: 'x', uid: 'zzz' },
    ['roles/' + VIEWER]: { role: 'viewer', name: '', email: 'viewer@example.com', created: 1700000200000 },
    ['roles/' + DIS]: { role: 'disabled', email: 'old@example.com' },
    'meta/settings': { settings: { name: 'مجتمع یاس', opening: 12500000, round: 1000, lastBackup: '1403/07/01' } },
    'meta/units': { units: [{ id: 'u1', no: '۱', name: 'خانواده کریمی', area: 85.5, people: 3, floor: 1, phone: '09120000000' }, { id: 'u2', no: '2', name: 'Mr. Smith', area: 120, people: 4, floor: 2, tags: [] }] },
  };
  for (let m = 1; m <= 12; m++) {
    const id = '1403-' + String(m).padStart(2, '0');
    d['months/' + id] = {
      debits: [{ id: 'd' + m, unitId: 'u1', amount: 1500000 + m, period: '1403/' + String(m).padStart(2, '0'), note: 'شارژ ماه ' + m }],
      payments: [{ id: 'p' + m, unitId: 'u2', amount: 2.5 * m, date: '1403/' + String(m).padStart(2, '0') + '/05', method: 'کارت به کارت' }],
      expenses: m % 2 ? [{ id: 'e' + m, title: 'قبض برق «مشاعات»', amount: 830000, unitIds: ['u1', 'u2'], split: { mode: 'area', weights: [0.4, 0.6] }, paid: true, ref: null }] : [],
      incomes: [], charges: [{ id: 'c' + m, period: '1403/' + String(m).padStart(2, '0'), total: -0.5, unitIds: [], nested: [[1, [2, { a: 'ب' }]]] }]
    };
  }
  return d;
}
const dump = FS => JSON.stringify([...FS.store.entries()].sort());
const legacyOf = FS => JSON.stringify([...FS.store.entries()].filter(([k]) => !k.startsWith('buildings/') && !k.startsWith('users/') && k !== 'config/migrated').sort());

/* ---------- tests ---------- */
const tests = [];
const test = (n, f) => tests.push([n, f]);
const W = load();
W.FB = fakeFB();
const LM = W.legacyMigration;
const BID = 'm' + OWNER;

async function migrated(FS) {
  FS.auth = { uid: OWNER, email: 'ali@example.com' };
  const msgs = [];
  const bid = await LM.run(FS, FS.auth, t => msgs.push(t));
  return { bid, msgs };
}
function checkResult(FS) {
  const src = seed(), S = FS.store;
  // exact copies
  assert.deepStrictEqual(S.get(`buildings/${BID}/meta/settings`), src['meta/settings']);
  assert.deepStrictEqual(S.get(`buildings/${BID}/meta/units`), src['meta/units']);
  const months = Object.keys(src).filter(k => k.startsWith('months/'));
  assert.strictEqual(months.length, 12);
  months.forEach(k => assert.strictEqual(JSON.stringify(S.get(`buildings/${BID}/` + k)), JSON.stringify(src[k]), k));
  assert.strictEqual([...S.keys()].filter(k => k.startsWith(`buildings/${BID}/months/`)).length, 12);
  // building
  const b = S.get('buildings/' + BID);
  assert.strictEqual(b.name, 'مجتمع یاس'); assert.strictEqual(b.ownerUid, OWNER); assert.strictEqual(b.migratedFrom, 'legacy'); assert.strictEqual(typeof b.created, 'number');
  assert.deepStrictEqual(Object.keys(b).sort(), ['created', 'migratedFrom', 'name', 'ownerUid']);
  // members
  const m = u => S.get(`buildings/${BID}/members/${u}`);
  assert.deepStrictEqual(m(OWNER), { role: 'admin', name: 'علی رضایی', email: 'ali@example.com', created: 1700000000001 });
  assert.deepStrictEqual(m(ADMIN2), { role: 'admin', name: 'مریم احمدی', email: 'maryam@example.com', created: 1700000100000 });
  assert.deepStrictEqual(m(VIEWER), { role: 'viewer', name: 'viewer@example.com', email: 'viewer@example.com', created: 1700000200000 });
  assert.deepStrictEqual(m(DIS), { role: 'disabled', name: 'old@example.com', email: 'old@example.com', created: 1700000000000 });
  assert.strictEqual([...S.keys()].filter(k => k.startsWith(`buildings/${BID}/members/`)).length, 4);
  // directory
  const dir = u => S.get(`users/${u}/buildings/${BID}`);
  assert.deepStrictEqual(dir(OWNER), { name: 'مجتمع یاس', role: 'admin', added: 1700000000001 });
  assert.deepStrictEqual(dir(ADMIN2), { name: 'مجتمع یاس', role: 'admin', added: 1700000100000 });
  assert.deepStrictEqual(dir(VIEWER), { name: 'مجتمع یاس', role: 'viewer', added: 1700000200000 });
  assert.strictEqual(dir(DIS), undefined);
  // marker
  const mk = S.get('config/migrated');
  assert.strictEqual(mk.bid, BID); assert.strictEqual(typeof mk.at, 'number');
  // legacy untouched
  assert.strictEqual(legacyOf(FS), JSON.stringify(Object.entries(seed()).sort()));
  assert.deepStrictEqual(FS.violations, []);
}

test('status before migration', async () => {
  const FS = makeFS(seed());
  assert.deepStrictEqual(clone(await LM.status(FS, { uid: OWNER })), { legacy: true, isOwner: true, migratedBid: null });
  FS.auth = { uid: VIEWER };
  assert.deepStrictEqual(clone(await LM.status(FS, { uid: VIEWER })), { legacy: true, isOwner: false, migratedBid: null });
  FS.auth = null;
  assert.deepStrictEqual(clone(await LM.status(FS, null)), { legacy: true, isOwner: false, migratedBid: null });
  const empty = makeFS({});
  empty.auth = { uid: 'x' };
  assert.deepStrictEqual(clone(await LM.status(empty, { uid: 'x' })), { legacy: false, isOwner: false, migratedBid: null });
});

test('status never throws on read errors', async () => {
  const FB = W.FB;
  W.FB = Object.assign({}, FB, { getDoc: async () => { throw err('unavailable'); } });
  try {
    const s = await LM.status(makeFS(seed()), { uid: OWNER });
    assert.strictEqual(s.legacy, false); assert.strictEqual(s.error, 'unavailable');
  } finally { W.FB = FB; }
  // config/migrated read denied (e.g. signed-out rules) -> null, no error
  const FS = makeFS(seed()); FS.auth = null;
  const s2 = await LM.status(FS, { uid: OWNER });
  assert.deepStrictEqual(clone(s2), { legacy: true, isOwner: true, migratedBid: null });
});

test('full migration: exact copies, members, directory, marker; legacy untouched', async () => {
  const FS = makeFS(seed());
  const { bid, msgs } = await migrated(FS);
  assert.strictEqual(bid, BID);
  checkResult(FS);
  assert.ok(msgs.includes('در حال انتقال ماه ۳ از ۱۲…'), msgs.join('\n'));
  assert.strictEqual(FS.writes[FS.writes.length - 1], 'config/migrated', 'config/migrated must be the last write');
  assert.deepStrictEqual(clone(await LM.status(FS, FS.auth)), { legacy: true, isOwner: true, migratedBid: BID });
});

test('second run is a no-op', async () => {
  const FS = makeFS(seed());
  await migrated(FS);
  const before = dump(FS), n = FS.writes.length;
  const { bid } = await migrated(FS);
  assert.strictEqual(bid, BID);
  assert.strictEqual(dump(FS), before);
  assert.strictEqual(FS.writes.length, n, 'no writes on rerun');
});

test('newer data in the new building is never overwritten after completion', async () => {
  const FS = makeFS(seed());
  await migrated(FS);
  FS.store.set(`buildings/${BID}/months/1403-01`, { debits: [], payments: [], expenses: [], incomes: [], charges: [], edited: true });
  await migrated(FS);
  assert.strictEqual(FS.store.get(`buildings/${BID}/months/1403-01`).edited, true);
});

test('crash on the 5th month, then rerun completes', async () => {
  const FS = makeFS(seed());
  let monthWrites = 0;
  FS.failWrite = p => p.startsWith(`buildings/${BID}/months/`) && ++monthWrites >= 5 ? 'unavailable' : null;
  await assert.rejects(migrated(FS), e => {
    assert.ok(/ماه ۵/.test(e.message), e.message);
    assert.ok(/دست‌نخورده/.test(e.message) && /دوباره امتحان/.test(e.message), e.message);
    return true;
  });
  assert.strictEqual(FS.store.has('config/migrated'), false);
  assert.strictEqual([...FS.store.keys()].filter(k => k.startsWith(`buildings/${BID}/months/`)).length, 4);
  assert.strictEqual(legacyOf(FS), JSON.stringify(Object.entries(seed()).sort()));
  FS.failWrite = null;
  await migrated(FS);
  checkResult(FS);
});

test('crash right after the building doc was created, then rerun completes', async () => {
  const FS = makeFS(seed());
  FS.failWrite = p => p === `buildings/${BID}/members/${OWNER}` ? 'internal' : null;
  await assert.rejects(migrated(FS), /دست‌نخورده/);
  assert.ok(FS.store.has('buildings/' + BID));
  assert.ok(!FS.store.has(`buildings/${BID}/members/${OWNER}`));
  FS.failWrite = null;
  await migrated(FS);
  checkResult(FS);
});

test('crash before config/migrated, then rerun completes; also existing renamed building kept', async () => {
  const FS = makeFS(seed());
  FS.failWrite = p => p === 'config/migrated' ? 'unavailable' : null;
  await assert.rejects(migrated(FS), /دست‌نخورده/);
  FS.failWrite = null;
  FS.store.get('buildings/' + BID).name = 'نام جدید';
  await migrated(FS);
  assert.strictEqual(FS.store.get('buildings/' + BID).name, 'نام جدید');
  assert.strictEqual(FS.store.get(`users/${VIEWER}/buildings/${BID}`).name, 'نام جدید');
  assert.ok(FS.store.get('config/migrated'));
});

test('verification failure stops before config/migrated', async () => {
  const FS = makeFS(seed());
  const FB = W.FB;
  W.FB = Object.assign({}, FB, { setDoc: async (ref, body) => FB.setDoc(ref, ref.path.endsWith('/months/1403-07') ? Object.assign({}, body, { incomes: [1] }) : body) });
  try { await assert.rejects(migrated(FS), e => /بررسی نهایی/.test(e.message) && /دست‌نخورده/.test(e.message)); }
  finally { W.FB = FB; }
  assert.strictEqual(FS.store.has('config/migrated'), false);
  await migrated(FS); // rerun repairs it
  checkResult(FS);
});

test('non-owner is refused and writes nothing', async () => {
  for (const u of [ADMIN2, VIEWER, 'stranger']) {
    const FS = makeFS(seed());
    FS.auth = { uid: u, email: 'x@y.z' };
    await assert.rejects(LM.run(FS, FS.auth, () => { }), /فقط مدیر اصلی/);
    assert.deepStrictEqual(FS.writes, []);
  }
  const FS = makeFS(seed());
  await assert.rejects(LM.run(FS, null), /وارد حساب/);
});

test('minimal legacy: no roles doc for owner, no settings name, no units', async () => {
  const s = seed();
  delete s['roles/' + OWNER]; delete s['meta/units'];
  s['meta/settings'] = { settings: { opening: 0, round: 1000, lastBackup: null } };
  const FS = makeFS(s);
  await migrated(FS);
  assert.strictEqual(FS.store.get('buildings/' + BID).name, 'ساختمان من');
  assert.deepStrictEqual(FS.store.get(`buildings/${BID}/members/${OWNER}`), { role: 'admin', name: 'ali@example.com', email: 'ali@example.com', created: 1700000000000 });
  assert.ok(!FS.store.has(`buildings/${BID}/meta/units`));
  assert.deepStrictEqual(FS.store.get(`buildings/${BID}/meta/settings`), s['meta/settings']);
});

test('pure helpers', () => {
  const T = LM._test;
  assert.ok(T.same({ a: 1, b: [1, { c: 'x', d: 2 }] }, { b: [1, { d: 2, c: 'x' }], a: 1 }));
  assert.ok(!T.same({ a: 1 }, { a: '1' }));
  assert.ok(!T.same([1, 2], [2, 1]));
  assert.strictEqual(T.faNum(1403), '۱۴۰۳');
  assert.deepStrictEqual(clone(T.memberBody({ role: 'boss', name: 'x', email: 'e', created: 5, uid: 'q' })), { role: 'disabled', name: 'x', email: 'e', created: 5 });
  assert.strictEqual(T.buildingName({ settings: { name: '  ' } }), 'ساختمان من');
});

(async () => {
  let failed = 0;
  for (const [n, f] of tests) {
    try { await f(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + (e && e.stack || e)); }
  }
  console.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
