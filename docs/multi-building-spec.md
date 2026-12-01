# Multi-building design spec (v2.0) — shared contract for all sessions

Goal: one app / one URL / one Firebase project serves many buildings. Anyone can sign up, create their own building (becoming its owner+admin), and invite residents. Data of different buildings must never leak between them. The existing single building's data must be migrated without loss.

## Firestore layout

| Path | Fields | Notes |
|---|---|---|
| `buildings/{bid}` | `name` (string), `ownerUid` (string), `created` (ms number), optional `migratedFrom` ('legacy') | `bid`: 20 random chars [A-Za-z0-9] from `crypto.getRandomValues`, except the migrated building whose bid is `'m' + legacyOwnerUid` |
| `buildings/{bid}/members/{uid}` | `role` ('admin'\|'viewer'\|'disabled'), `name`, `email`, `created` (ms), optional `inviteCode` (string, set only when joined via invite) | **The only source of authority.** |
| `buildings/{bid}/invites/{code}` | `role` ('admin'\|'viewer'), `createdBy` (uid), `created` (ms), `expires` (ms) | `code`: 24 random chars. Multi-use until expiry (default 7 days) or deletion by an admin. |
| `buildings/{bid}/meta/settings`, `buildings/{bid}/meta/units` | same bodies as today's `meta/*` | |
| `buildings/{bid}/months/{docId}` | same bodies/ids as today's `months/*` | |
| `users/{uid}/buildings/{bid}` | `name` (building name), `role` (hint only), `added` (ms) | Directory so a user can find their buildings without queries. **A hint, never authority.** |

Legacy (v1, read-only after v2): `config/owner {uid}`, `roles/{uid}`, `meta/*`, `months/*`. New: `config/migrated {bid, at}` written once by the legacy owner when migration finishes.

## Write sequences (rules depend on this order)

- **Create building:** (1) `setDoc buildings/{bid}` {name, ownerUid: me, created} → (2) `setDoc buildings/{bid}/members/{me}` {role:'admin', name, email, created} → (3) `setDoc users/{me}/buildings/{bid}` {name, role:'admin', added}.
- **Join via invite** (link `…/?join=<bid>.<code>` or code typed as `<bid>.<code>`): (1) `getDoc buildings/{bid}/invites/{code}` → check not expired → (2) `setDoc buildings/{bid}/members/{me}` {role: invite.role, name, email, created, inviteCode: code} → (3) `getDoc buildings/{bid}` for its name → (4) `setDoc users/{me}/buildings/{bid}`.
- **Admin adds a user by email+password** (existing flow, secondary app instance creates the Auth account): `setDoc buildings/{bid}/members/{newUid}` then `setDoc users/{newUid}/buildings/{bid}`.
- **Admin changes a role:** `setDoc buildings/{bid}/members/{uid}` (full body, role changed). Not allowed on self or on the owner.
- **Remove member:** admin sets role 'disabled' (preferred) or deletes the member doc; also delete `users/{uid}/buildings/{bid}`.
- **Leave building:** member (not owner) deletes own member doc and own directory entry.
- **Transfer ownership:** owner `setDoc buildings/{bid}` with `ownerUid` = an existing admin member (name/created unchanged).
- **Rename building:** admin updates `buildings/{bid}.name` (and meta/settings.name as today).

## Security rules (summary — session "rules" implements)

- Signed-in required everywhere except `config/owner` read.
- `buildings/{bid}`: get if member (admin/viewer) of bid; no list. Create if `request.resource.data.ownerUid == auth.uid` and doc doesn't exist, fields valid. Update: admin may change only `name`; owner may additionally change `ownerUid` to a uid whose member doc has role 'admin'. Delete: never (from client).
- `members/{uid}`: get if self or admin of bid; list if admin of bid. Create if (a) owner creating own admin doc (`auth.uid == uid && get(building).ownerUid == uid && role=='admin'`), or (b) admin of bid creating someone else (uid != owner), or (c) self-join: `auth.uid == uid`, `inviteCode` names an existing, unexpired invite of the same bid whose `role` equals the requested role. Update: admin of bid, not self, not the owner's doc, valid role. Delete: admin (not owner's doc) or self (if not owner). Fields restricted to the schema.
- `invites/{code}`: get by any signed-in user (code is secret); list/create/delete by admin of bid; no update. Role ∈ {admin, viewer}, `createdBy == auth.uid`.
- `meta/{docId}` (only `settings`,`units`) and `months/{docId}`: read if member (admin|viewer), write if admin.
- `users/{uid}/buildings/{bid}`: read/list by self only. Create/update by self only if a member doc exists for (bid, self), or by an admin of bid. Delete by self or admin of bid.
- Legacy: `config/owner` read public, no writes. `config/migrated` read signed-in, create once by legacy owner. `roles/*`, `meta/*`, `months/*` (top level): read by legacy owner or by legacy members with role admin|viewer; **no writes**.
- Disabled members: role 'disabled' grants nothing.

## Client contract

- Only these Firebase functions may be used (the Android build bundles exactly these): `initializeApp, deleteApp, getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, sendPasswordResetEmail, getFirestore, doc, getDoc, setDoc, deleteDoc, collection, onSnapshot`. One-off collection reads = `onSnapshot` then unsubscribe on first result.
- `online/migrate.js` (session "migrate") is a classic script loaded by index.html after Firebase is ready. It exposes:
  - `window.legacyMigration.status(FS, user)` → Promise of `{legacy: bool, isOwner: bool, migratedBid: string|null}`.
  - `window.legacyMigration.run(FS, user, onProgress)` → Promise of `bid`. Idempotent and resumable. Only for the legacy owner. `onProgress(textFa)` gets Persian progress messages. It copies meta/months, recreates all legacy roles as members (+ directory entries), writes `config/migrated` last, verifies by reading back counts, and throws an Error with a Persian `message` on failure.
- Building ids in `localStorage['sakhteman.lastBid']` (wrapped in try/catch).
- App version 2.0 (`APP_VERSION='۲.۰'`, sw.js `VERSION='2.0.0'`).
