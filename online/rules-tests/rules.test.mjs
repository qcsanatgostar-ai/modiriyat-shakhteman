// Dev-only tests for ../firestore.rules (v2, multi-building).
// Run:  cd online/rules-tests && npm install && npm test
// (needs Java 11+; firebase-tools downloads the Firestore emulator on first run)
import { test, before, after, beforeEach, describe } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment, assertSucceeds, assertFails,
} from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, deleteDoc, collection, getDocs,
} from 'firebase/firestore';

const BID = 'AbCdEfGhIjKlMnOpQrSt';   // 20 chars
const BID2 = 'ZyXwVuTsRqPoNmLkJiHg';  // another building
const CODE = 'inviteCodeViewer0123456'; // 24 chars
const CODE_ADMIN = 'inviteCodeAdmin01234567';
const CODE_OLD = 'inviteCodeExpired012345';
const CODE2 = 'inviteCodeOtherBldg0123';
const now = () => Date.now();
const DAY = 24 * 60 * 60 * 1000;

let env;
const db = (uid) => (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).firestore();
const member = (role, extra = {}) => ({ role, name: 'n', email: 'e@x.ir', created: now(), ...extra });
const building = (ownerUid, extra = {}) => ({ name: 'برج الماس', ownerUid, created: 1, ...extra });

// Seed: BID owned by 'owner' with admin 'adm', viewer 'vw', disabled 'dis';
// BID2 owned by 'other'. Invites in BID: viewer, admin, expired. Invite in BID2.
async function seed() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const f = ctx.firestore();
    await setDoc(doc(f, `buildings/${BID}`), building('owner'));
    await setDoc(doc(f, `buildings/${BID}/members/owner`), member('admin'));
    await setDoc(doc(f, `buildings/${BID}/members/adm`), member('admin'));
    await setDoc(doc(f, `buildings/${BID}/members/adm2`), member('admin'));
    await setDoc(doc(f, `buildings/${BID}/members/vw`), member('viewer'));
    await setDoc(doc(f, `buildings/${BID}/members/dis`), member('disabled'));
    await setDoc(doc(f, `buildings/${BID}/meta/settings`), { settings: { name: 'x' } });
    await setDoc(doc(f, `buildings/${BID}/meta/units`), { units: [] });
    await setDoc(doc(f, `buildings/${BID}/months/1403-05`), { debits: [], payments: [], expenses: [], incomes: [], charges: [] });
    await setDoc(doc(f, `buildings/${BID}/invites/${CODE}`), { role: 'viewer', createdBy: 'adm', created: now(), expires: now() + 7 * DAY });
    await setDoc(doc(f, `buildings/${BID}/invites/${CODE_ADMIN}`), { role: 'admin', createdBy: 'adm', created: now(), expires: now() + 7 * DAY });
    await setDoc(doc(f, `buildings/${BID}/invites/${CODE_OLD}`), { role: 'viewer', createdBy: 'adm', created: now() - 9 * DAY, expires: now() - 2 * DAY });
    await setDoc(doc(f, `buildings/${BID2}`), building('other'));
    await setDoc(doc(f, `buildings/${BID2}/members/other`), member('admin'));
    await setDoc(doc(f, `buildings/${BID2}/invites/${CODE2}`), { role: 'admin', createdBy: 'other', created: now(), expires: now() + 7 * DAY });
    await setDoc(doc(f, `users/vw/buildings/${BID}`), { name: 'برج', role: 'viewer', added: 1 });
    await setDoc(doc(f, `users/dis/buildings/${BID}`), { name: 'برج', role: 'disabled', added: 1 });
  });
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-sakhteman',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
after(async () => { await env?.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); await seed(); });

