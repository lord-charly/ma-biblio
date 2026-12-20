// Données gardées sur le téléphone (IndexedDB).
export const DEFAULT_RUBRIQUES = [
  { id: 'livre', name: 'Livres', color: 'blue', order: 0 },
  { id: 'bd', name: 'BD', color: 'orange', order: 1 },
  { id: 'manga', name: 'Manga', color: 'pink', order: 2 },
]

const done = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

const STORES = ['books', 'rubriques', 'outbox', 'meta']
let dbPromise
function open() {
  return dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('ma-biblio', 2)
    request.onupgradeneeded = event => {
      const db = request.result
      if (event.oldVersion < 1) {
        db.createObjectStore('books', { keyPath: 'id' })
        const rubriques = db.createObjectStore('rubriques', { keyPath: 'id' })
        DEFAULT_RUBRIQUES.forEach(rubrique => rubriques.add(rubrique))
      }
      // outbox : changements pas encore envoyés au compte. meta : compte relié à ce téléphone.
      db.createObjectStore('outbox', { keyPath: 'key' })
      db.createObjectStore('meta', { keyPath: 'key' })
    }
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
    request.onerror = () => reject(request.error)
  })
}

const finished = tx => new Promise((resolve, reject) => {
  tx.oncomplete = resolve
  tx.onerror = tx.onabort = () => reject(tx.error)
})
const queue = (tx, kind, id) => tx.objectStore('outbox').put({ key: `${kind}/${id}`, kind, id, rev: crypto.randomUUID() })

export async function loadAll() {
  const tx = (await open()).transaction(['books', 'rubriques'])
  const [books, rubriques] = await Promise.all([done(tx.objectStore('books').getAll()), done(tx.objectStore('rubriques').getAll())])
  return { books, rubriques }
}

/** Écrit et supprime en une seule transaction : tout passe, ou rien. Chaque changement est noté pour le compte en ligne. */
export async function write({ books = [], rubriques = [], deleteBooks = [], deleteRubriques = [] }) {
  const tx = (await open()).transaction(STORES, 'readwrite')
  const end = finished(tx)
  for (const [kind, puts, deletes] of [['books', books, deleteBooks], ['rubriques', rubriques, deleteRubriques]]) {
    puts.forEach(item => { tx.objectStore(kind).put(item); queue(tx, kind, item.id) })
    deletes.forEach(id => { tx.objectStore(kind).delete(id); queue(tx, kind, id) })
  }
  await end
}

// ---------- Compte en ligne ----------

export const getAccount = async () => done((await open()).transaction('meta').objectStore('meta').get('account'))
export const countPending = async () => done((await open()).transaction('outbox').objectStore('outbox').count())

export async function forgetAccount() {
  const tx = (await open()).transaction('meta', 'readwrite')
  const end = finished(tx)
  tx.objectStore('meta').delete('account')
  await end
}

/** Changements à envoyer, avec le contenu actuel (null si supprimé). */
export async function pending() {
  const tx = (await open()).transaction(STORES)
  const entries = await done(tx.objectStore('outbox').getAll())
  return Promise.all(entries.map(async entry => ({ ...entry, data: await done(tx.objectStore(entry.kind).get(entry.id)) ?? null })))
}

/** Retire de la file ce qui a été envoyé, sauf si c'est redevenu différent entre-temps. */
export async function settle(entries) {
  const tx = (await open()).transaction('outbox', 'readwrite')
  const end = finished(tx)
  const outbox = tx.objectStore('outbox')
  await Promise.all(entries.map(async ({ key, rev }) => { if ((await done(outbox.get(key)))?.rev === rev) outbox.delete(key) }))
  await end
}

const same = (a, b) => JSON.stringify(a && Object.entries(a).sort()) === JSON.stringify(b && Object.entries(b).sort())

/**
 * Applique ce qui vient du compte, en une seule transaction. Un changement local pas encore envoyé garde la priorité.
 * link : première liaison ; le compte a la priorité, et ce qui n'existe que sur le téléphone sera envoyé.
 * replace : oublie d'abord les livres du téléphone.
 */
export async function applyRemote(changes, account, { link = false, replace = false } = {}) {
  const tx = (await open()).transaction(STORES, 'readwrite')
  const end = finished(tx)
  const store = name => tx.objectStore(name)
  const current = await done(store('meta').get('account'))
  if (!link && current?.uid !== account.uid) { await end; return [] }
  if (link) store('outbox').clear()
  if (replace) { store('books').clear(); store('rubriques').clear() }
  if (replace && !changes.some(change => change.kind === 'rubriques')) DEFAULT_RUBRIQUES.forEach(rubrique => store('rubriques').put(rubrique))
  if (link) {
    const known = new Set(changes.map(change => `${change.kind}/${change.id}`))
    for (const kind of ['books', 'rubriques']) for (const id of await done(store(kind).getAllKeys())) if (!known.has(`${kind}/${id}`)) queue(tx, kind, id)
  }
  const applied = []
  for (const change of changes) {
    const { kind, id, data } = change
    if (!link && await done(store('outbox').get(`${kind}/${id}`))) continue
    const local = await done(store(kind).get(id)) ?? null
    if (same(local, data)) continue
    // Une rubrique d'origine jamais modifiée en ligne ne doit pas effacer celle renommée sur ce téléphone.
    if (link && local && kind === 'rubriques' && DEFAULT_RUBRIQUES.some(rubrique => same(rubrique, data))) { queue(tx, kind, id); continue }
    if (data) store(kind).put(data)
    else store(kind).delete(id)
    applied.push(change)
  }
  store('meta').put({ ...account, key: 'account' })
  await end
  return applied
}
