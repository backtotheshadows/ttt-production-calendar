// Firebase wiring for the TTT Production Calendar.
// Gives the page a small `db` object with the same shape the calendar already uses:
//   db.collection(name).onSnapshot(ok, err)       -> {docs:[{id,exists,data()}], metadata}
//   db.collection(name).doc(id).set(v) / .delete()
//   db.doc('board/notes').set(v) / .onSnapshot(ok, err)
import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail } from 'firebase/auth';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
         collection, doc, setDoc, deleteDoc, onSnapshot } from 'firebase/firestore';

const cfg = (window.TTT_CONFIG || {}).firebase;
const $ = id => document.getElementById(id);
const gate = $('gate'), gForm = $('gForm'), gMsg = $('gMsg');
const say = (t, bad) => { gMsg.textContent = t || ''; gMsg.className = 'gmsg' + (bad ? ' bad' : ''); };

if (!cfg || !cfg.apiKey || /PASTE/.test(cfg.apiKey)) {
  gate.hidden = false; gForm.hidden = true;
  say('Firebase is not set up yet: add your project settings to config.js.', true);
} else {
  const app = initializeApp(cfg);
  const auth = getAuth(app);
  const fs = initializeFirestore(app, {
    ignoreUndefinedProperties: true,
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
  });
  const snap = s => ({ id: s.id, exists: s.exists(), data: () => s.data(), metadata: s.metadata });
  const ref = r => ({
    set: v => setDoc(r, v),
    delete: () => deleteDoc(r),
    onSnapshot: (ok, err) => onSnapshot(r, s => ok(snap(s)), err)
  });
  const db = {
    collection: name => ({
      doc: id => ref(doc(fs, name, id)),
      onSnapshot: (ok, err) => onSnapshot(collection(fs, name), { includeMetadataChanges: false },
        s => ok({ docs: s.docs.map(snap), metadata: s.metadata }), err)
    }),
    doc: path => ref(doc(fs, path))
  };

  let started = false;
  onAuthStateChanged(auth, user => {
    if (user) {
      gate.hidden = true;
      const who = $('who'); if (who) { who.hidden = false; who.title = 'Signed in as ' + user.email + '. Click to sign out.'; }
      if (!started) { started = true; window.tttDbResolve(db); }
    } else {
      if (started) { location.reload(); return; }   // signed out: start clean
      gate.hidden = false; gForm.hidden = false; say(''); $('gEmail').focus();
    }
  });

  gForm.addEventListener('submit', async e => {
    e.preventDefault(); say('Signing in…');
    try { await signInWithEmailAndPassword(auth, $('gEmail').value.trim(), $('gPass').value); say(''); }
    catch (err) { say(/invalid|wrong|not-found|credential/i.test(err.code || '') ? 'That email and password don’t match.' : 'Could not sign in: ' + (err.code || err.message), true); }
  });
  $('gReset').addEventListener('click', async () => {
    const em = $('gEmail').value.trim();
    if (!em) { say('Type your email first, then click this again.', true); return; }
    try { await sendPasswordResetEmail(auth, em); say('A reset link is on its way to ' + em + '.'); }
    catch (err) { say('Could not send a reset link: ' + (err.code || err.message), true); }
  });
  const who = $('who'); if (who) who.addEventListener('click', () => signOut(auth));
}