describe('create building', () => {
  test('owner creates building + own admin member + directory entry', async () => {
    const f = db('neo'); const B = 'NewBuildingAbcdefghi';
    await assertSucceeds(setDoc(doc(f, `buildings/${B}`), building('neo', { created: now() })));
    await assertSucceeds(getDoc(doc(f, `buildings/${B}`)));
    await assertSucceeds(setDoc(doc(f, `buildings/${B}/members/neo`), member('admin')));
    await assertSucceeds(setDoc(doc(f, `users/neo/buildings/${B}`), { name: 'x', role: 'admin', added: now() }));
    // retrying the same member write (no-op update of own doc) is harmless
    const body = member('admin', { created: 5 });
    await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), `buildings/${B}/members/neo`), body));
    await assertSucceeds(setDoc(doc(f, `buildings/${B}/members/neo`), body));
    // but it cannot change anything about itself
    await assertFails(setDoc(doc(f, `buildings/${B}/members/neo`), { ...body, name: 'other' }));
  });
  test('cannot create a building for someone else / with bad id / bad fields', async () => {
    const f = db('neo');
    await assertFails(setDoc(doc(f, 'buildings/NewBuildingAbcdefghi'), building('someoneElse')));
    await assertFails(setDoc(doc(f, 'buildings/short'), building('neo')));
    await assertFails(setDoc(doc(f, 'buildings/NewBuildingAbcdefghi'), { ...building('neo'), extra: 1 }));
    await assertFails(setDoc(doc(f, 'buildings/NewBuildingAbcdefghi'), { name: 'x', ownerUid: 'neo' }));
    await assertFails(setDoc(doc(f, 'buildings/NewBuildingAbcdefghi'), building('neo', { name: '' })));
    await assertFails(setDoc(doc(db(null), 'buildings/NewBuildingAbcdefghi'), building('neo')));
  });
  test('cannot take over an existing building by re-creating it', async () => {
    await assertFails(setDoc(doc(db('evil'), `buildings/${BID}`), building('evil')));
  });
  test('non-owner cannot create an admin member doc in a fresh building', async () => {
    await assertFails(setDoc(doc(db('evil'), `buildings/${BID}/members/evil`), member('admin')));
    await assertFails(setDoc(doc(db('evil'), `buildings/${BID2}/members/evil`), member('admin')));
  });
  test('owner create (a) requires role admin', async () => {
    const f = db('neo'); const B = 'NewBuildingAbcdefghi';
    await assertSucceeds(setDoc(doc(f, `buildings/${B}`), building('neo')));
    await assertFails(setDoc(doc(f, `buildings/${B}/members/neo`), member('viewer')));
  });
});

describe('isolation between buildings', () => {
  test('stranger cannot read anything of another building', async () => {
    const f = db('stranger');
    await assertFails(getDoc(doc(f, `buildings/${BID}`)));
    await assertFails(getDoc(doc(f, `buildings/${BID}/meta/settings`)));
    await assertFails(getDocs(collection(f, `buildings/${BID}/meta`)));
    await assertFails(getDoc(doc(f, `buildings/${BID}/months/1403-05`)));
    await assertFails(getDocs(collection(f, `buildings/${BID}/months`)));
    await assertFails(getDocs(collection(f, `buildings/${BID}/members`)));
    await assertFails(getDoc(doc(f, `buildings/${BID}/members/owner`)));
    await assertFails(getDocs(collection(f, `buildings/${BID}/invites`)));
    await assertFails(getDocs(collection(f, 'buildings')));
  });
  test('admin of another building cannot read or write this one', async () => {
    const f = db('other');
    await assertFails(getDoc(doc(f, `buildings/${BID}`)));
    await assertFails(getDocs(collection(f, `buildings/${BID}/months`)));
    await assertFails(setDoc(doc(f, `buildings/${BID}/months/1403-06`), { debits: [] }));
    await assertFails(setDoc(doc(f, `buildings/${BID}/members/x`), member('admin')));
    await assertFails(setDoc(doc(f, `users/vw/buildings/${BID}`), { name: 'x', role: 'admin', added: 1 }));
  });
  test('unauthenticated gets nothing', async () => {
    const f = db(null);
    await assertFails(getDoc(doc(f, `buildings/${BID}`)));
    await assertFails(getDoc(doc(f, `buildings/${BID}/invites/${CODE}`)));
    await assertFails(getDoc(doc(f, `users/vw/buildings/${BID}`)));
  });
});

