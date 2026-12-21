// Compte et copie en ligne (Firebase). Cette configuration est publique par nature :
// ce sont les règles de firestore.rules qui réservent chaque bibliothèque à son compte.
import { initializeApp } from './vendor/firebase-app.js'
import { initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, onAuthStateChanged, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, signOut as authSignOut, sendPasswordResetEmail, reauthenticateWithCredential, EmailAuthProvider, deleteUser } from './vendor/firebase-auth.js'
import { getFirestore, collection, doc, getDocs, query, where, orderBy, startAfter, limit, writeBatch, serverTimestamp, Timestamp, setDoc, deleteDoc } from './vendor/firebase-firestore-lite.js'

const app = initializeApp({
  apiKey: 'AIzaSyALOm5PI1-lVH7J2wsZzliBVSI6_OfiCR4',
  authDomain: 'ma-biblio-420ec.firebaseapp.com',
  projectId: 'ma-biblio-420ec',
  appId: '1:812702494495:web:f955392f2f2566d30aca2a',
})
const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] })
auth.languageCode = 'fr'
const db = getFirestore(app)
const items = uid => collection(db, 'users', uid, 'items')

/** Appelle onUser avec { uid, email } ou null, au démarrage puis à chaque changement. */
export const watchUser = onUser => onAuthStateChanged(auth, user => onUser(user && { uid: user.uid, email: user.email }))
export const signUp = (email, password) => createUserWithEmailAndPassword(auth, email, password)
export const signIn = (email, password) => signInWithEmailAndPassword(auth, email, password)
export const signOut = () => authSignOut(auth)
export const resetPassword = email => sendPasswordResetEmail(auth, email)

export async function deleteAccount(password) {
  const user = auth.currentUser
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password))
  for (;;) {
    const { docs } = await getDocs(query(items(user.uid), limit(200)))
    if (!docs.length) break
    const batch = writeBatch(db)
    docs.forEach(found => batch.delete(found.ref))
    await batch.commit()
  }
  await deleteUser(user)
}

/** Renvoie tout ce qui a changé en ligne depuis `cursor` (en millisecondes ; 0 = tout). */
export async function pull(uid, cursor) {
  const changes = []
  let after
  for (;;) {
    const page = await getDocs(query(items(uid), where('updated', '>', Timestamp.fromMillis(cursor)), orderBy('updated'), ...(after ? [startAfter(after)] : []), limit(100)))
    for (const found of page.docs) {
      const { kind, id, data, updated } = found.data()
      changes.push({ kind, id, data })
      cursor = Math.max(cursor, updated.toMillis())
    }
    if (page.docs.length < 100) return { changes, cursor }
    after = page.docs.at(-1)
  }
}

/** Envoie des éléments ; `data: null` signale une suppression aux autres appareils. */
export async function push(uid, changes) {
  const batch = writeBatch(db)
  for (const { kind, id, data } of changes) batch.set(doc(items(uid), `${kind}_${encodeURIComponent(id)}`), { kind, id, data, updated: serverTimestamp() })
  await batch.commit()
}

/** Abonnement aux notifications de cet appareil (lu chaque matin par le robot). */
const pushId = async endpoint => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint)))].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('')
export async function savePush(uid, subscription) {
  const { endpoint, keys } = subscription.toJSON()
  await setDoc(doc(db, 'users', uid, 'push', await pushId(endpoint)), { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, created: serverTimestamp() })
}
export async function removePush(uid, endpoint) {
  await deleteDoc(doc(db, 'users', uid, 'push', await pushId(endpoint)))
}
