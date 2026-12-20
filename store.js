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

let dbPromise
function open() {
  return dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('ma-biblio', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('books', { keyPath: 'id' })
      const rubriques = request.result.createObjectStore('rubriques', { keyPath: 'id' })
      DEFAULT_RUBRIQUES.forEach(rubrique => rubriques.add(rubrique))
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function loadAll() {
  const tx = (await open()).transaction(['books', 'rubriques'])
  const [books, rubriques] = await Promise.all([done(tx.objectStore('books').getAll()), done(tx.objectStore('rubriques').getAll())])
  return { books, rubriques }
}

/** Écrit et supprime en une seule transaction : tout passe, ou rien. */
export async function write({ books = [], rubriques = [], deleteBooks = [], deleteRubriques = [] }) {
  const tx = (await open()).transaction(['books', 'rubriques'], 'readwrite')
  books.forEach(book => tx.objectStore('books').put(book))
  rubriques.forEach(rubrique => tx.objectStore('rubriques').put(rubrique))
  deleteBooks.forEach(id => tx.objectStore('books').delete(id))
  deleteRubriques.forEach(id => tx.objectStore('rubriques').delete(id))
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve
    tx.onerror = tx.onabort = () => reject(tx.error)
  })
}