describe('viewer / admin data access', () => {
  test('viewer reads but cannot write', async () => {
    const f = db('vw');
    await assertSucceeds(getDoc(doc(f, `buildings/${BID}`)));
    await assertSucceeds(getDocs(collection(f, `buildings/${BID}/meta`)));
    await assertSucceeds(getDocs(collection(f, `buildings/${BID}/months`)));
    await assertFails(setDoc(doc(f, `buildings/${BID}/meta/settings`), { settings: {} }));
    await assertFails(setDoc(doc(f, `buildings/${BID}/months/1403-06`), { debits: [] }));
    await assertFails(deleteDoc(doc(f, `buildings/${BID}/months/1403-05`)));
    await assertFails(getDocs(collection(f, `buildings/${BID}/members`)));
    await assertFails(getDocs(collection(f, `buildings/${BID}/invites`)));
    await assertFails(setDoc(doc(f, `buildings/${BID}`), building('owner', { name: 'new' })));
  });
  test('admin writes data, deletes months, renames', async () => {
    const f = db('adm');
    await assertSucceeds(setDoc(doc(f, `buildings/${BID}/meta/settings`), { settings: { name: 'y' } }));
    await assertSucceeds(setDoc(doc(f, `buildings/${BID}/meta/units`), { units: [{ id: 1 }] }));
    await assertSucceeds(setDoc(doc(f, `buildings/${BID}/months/1403-06`), { debits: [], payments: [], expenses: [], incomes: [], charges: [{ a: 1 }] }));
    await assertSucceeds(deleteDoc(doc(f, `buildings/${BID}/months/1403-06`)));
    await assertSucceeds(setDoc(doc(f, `buildings/${BID}`), building('owner', { name: 'نام تازه' })));
    await assertSucceeds(getDocs(collection(f, `buildings/${BID}/members`)));
  });
  test('admin data writes are schema-checked', async () => {
    const f = db('adm');
    await assertFails(setDoc(doc(f, `buildings/${BID}/meta/other`), { settings: {} }));
    await assertFails(setDoc(doc(f, `buildings/${BID}/meta/settings`), { settings: 'str' }));
    await assertFails(setDoc(doc(f, `buildings/${BID}/meta/units`), { units: [], x: 1 }));
    await assertFails(setDoc(doc(f, `buildings/${BID}/months/1403-07`), { debits: 'x' }));
    await assertFails(setDoc(doc(f, `buildings/${BID}/months/1403-07`), { hacked: [] }));
    await assertFails(setDoc(doc(f, `buildings/${BID}/somethingElse/x`), { a: 1 }));
    await assertFails(setDoc(doc(f, `buildings/${BID}`), { ...building('owner'), created: 999 }));
    await assertFails(setDoc(doc(f, `buildings/${BID}`), { ...building('owner'), extra: true }));
  });
  test('building delete is always denied', async () => {
    await assertFails(deleteDoc(doc(db('owner'), `buildings/${BID}`)));
    await assertFails(deleteDoc(doc(db('adm'), `buildings/${BID}`)));
  });
});

describe('members', () => {
  test('admin cannot change the owner or own role', async () => {
    const f = db('adm');
    await assertFails(setDoc(doc(f, `buildings/${BID}/members/owner`), member('viewer')));
    await assertFails(setDoc(doc(f, `buildings/${BID}/members/owner`), member('disabled')));
    await assertFails(deleteDoc(doc(f, `buildings/${BID}/members/owner`)));
    await assertFails(setDoc(doc(f, `buildings/${BID}/members/adm`), member('viewer')));
    await assertFails(setDoc(doc(f, `buildings/${BID}`), building('adm')));
  });
  test('admin manages others; role enum + field set enforced', async () => {
    const f = db('adm');
    await assertSucceeds(setDoc(doc(f, `buildings/${BID}/members/vw`), member('admin')));
    await assertSucceeds(setDoc(doc(f, `buildings/${BID}/members/adm2`), member('disabled')));
    await assertSucceeds(setDoc(doc(f, `buildings/${BID}/members/newbie`), member('viewer')));
    await assertSucceeds(setDoc(doc(f, `users/newbie/buildings/${BID}`), { name: 'x', role: 'viewer', added: 1 }));
    await assertFails(setDoc(doc(f, `buildings/${BID}/members/newbie2`), member('owner')));
    await assertFails(setDoc(doc(f, `buildings/${BID}/members/newbie2`), { ...member('viewer'), superuser: true }));
    await assertFails(setDoc(doc(f, `buildings/${BID}/members/newbie2`), { role: 'viewer' }));
    await assertSucceeds(deleteDoc(doc(f, `buildings/${BID}/members/newbie`)));
  });
  test('viewer cannot upgrade self or touch others', async () => {
    const f = db('vw');
    await assertFails(setDoc(doc(f, `buildings/${BID}/members/vw`), member('admin')));
    await assertFails(setDoc(doc(f, `buildings/${BID}/members/dis`), member('viewer')));
    await assertSucceeds(getDoc(doc(f, `buildings/${BID}/members/vw`)));
    await assertFails(getDoc(doc(f, `buildings/${BID}/members/adm`)));
  });
  test('member leaves; owner cannot leave; disabled cannot delete itself', async () => {
    await assertSucceeds(deleteDoc(doc(db('vw'), `buildings/${BID}/members/vw`)));
    await assertSucceeds(deleteDoc(doc(db('vw'), `users/vw/buildings/${BID}`)));
    await assertFails(deleteDoc(doc(db('owner'), `buildings/${BID}/members/owner`)));
    await assertFails(deleteDoc(doc(db('dis'), `buildings/${BID}/members/dis`)));
  });
  test('owner can change other admins', async () => {
    await assertSucceeds(setDoc(doc(db('owner'), `buildings/${BID}/members/adm`), member('viewer')));
  });
});

describe('invites and self-join', () => {
  const join = (uid, code, role, bid = BID) =>
    setDoc(doc(db(uid), `buildings/${bid}/members/${uid}`), member(role, { inviteCode: code }));

  test('valid invite works (viewer and admin)', async () => {
    await assertSucceeds(getDoc(doc(db('joiner'), `buildings/${BID}/invites/${CODE}`)));
    await assertSucceeds(join('joiner', CODE, 'viewer'));
    await assertSucceeds(getDoc(doc(db('joiner'), `buildings/${BID}`)));
    await assertSucceeds(setDoc(doc(db('joiner'), `users/joiner/buildings/${BID}`), { name: 'x', role: 'viewer', added: 1 }));
    await assertSucceeds(join('joiner2', CODE_ADMIN, 'admin'));
  });
  test('expired / mismatched role / nonexistent / foreign invite fails', async () => {
    await assertFails(join('j', CODE_OLD, 'viewer'));
    await assertFails(join('j', CODE, 'admin'));
    await assertFails(join('j', CODE, 'disabled'));
    await assertFails(join('j', 'doesNotExist0123456789ab', 'viewer'));
    await assertFails(join('j', CODE2, 'admin'));          // invite of BID2 used on BID
    await assertFails(setDoc(doc(db('j'), `buildings/${BID}/members/j`), member('viewer'))); // no code
    await assertFails(join('j', '../invites/' + CODE, 'viewer'));
  });
  test('cannot join on behalf of someone else', async () => {
    await assertFails(setDoc(doc(db('j'), `buildings/${BID}/members/k`), member('viewer', { inviteCode: CODE })));
  });
  test('cannot join twice to upgrade; disabled cannot rejoin', async () => {
    await assertSucceeds(join('j', CODE, 'viewer'));
    await assertFails(join('j', CODE_ADMIN, 'admin'));
    await assertFails(join('vw', CODE_ADMIN, 'admin'));
    await assertFails(join('dis', CODE, 'viewer'));
  });
  test('invite list only for admin; get by code for anyone signed-in', async () => {
    await assertSucceeds(getDocs(collection(db('adm'), `buildings/${BID}/invites`)));
    await assertFails(getDocs(collection(db('vw'), `buildings/${BID}/invites`)));
    await assertFails(getDocs(collection(db('stranger'), `buildings/${BID}/invites`)));
    await assertSucceeds(getDoc(doc(db('stranger'), `buildings/${BID}/invites/${CODE}`)));
  });
  test('invite create/delete by admin only; schema enforced; no update', async () => {
    const ok = { role: 'viewer', createdBy: 'adm', created: now(), expires: now() + 7 * DAY };
    const C = 'brandNewInviteCode012345';
    await assertFails(setDoc(doc(db('vw'), `buildings/${BID}/invites/${C}`), { ...ok, createdBy: 'vw' }));
    await assertFails(setDoc(doc(db('adm'), `buildings/${BID}/invites/${C}`), { ...ok, createdBy: 'owner' }));
    await assertFails(setDoc(doc(db('adm'), `buildings/${BID}/invites/${C}`), { ...ok, role: 'disabled' }));
    await assertFails(setDoc(doc(db('adm'), `buildings/${BID}/invites/${C}`), { ...ok, expires: now() + 400 * DAY }));
    await assertFails(setDoc(doc(db('adm'), `buildings/${BID}/invites/short`), ok));
    await assertSucceeds(setDoc(doc(db('adm'), `buildings/${BID}/invites/${C}`), ok));
    await assertFails(setDoc(doc(db('adm'), `buildings/${BID}/invites/${C}`), { ...ok, expires: now() + 9 * DAY }));
    await assertFails(deleteDoc(doc(db('vw'), `buildings/${BID}/invites/${C}`)));
    await assertSucceeds(deleteDoc(doc(db('adm'), `buildings/${BID}/invites/${C}`)));
  });
});

describe('disabled member', () => {
  test('loses all access', async () => {
    const f = db('dis');
    await assertFails(getDoc(doc(f, `buildings/${BID}`)));
    await assertFails(getDocs(collection(f, `buildings/${BID}/meta`)));
    await assertFails(getDocs(collection(f, `buildings/${BID}/months`)));
    await assertFails(setDoc(doc(f, `buildings/${BID}/months/1403-05`), { debits: [] }));
    await assertFails(getDocs(collection(f, `buildings/${BID}/members`)));
    await assertFails(getDocs(collection(f, `buildings/${BID}/invites`)));
    await assertFails(setDoc(doc(f, `buildings/${BID}/members/vw`), member('disabled')));
    // can only see own member doc (so the app can say "access removed")
    await assertSucceeds(getDoc(doc(f, `buildings/${BID}/members/dis`)));
  });
  test('admin demoted to disabled loses admin power', async () => {
    await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), `buildings/${BID}/members/adm`), member('disabled')));
    await assertFails(setDoc(doc(db('adm'), `buildings/${BID}/members/vw`), member('admin')));
    await assertFails(setDoc(doc(db('adm'), `buildings/${BID}/meta/units`), { units: [] }));
  });
});

describe('directory users/{uid}/buildings', () => {
  test('self read only', async () => {
    await assertSucceeds(getDoc(doc(db('vw'), `users/vw/buildings/${BID}`)));
    await assertSucceeds(getDocs(collection(db('vw'), 'users/vw/buildings')));
    await assertFails(getDoc(doc(db('adm'), `users/vw/buildings/${BID}`)));
    await assertFails(getDocs(collection(db('adm'), 'users/vw/buildings')));
  });
  test('self write only with a member doc; foreign write only by admin of that bid', async () => {
    const e = { name: 'x', role: 'admin', added: 1 };
    await assertFails(setDoc(doc(db('stranger'), `users/stranger/buildings/${BID}`), e));
    await assertSucceeds(setDoc(doc(db('vw'), `users/vw/buildings/${BID}`), { ...e, role: 'viewer' }));
    await assertSucceeds(setDoc(doc(db('adm'), `users/vw/buildings/${BID}`), e));
    await assertFails(setDoc(doc(db('vw'), `users/adm/buildings/${BID}`), e));
    await assertFails(setDoc(doc(db('other'), `users/vw/buildings/${BID}`), e));
    await assertFails(setDoc(doc(db('vw'), `users/vw/buildings/${BID}`), { ...e, extra: 1 }));
    await assertSucceeds(deleteDoc(doc(db('adm'), `users/dis/buildings/${BID}`)));
    await assertFails(deleteDoc(doc(db('other'), `users/vw/buildings/${BID}`)));
    await assertFails(setDoc(doc(db('vw'), 'users/vw'), { a: 1 }));
    await assertFails(setDoc(doc(db('vw'), 'users/vw/other/x'), { a: 1 }));
  });
});

describe('ownership transfer', () => {
  test('only owner, only to an existing admin member', async () => {
    await assertFails(setDoc(doc(db('owner'), `buildings/${BID}`), building('vw')));       // viewer
    await assertFails(setDoc(doc(db('owner'), `buildings/${BID}`), building('dis')));      // disabled
    await assertFails(setDoc(doc(db('owner'), `buildings/${BID}`), building('nobody')));   // not a member
    await assertFails(setDoc(doc(db('adm2'), `buildings/${BID}`), building('adm')));       // not owner
    await assertSucceeds(setDoc(doc(db('owner'), `buildings/${BID}`), building('adm')));
    // the new owner is now protected, the old owner is not
    await assertFails(setDoc(doc(db('owner'), `buildings/${BID}/members/adm`), member('viewer')));
    await assertSucceeds(setDoc(doc(db('adm'), `buildings/${BID}/members/owner`), member('viewer')));
  });
});

describe('old v1 top-level paths are closed', () => {
  test('no reads or writes at all', async () => {
    for (const uid of [null, 'owner', 'adm']) {
      const f = db(uid);
      await assertFails(getDoc(doc(f, 'config/owner')));
      await assertFails(setDoc(doc(f, 'config/owner'), { uid: 'owner' }));
      await assertFails(setDoc(doc(f, 'config/migrated'), { bid: BID, at: 1 }));
      await assertFails(getDoc(doc(f, 'roles/adm')));
      await assertFails(setDoc(doc(f, 'roles/x'), member('admin')));
      await assertFails(getDocs(collection(f, 'meta')));
      await assertFails(setDoc(doc(f, 'months/1403-05'), { debits: [] }));
    }
  });
});
