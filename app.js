import { loadAll, write, getAccount, countPending, forgetAccount } from './store.js'
import { link, sync } from './sync.js'
import { normalizeISBN, findBook, findCover, searchBooks, volumeEditions, titleEditions, seriesTitles, commonTitle, firstCover } from './lookup.js'
import { Camera, readImage, prepare } from './scanner.js'
import { needsFrench, withFrench } from './translate.js'
import { searchMedia, findPoster, releaseDate, filmId, postersFor } from './media.js'
import { searchShows, loadShow, code } from './tv.js'
import { searchCollections, lineCollections, completeCatalog, collectionItems, pictures } from './catalog.js'

const $ = (selector, root = document) => root.querySelector(selector)
const esc = text => String(text ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
const compare = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' }).compare
const fold = text => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
const cap = text => text[0].toUpperCase() + text.slice(1)
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`
const today = () => new Date().toLocaleDateString('sv')
const longDate = iso => new Date(iso + 'T12:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })
const newId = () => crypto.randomUUID()

const VERSION = '28'
const COLORS = { blue: 'Bleu', orange: 'Orange', pink: 'Rose', teal: 'Turquoise', purple: 'Violet', green: 'Vert', red: 'Rouge', brown: 'Marron' }
const SORTS = { recent: 'Ajout récent', title: 'Titre', author: 'Auteur', series: 'Série et tome' }

let books = []
let rubriques = []
let tab = 'library'
let lastTab = 'library'
// Les films et les séries TV sont rangés avec les livres, marqués par leur type.
const TYPES = { films: 'film', tv: 'tv' }
const typeOf = book => book.type || ''
const isBook = book => !book.type
const WORDS = {
  '': { one: 'livre', the: 'le livre', this: 'ce livre', read: 'lu', reading: 'lecture' },
  film: { one: 'film', the: 'le film', this: 'ce film', read: 'vu', reading: 'visionnage' },
  tv: { one: 'série', the: 'la série', this: 'cette série', read: 'vu', reading: 'visionnage' },
  objet: { one: 'objet', the: "l'objet", this: 'cet objet', read: 'possédé', reading: '' },
}
const CATALOGS = { funko: 'Funko Wiki (Fandom)', popmart: 'The Monsters Wiki (Fandom)', monchhichi: 'monchhichi.eu',
  lego: 'Rebrickable', reaction: 'super7.com', kenner: 'wikis de Fandom', mattel: 'wikis de Fandom' }
const catalogs = new Map()
// Chaque onglet a ses rubriques : livres (sans scope), films (« film »), séries TV (« tv ») et objets (« objet »).
const SCOPES = ['film', 'tv', 'objet']
const scopeOf = type => SCOPES.includes(type) ? type : ''
const rubriquesFor = scope => rubriques.filter(r => (r.scope ?? '') === scope)
// Rubrique choisie dans les onglets Films et Séries TV.
const chosen = { film: '', tv: '' }
let openCollection = ''
const words = book => WORDS[typeOf(book)]
const noFilters = () => ({ rubrique: '', read: '', loan: '', author: '' })
let filters = noFilters()
let search = ''
let sort = localStorage.getItem('tri') in SORTS ? localStorage.getItem('tri') : 'recent'

// ---------- Données ----------

const rubriqueOf = book => rubriques.find(r => r.id === book.rubrique)
const colorOf = book => rubriqueOf(book)?.color ?? 'gray'
const authorsOf = book => book.authors.split(',').map(a => a.trim()).filter(Boolean)
const sameSeries = (series, exceptId) => {
  const key = fold(series ?? '').trim()
  return key ? books.filter(b => isBook(b) && b.id !== exceptId && fold(b.series).trim() === key) : []
}
/** « 1 à 3, 9, 10 » : les tomes possédés, en regroupant ceux qui se suivent. */
function volumeList(list) {
  const numbers = [...new Set(list.map(b => b.volume.trim()).filter(Boolean))].sort(compare)
  const parts = []
  for (const v of numbers) {
    const last = parts.at(-1)
    if (last && /^\d+$/.test(v) && /^\d+$/.test(last.end) && +v === +last.end + 1) last.end = v
    else parts.push({ start: v, end: v })
  }
  return parts.map(p => p.start === p.end ? p.start : +p.end === +p.start + 1 ? `${p.start}, ${p.end}` : `${p.start} à ${p.end}`).join(', ')
}
/** « tomes 8, 10 et 1 sans numéro » */
function volumesText(list) {
  const numbers = volumeList(list)
  const unnumbered = list.filter(b => !b.volume.trim()).length
  const parts = [numbers && `${numbers.includes(',') || numbers.includes(' à ') ? 'tomes' : 'tome'} ${numbers}`, unnumbered && `${unnumbered} sans numéro`].filter(Boolean)
  return parts.join(' et ')
}
/** Phrase sur les tomes déjà possédés d'une série. */
function seriesInfo(series, exceptId) {
  const own = sameSeries(series, exceptId)
  if (!own.length) return ''
  return `Vous avez déjà ${plural(own.length, 'tome')} de ${own[0].series} : ${volumesText(own)}.`
}
const seriesLine = book => book.type === 'objet' ? '' : book.type === 'film' ? book.year
  : book.type === 'tv' ? [book.volume && `saison ${book.volume}`, book.year].filter(Boolean).join(' · ')
  : [book.series, book.volume && `tome ${book.volume}`].filter(Boolean).join(' · ')

async function saveBook(book) {
  await commit({ books: [book] })
  const index = books.findIndex(b => b.id === book.id)
  if (index < 0) books.push(book)
  else books[index] = book
  render()
}

/** Toute écriture passe par ici, pour signaler un échec au lieu de le cacher. */
async function commit(changes) {
  try {
    await write(changes)
    syncSoon()
  } catch (error) {
    toast("L'enregistrement a échoué. Vérifiez l'espace libre du téléphone.")
    throw error
  }
}

const coverCache = async action => { try { await action(await caches.open('couvertures')) } catch { /* hors ligne : sans gravité */ } }
const keepCover = url => url.startsWith('https:') && coverCache(async cache => {
  // Seul Open Library permet de vérifier la réponse.
  const opaque = !url.startsWith('https://covers.openlibrary.org/')
  const response = await fetch(url, { mode: opaque ? 'no-cors' : 'cors' })
  if (opaque || response.ok) await cache.put(url, response)
})
const dropCover = url => url && !books.some(b => b.cover === url) && coverCache(cache => cache.delete(url))

// ---------- Séries de livres ----------

let openSeries = ''
const byVolume = (a, b) => !a.volume.trim() - !b.volume.trim() || compare(a.volume, b.volume) || compare(a.title, b.title)
/** Les séries de la bibliothèque, avec où on en est de la lecture. */
function collections() {
  const groups = new Map()
  for (const book of books.filter(isBook)) {
    const key = fold(book.series ?? '').trim()
    if (key) groups.set(key, [...(groups.get(key) ?? []), book])
  }
  return [...groups].map(([key, list]) => {
    list.sort(byVolume)
    const numbers = new Set(list.map(b => b.volume.trim()).filter(v => /^\d+$/.test(v)).map(Number))
    // Nombre de tomes parus, s'il a été indiqué sur la page de la série.
    const total = Math.max(0, ...list.map(b => parseInt(b.seriesTotal, 10) || 0))
    const max = Math.max(total, ...numbers)
    const missing = max <= 300 ? Array.from({ length: max }, (_, i) => i + 1).filter(n => !numbers.has(n)) : []
    return { key, name: list[0].series, list, read: list.filter(b => b.read).length, next: list.find(b => !b.read), missing, total }
  }).sort((a, b) => compare(a.name, b.name))
}
const volumeName = book => book.volume.trim() ? `tome ${book.volume.trim()}` : book.title
const progress = c => `<span class="progress" role="img" aria-label="${c.read} lus sur ${c.list.length}"><i style="width:${Math.round(100 * c.read / c.list.length)}%"></i></span>`
const missingText = c => c.missing.length ? `Il vous manque ${c.missing.length > 1 ? 'les tomes' : 'le tome'} ${volumeList(c.missing.map(n => ({ volume: String(n) })))}` : ''
const serieRow = c => `<div class="row serie"><button class="open" data-act="serie" data-id="${esc(c.key)}">${cover(c.next ?? c.list.at(-1))}<span class="text">
  <b>${esc(c.name)}</b>
  <span>${c.next ? `À lire : ${esc(volumeName(c.next))}` : 'Tout est lu'}</span>
  ${progress(c)}
  <span class="muted">${c.read} lu${c.read > 1 ? 's' : ''} sur ${plural(c.list.length, 'tome')}${c.missing.length ? ` · ${c.missing.length} pas acheté${c.missing.length > 1 ? 's' : ''}` : ''}</span>
</span></button></div>`
const serieTile = c => `<button class="book-tile" data-act="serie" data-id="${esc(c.key)}">${cover(c.next ?? c.list.at(-1))}
  <b>${esc(c.name)}</b><span class="muted">${c.read} lu${c.read > 1 ? 's' : ''} sur ${plural(c.list.length, 'tome')}</span></button>`
/** Onglet Livres : une ligne par série, une ligne par livre seul, dans l'ordre du tri choisi. */
function bookList(found) {
  const series = new Map(collections().map(c => [c.key, c]))
  const shown = new Set()
  const items = []
  for (const book of found) {
    const key = fold(book.series ?? '').trim()
    if (!key) items.push(layout === 'mosaique' ? tile(book) : row(book))
    else if (!shown.has(key)) { shown.add(key); items.push(layout === 'mosaique' ? serieTile(series.get(key)) : serieRow(series.get(key))) }
  }
  return layout === 'mosaique' ? `<div class="mosaic">${items.join('')}</div>` : items.join('')
}
// Tomes pas achetés : titre (Wikidata, sinon BnF) et couverture (BnF, Open Library, Inventaire), gardés sur le téléphone.
const MISSING_KEY = 'tomes-manquants-2'
const missingInfo = (() => { try { return JSON.parse(localStorage.getItem(MISSING_KEY)) ?? {} } catch { return {} } })()
localStorage.removeItem('tomes-manquants')
const looking = new Set()
async function findTome(c, n, titles, publisher) {
  const named = titles[n] ?? ''
  // Le titre donné par Wikidata est fiable s'il existe au catalogue ; sinon on cherche par numéro.
  const byTitle = named ? await titleEditions(named, c.name) : []
  const editions = byTitle.length ? byTitle : await volumeEditions(c.name, n, publisher)
  const found = await firstCover(editions)
  const edition = found?.edition ?? editions[0]
  return { at: Date.now(), cover: found?.url ?? '', title: byTitle.length ? named : commonTitle(editions, c.name),
    isbn: edition?.isbn ?? '', publisher: edition?.publisher ?? '', year: edition?.year ?? '' }
}
async function findMissing(c) {
  const stale = info => !info || (!info.cover && Date.now() - info.at > 864e5)
  const wanted = c.missing.filter(n => stale(missingInfo[`${c.key}|${n}`])).slice(0, 40)
  if (!wanted.length || looking.has(c.key) || !navigator.onLine) return
  looking.add(c.key)
  const publisher = c.list.find(b => b.publisher)?.publisher ?? ''
  try {
    const titles = await seriesTitles(c.name).catch(() => ({}))
    // Un tome à la fois, avec une pause : la BnF refuse les demandes trop rapprochées.
    // Si elle refuse quand même, on s'arrête : la suite sera cherchée à la prochaine ouverture de la série.
    for (const n of wanted) {
      try { missingInfo[`${c.key}|${n}`] = await findTome(c, n, titles, publisher) } catch (error) { console.warn(error); break }
      try { localStorage.setItem(MISSING_KEY, JSON.stringify(missingInfo)) } catch { /* plein : sans gravité */ }
      if (tab === 'library' && openSeries === c.key && !$('dialog[open]')) render()
      await new Promise(resolve => setTimeout(resolve, 1500))
    }
  } finally { looking.delete(c.key) }
}
/** Un tome de la série qui n'est pas dans la bibliothèque : le toucher l'ajoute. */
function missingRow(c, n) {
  const info = missingInfo[`${c.key}|${n}`]
  const title = info?.title && fold(info.title) !== fold(c.name) ? info.title : ''
  return `<div class="row missing"><button class="open" data-act="buy" data-id="${esc(c.key)}|${n}">${cover({ title: `${c.name} ${n}`, cover: info?.cover }, 'gray')}<span class="text">
  <b>Tome ${n}</b><span class="muted">${esc(title || c.name)}</span><span class="want">Pas acheté</span></span></button></div>`
}
function seriesPage(c) {
  const unread = c.list.length - c.read
  const at = b => /^\d+$/.test(b.volume.trim()) ? +b.volume.trim() : Infinity
  const lines = [...c.list.map(b => [at(b), row(b, true)]), ...c.missing.map(n => [n, missingRow(c, n)])].sort((x, y) => x[0] - y[0])
  const count = (n, word) => `<b>${n}</b> ${word}${n > 1 ? 's' : ''}`
  return `<div class="top"><button class="back" data-act="serie" data-id="">‹ Livres</button></div>
  <h1>${esc(c.name)}</h1>
  <div class="serie-head">${progress(c)}
  <p>${count(c.read, 'lu')} · ${count(unread, 'pas encore lu')} · ${count(c.missing.length, 'pas acheté')}</p>
  <p class="muted">Vous avez ${plural(c.list.length, 'tome')}${c.total ? ` sur ${c.total} parus` : ''}${c.next ? ` · à lire : ${esc(volumeName(c.next))}` : ''}.</p>
  <p><button class="filebtn" data-act="series-total" data-id="${esc(c.key)}">${c.total ? `Modifier le nombre de tomes parus (${c.total})` : 'Indiquer le nombre de tomes parus'}</button></p>
  <p class="muted">Glissez un tome vers la gauche pour le marquer comme lu. Touchez un tome pas acheté pour l'ajouter.</p></div>
  <div id="results">${lines.map(l => l[1]).join('')}</div>`
}

// ---------- Affichage ----------

const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`
const cover = (book, color = colorOf(book)) => `<span class="cover ${book.ref ? 'figure' : ''}" style="--c:var(--${color})" aria-hidden="true"><em>${esc(book.title)}</em>${
  book.cover ? `<img src="${esc(book.cover)}" alt="" loading="lazy">` : ''}</span>`

// Une couverture qui ne charge pas laisse voir la couverture de remplacement.
// On l'oublie aussi du cache, pour réessayer la prochaine fois.
document.addEventListener('error', event => {
  if (!event.target.matches?.('.cover img')) return
  const url = event.target.src
  event.target.remove()
  coverCache(cache => cache.delete(url))
}, true)

// Mosaïque : deux grandes couvertures par ligne, le titre dessous.
let layout = localStorage.getItem('affichage') === 'mosaique' ? 'mosaique' : 'liste'
const tile = book => `<button class="book-tile" data-act="book" data-id="${esc(book.id)}">${cover(book)}
  <b>${esc(book.title)}</b>${seriesLine(book) ? `<span class="muted">${esc(seriesLine(book))}</span>` : ''}</button>`

// Glisser à gauche : marquer comme lu (ou non lu). Glisser à droite ramène à la page précédente, comme partout.
const row = (book, showRead = false) => `<div class="row swipe" data-id="${esc(book.id)}">
  <div class="behind" aria-hidden="true"><span class="mark">${book.type === 'objet' ? (book.read ? 'Je le veux' : "Je l'ai") : book.read ? `Non ${words(book).read}` : cap(words(book).read)}</span></div>
  <div class="slide"><button class="open" data-act="book" data-id="${esc(book.id)}">${cover(book)}<span class="text">
    <b>${esc(book.title)}</b>
    ${seriesLine(book) ? `<span>${esc(seriesLine(book))}</span>` : ''}
    ${book.authors ? `<span class="muted">${esc(book.authors)}</span>` : ''}
    ${book.borrower ? `<span class="lent">Prêté à ${esc(book.borrower)}</span>` : ''}
    ${book.type === 'objet' && search ? `<span class="muted">${esc(rubriqueOf(book)?.name ?? 'Sans rubrique')}${book.read ? '' : ' · je le veux'}</span>` : ''}
    ${book.type === 'objet' && !search && !openCollection && !book.read ? '<span class="muted">Je le veux</span>' : ''}
    ${showRead ? (book.read ? '<span class="done">Lu</span>' : '<span class="muted">Pas encore lu</span>') : ''}
    ${book.type === 'film' && book.read && book.seenDate ? `<span class="muted">Vu le ${longDate(book.seenDate)}</span>` : ''}
    ${book.type === 'film' && !book.read && book.release > today() ? `<span class="done">Au cinéma le ${longDate(book.release)}</span>` : ''}
  </span></button></div>
</div>`

function visibleBooks() {
  const terms = fold(search).split(/\s+/).filter(Boolean)
  const type = TYPES[tab] ?? ''
  const own = tab === 'library'
  const found = books.filter(book => {
    if (typeOf(book) !== type) return false
    if (chosen[type] && (rubriqueOf(book)?.id ?? 'none') !== chosen[type]) return false
    if (!own) return terms.every(word => fold([book.title, book.authors, book.volume, book.year, book.borrower, book.notes].join(' ')).includes(word))
    if (filters.rubrique && (rubriqueOf(book)?.id ?? 'none') !== filters.rubrique) return false
    if (filters.read && book.read !== (filters.read === 'yes')) return false
    if (filters.loan && Boolean(book.borrower) !== (filters.loan === 'yes')) return false
    if (filters.author && !authorsOf(book).includes(filters.author)) return false
    const text = fold([book.title, book.authors, book.series, book.volume, book.publisher, book.year, book.isbn,
      book.borrower, book.notes, rubriqueOf(book)?.name].join(' '))
    return terms.every(word => text.includes(word))
  })
  const surname = book => authorsOf(book)[0]?.split(' ').at(-1) ?? '\uffff'
  const bySeries = (a, b) => compare(a.series || a.title, b.series || b.title) || compare(a.volume, b.volume) || compare(a.title, b.title)
  return found.sort({
    recent: (a, b) => b.added - a.added,
    title: (a, b) => compare(a.title, b.title),
    author: (a, b) => compare(surname(a), surname(b)) || bySeries(a, b),
    series: bySeries,
  }[sort])
}

const accountButton = () => `<button class="icon" data-act="account" aria-label="Compte">${icon('person')}</button>`
const searchBox = placeholder => `<div class="searchbox"><input type="search" id="search" placeholder="${placeholder}" aria-label="Rechercher" value="${esc(search)}" autocomplete="off" autocorrect="off" enterkeyhint="search">
      <button type="button" class="erase" data-act="erase" aria-label="Effacer la recherche" ${search ? '' : 'hidden'}>${icon('x')}</button></div>`
const layoutButton = () => `<button class="icon" data-act="layout" aria-label="${layout === 'liste' ? 'Afficher en mosaïque' : 'Afficher en liste'}">${icon(layout === 'liste' ? 'grid' : 'list')}</button>`
const mediaView = (title, type) => `<div class="top">${accountButton()}<h1>${title}</h1>${layoutButton()}
    <button class="icon" data-act="add" aria-label="Ajouter ${type === 'film' ? 'un film' : 'une série'}">${icon('plus')}</button></div>
    ${searchBox(type === 'film' ? 'Titre, réalisateur, année…' : 'Titre, saison, année…')}
    ${rubriqueChips(type, chosen[type])}
    <div id="results">${results()}</div>`
/** Rubriques d'un onglet : toucher la rubrique déjà choisie permet de la modifier. */
function rubriqueChips(scope, selected) {
  const own = rubriquesFor(scope)
  const loose = own.length && books.some(b => typeOf(b) === scope && !rubriqueOf(b))
  const chips = [['', 'Tout'], ...own.map(r => [r.id, r.name]), ...(loose ? [['none', 'Sans rubrique']] : [])]
  return `<div class="chips">${chips.map(([id, name]) => `<button class="chip" data-act="chip" data-id="${esc(id)}" aria-pressed="${selected === id}">${esc(name)}</button>`).join('')}
    <button class="chip" data-act="new-rubrique" data-id="${scope}">+ Rubrique</button></div>`
}

// ---------- Collections d'objets ----------

const objets = () => books.filter(b => b.type === 'objet')
const byTitle = (a, b) => compare(a.title, b.title)
const objectList = list => layout === 'mosaique' ? `<div class="mosaic">${list.map(tile).join('')}</div>` : list.map(b => row(b)).join('')
function objectResults() {
  const all = objets()
  if (search) {
    const terms = fold(search).split(/\s+/).filter(Boolean)
    const found = all.filter(o => terms.every(w => fold([o.title, o.notes, rubriqueOf(o)?.name].join(' ')).includes(w))).sort(byTitle)
    return found.length ? `<div class="count"><span>${plural(found.length, 'objet')}</span></div>${objectList(found)}`
      : '<div class="empty"><b>Aucun résultat</b><p>Vous n\'avez aucun objet de ce nom. Pour en ajouter un, ouvrez sa collection et cherchez-le dedans.</p><button class="secondary" data-act="clear">Tout afficher</button></div>'
  }
  const sets = rubriquesFor('objet').map(r => ({ id: r.id, name: r.name, catalog: r.catalog, list: all.filter(o => o.rubrique === r.id) }))
  const loose = all.filter(o => !rubriqueOf(o))
  if (loose.length) sets.push({ id: 'none', name: 'Sans rubrique', list: loose })
  // « Tout » : les objets, rubrique par rubrique. Une collection de catalogue encore vide propose d'y chercher ; une rubrique vide n'a que sa pastille.
  const shown = sets.filter(set => set.list.length || set.catalog)
  if (!shown.length) return '<div class="empty"><b>Aucun objet pour l\'instant</b><p>Ajoutez une collection, puis cherchez-y vos objets.</p></div>'
  return shown.map(set => `<section><h2><button class="more" data-act="collection" data-id="${esc(set.id)}">${esc(set.name)} <span class="muted">${set.list.length} ›</span></button></h2>${set.list.length ? objectList(set.list.sort(byTitle))
    : `<button class="secondary" data-act="collection" data-id="${esc(set.id)}">Chercher des objets à ajouter</button>`}</section>`).join('')
}
function collectionPage(id) {
  const set = rubriques.find(r => r.id === id)
  if (set?.catalog) setTimeout(() => loadCatalog(set), 0)
  return `<div class="top"><button class="back" data-act="collection" data-id="">‹ Collections</button><span style="flex:1"></span>${layoutButton()}
    ${set?.catalog ? '' : `<button class="icon" data-act="add" aria-label="Ajouter avec une photo">${icon('plus')}</button>`}</div>
    <h1>${esc(set?.name ?? 'Sans rubrique')}</h1>
    ${set?.catalog ? `<div class="add-set">${searchBox('Chercher un objet à ajouter…')}</div>` : ''}
    ${rubriqueChips('objet', id)}
    ${set ? `<p><button class="filebtn" data-act="edit-rubrique" data-id="${esc(id)}">Modifier la rubrique</button></p>` : ''}
    ${objets().some(o => (id === 'none' ? !rubriqueOf(o) : o.rubrique === id)) ? '<p class="muted">Glissez un objet vers la gauche pour le passer de « Ma collection » à « Je le veux », et inversement.</p>' : ''}
    <div id="results">${collectionResults(id)}</div>`
}
function collectionResults(id) {
  const set = rubriques.find(r => r.id === id)
  const terms = fold(search).split(/\s+/).filter(Boolean)
  // « spiderman » trouve aussi « Spider-Man ».
  const matches = o => { const text = fold(`${o.title} ${o.notes ?? o.detail}`); const tight = text.replace(/[^\p{L}\p{N}]/gu, ''); return terms.every(w => text.includes(w) || tight.includes(w)) }
  const all = objets().filter(o => id === 'none' ? !rubriqueOf(o) : o.rubrique === id)
  const list = all.filter(matches).sort(byTitle)
  const groups = [['Ma collection', list.filter(o => o.read)], ['Je le veux', list.filter(o => !o.read)]]
    .map(([title, own]) => own.length ? `<section><h2>${title} <span class="muted">${own.length}</span></h2>${objectList(own)}</section>` : '').join('')
  if (!set?.catalog) return groups || '<div class="empty"><b>Rubrique vide</b><p>Cette collection n\'a pas de catalogue : ajoutez-y vos objets avec une photo.</p><button class="primary" data-act="add">Ajouter avec une photo</button></div>'
  const known = catalogs.get(id)
  if (!known || known === 'loading') return `${groups}<p class="muted" role="status">Chargement du catalogue…</p>`
  if (known === 'error') return `${groups}<p class="notice">Le catalogue n'a pas répondu. Vérifiez la connexion. <button class="filebtn" data-act="retry-catalog">Réessayer</button></p>`
  const have = new Set(all.map(o => o.ref).filter(Boolean))
  const missing = known.items.filter(item => !have.has(item.ref) && matches(item))
  const owned = known.items.filter(item => all.some(o => o.read && o.ref === item.ref)).length
  const line = layout === 'mosaique'
    ? item => `<button class="book-tile missing" data-act="catalog-item" data-id="${esc(item.ref)}">${cover({ ...item, cover: known.photos[item.file] }, set.color)}<b>${esc(item.title)}</b><span class="muted">${esc(item.detail)}</span></button>`
    : item => `<div class="row missing"><button class="open" data-act="catalog-item" data-id="${esc(item.ref)}">${cover({ ...item, cover: known.photos[item.file] }, set.color)}<span class="text"><b>${esc(item.title)}</b><span class="muted">${esc(item.detail)}</span></span></button></div>`
  const rows = missing.slice(0, known.shown).map(line).join('')
  return `<div class="count"><span>${owned} sur ${known.items.length}</span></div>${groups}
    ${missing.length ? `<section><h2>Je ne l'ai pas <span class="muted">${missing.length}</span></h2><p class="muted">Touchez un objet pour l'ajouter.</p>${layout === 'mosaique' ? `<div class="mosaic">${rows}</div>` : rows}
    ${missing.length > known.shown ? '<div class="stackv"><button class="secondary" data-act="more-items">Afficher la suite</button></div>' : ''}</section>`
    : groups ? '' : '<div class="empty"><b>Aucun résultat</b><p>Rien ne correspond à cette recherche.</p></div>'}
    <p class="muted">Catalogue et photos : ${CATALOGS[set.catalog.source]}.</p>`
}

// ---------- Catalogues (Funko Pop, POP MART, Monchhichi, LEGO, Kenner, ReAction, Mattel) ----------

const showCatalog = id => { if (tab === 'collections' && openCollection === id && $('#results')) $('#results').innerHTML = results() }
async function loadCatalog(set) {
  if (catalogs.has(set.id)) return
  catalogs.set(set.id, 'loading')
  try {
    const items = await collectionItems(set.catalog)
    const known = { items, photos: {}, shown: 60 }
    catalogs.set(set.id, known)
    showCatalog(set.id)
    known.photos = await pictures(set.catalog.source, items.map(item => item.file)).catch(error => { console.warn(error); return {} })
  } catch (error) {
    console.warn(error)
    catalogs.set(set.id, 'error')
  }
  showCatalog(set.id)
}

/** Objet du catalogue touché : « Je l'ai » ou « Je le veux ». */
async function addCatalogItem(ref) {
  const set = rubriques.find(r => r.id === openCollection)
  const known = catalogs.get(openCollection)
  const item = known?.items?.find(i => i.ref === ref)
  if (!set || !item) return
  const photo = known.photos[item.file] || ''
  const choice = await openSheet($('#sheet'), `<div class="bar"><button data-close>Fermer</button></div>
    <div class="hero">${cover({ ...item, cover: photo }, set.color)}<b>${esc(item.title)}</b><span class="muted">${esc(item.detail)}</span></div>
    <div class="stackv"><button class="primary" data-choice="have">Je l'ai</button><button class="secondary" data-choice="want">Je le veux</button></div>`,
  close => { document.querySelectorAll('#sheet [data-choice]').forEach(button => { button.onclick = () => close(button.dataset.choice) }) })
  if (!choice) return
  await saveBook({ ...blankBook(), type: 'objet', title: item.title, notes: item.detail, year: item.year, cover: photo, read: choice === 'have', rubrique: set.id, ref })
  if (photo) keepCover(photo)
  toast(choice === 'have' ? 'Ajouté à votre collection' : 'Ajouté à « Je le veux »')
}

/** Cherche une collection dans les catalogues, ou en crée une vide. */
async function addCollection() {
  const picked = await openSheet($('#sheet'), `${bar('Ajouter une collection')}
    <div class="finder"><input type="search" id="find-text" placeholder="LEGO Star Wars, Funko Pop…" aria-label="Chercher une collection" autocomplete="off" enterkeyhint="search"><button type="button" class="secondary" id="find-go">Chercher</button></div>
    <div class="chips">${['Funko Pop', 'Pop Mart Labubu', 'Monchhichi', 'LEGO', 'Kenner', 'ReAction', 'Mattel'].map(text => `<button type="button" class="chip" data-try="${text}">${text}</button>`).join('')}</div>
    <div id="found" role="status"></div>
    <div class="stackv"><button type="button" class="secondary" data-empty>Créer une collection vide</button></div>`,
  close => {
    const field = $('#find-text')
    const box = $('#found')
    let run = 0
    const attempt = async (load, show) => {
      const current = ++run
      box.innerHTML = '<p class="muted">Recherche… Cela peut prendre quelques secondes.</p>'
      try {
        const answer = await load()
        if (current === run && box.isConnected) await show(answer, () => current === run && box.isConnected)
      } catch (error) {
        console.warn(error)
        if (current === run) box.innerHTML = "<p>La recherche n'a pas répondu. Vérifiez la connexion et réessayez.</p>"
      }
    }
    const list = async (found, alive) => {
      const draw = photos => { box.innerHTML = found.map((set, index) => `<button type="button" class="hit" data-index="${index}">${photos[set.file] ? `<img class="figure" src="${esc(photos[set.file])}" alt="" loading="lazy">` : '<span class="noimg"></span>'}<span><b>${esc(set.name)}</b>
        <span>${esc([set.count > 0 && plural(set.count, 'objet'), set.hits.length && `dont ${set.hits.slice(0, 2).join(', ')}${set.hits.length > 2 ? '…' : ''}`].filter(Boolean).join(' · '))}</span></span></button>`).join('') }
      draw({})
      box.onclick = event => {
        const set = found[event.target.closest('button')?.dataset.index]
        if (set) close(set)
      }
      const photos = {}
      for (const source of new Set(found.map(set => set.source))) Object.assign(photos, await pictures(source, found.filter(set => set.source === source).map(set => set.file)).catch(() => ({})))
      if (alive()) { const top = box.scrollTop; draw(photos); box.scrollTop = top }
    }
    const go = () => {
      const text = field.value.trim()
      if (text.length < 2) return
      field.blur()
      attempt(() => searchCollections(text), ({ lines, hint, found, onlyMart }, alive) => {
        if (lines) {
          box.innerHTML = `<p class="muted">${hint ?? 'Choisissez une gamme, ou tapez une licence ou un personnage après « Funko Pop ».'}</p>${lines.map((line, index) => `<button type="button" data-index="${index}"><b>${esc(line)}</b></button>`).join('')}`
          box.onclick = event => {
            const line = lines[event.target.closest('button')?.dataset.index]
            if (line) attempt(() => lineCollections(line), list)
          }
        } else if (found.length) return list(found, alive)
        else box.innerHTML = `<p>Aucune collection trouvée. ${onlyMart ? 'Pour Pop Mart, seul l\'univers Labubu (The Monsters) est disponible.' : 'Essayez le titre en anglais.'} Vous pouvez aussi créer une collection vide et y ajouter vos objets avec une photo.</p>`
      })
    }
    $('#find-go').onclick = go
    field.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); go() } }
    document.querySelectorAll('#sheet [data-try]').forEach(chip => { chip.onclick = () => { field.value = chip.dataset.try; go() } })
    $('#sheet [data-empty]').onclick = () => close('empty')
  })
  if (!picked) return
  if (picked === 'empty') {
    const id = await editRubrique(null, 'objet')
    if (id) actions.collection(id)
    return
  }
  toast('Ajout de la collection…')
  const catalog = await completeCatalog(picked.catalog).catch(() => picked.catalog)
  const same = rubriquesFor('objet').find(r => r.catalog?.source === catalog.source && (catalog.series ? fold(r.catalog.series) === fold(catalog.series) : r.catalog.pages.join() === catalog.pages.join()))
  const rubrique = same ?? { id: newId(), name: picked.name, color: 'teal', order: Math.max(-1, ...rubriques.map(r => r.order)) + 1, scope: 'objet', catalog }
  if (!same) {
    await commit({ rubriques: [rubrique] })
    rubriques = [...rubriques, rubrique]
  }
  tab = lastTab = 'collections'
  actions.collection(rubrique.id)
  toast(same ? 'Vous avez déjà cette collection' : 'Collection ajoutée')
}

const needsInstall = () => /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone

const rubriquesBox = (title, scope, one) => `<h2>${title}</h2>
    <div class="box">${rubriquesFor(scope).map(r => `<button class="line" data-act="edit-rubrique" data-id="${esc(r.id)}"><span class="rub" style="--c:var(--${r.color})">${esc(r.name)}</span><span class="muted">${plural(books.filter(b => typeOf(b) === scope && b.rubrique === r.id).length, one)}</span></button>`).join('')}
      <button class="line" data-act="new-rubrique" data-id="${scope}">Nouvelle rubrique</button></div>`

const views = {
  library() {
    const open = openSeries && collections().find(c => c.key === openSeries)
    if (open) { setTimeout(() => findMissing(open), 300); return seriesPage(open) }
    openSeries = ''
    const filtering = filters.read || filters.loan || filters.author
    return `${needsInstall() ? `<p class="notice"><b>Installez d'abord l'app :</b> dans Safari, touchez Partager puis « Sur l'écran d'accueil », et ouvrez-la depuis sa nouvelle icône. Les livres ajoutés ici, dans Safari, ne s'y retrouveront pas.</p>` : ''}
    <div class="top">${accountButton()}<h1>Mes livres</h1>
      ${layoutButton()}
      <button class="icon" data-act="add" aria-label="Ajouter un livre à la main">${icon('plus')}</button>
      <button class="icon ${filtering ? 'on' : ''}" data-act="filters" aria-label="Filtrer et trier">${icon('filter')}</button></div>
    ${searchBox('Titre, auteur, série, éditeur…')}
    ${rubriqueChips('', filters.rubrique)}
    <div id="results">${results()}</div>`
  },

  collections() {
    const all = objets()
    const sets = rubriquesFor('objet')
    if (openCollection && (openCollection === 'none' ? all.some(o => !rubriqueOf(o)) : sets.some(r => r.id === openCollection))) return collectionPage(openCollection)
    openCollection = ''
    const top = `<div class="top">${accountButton()}<h1>Collections</h1>${layoutButton()}</div>`
    const chips = rubriqueChips('objet', '')
    if (!all.length && !sets.length) return `${top}${chips}<div class="empty"><b>Aucune collection</b><p>Figurines, vinyles, cartes, jeux… Cherchez une collection LEGO, Funko Pop, Labubu, Monchhichi, Kenner, ReAction ou Mattel, ou créez la vôtre avec vos photos.</p><button class="primary" data-act="add-collection">Ajouter une collection</button></div>`
    return `${top}${searchBox('Nom, rubrique, notes…')}${chips}<div class="stackv add-set"><button class="secondary" data-act="add-collection">Ajouter une collection</button></div><div id="results">${objectResults()}</div>`
  },

  films: () => { setTimeout(refreshFilms, 300); return mediaView('Mes films', 'film') },
  tv: () => { setTimeout(refreshShows, 300); return mediaView('Mes séries TV', 'tv') },

  backup() {
    const last = localStorage.getItem('sauvegarde')
    return `<div class="top"><button class="back" data-act="back">‹ Retour</button></div><h1>Compte</h1>
    <div id="account">${accountBox()}</div>
    <h2>Notifications</h2>
    ${notificationsBox()}
    ${rubriquesBox('Rubriques des livres', '', 'livre')}
    ${rubriquesBox('Rubriques des films', 'film', 'film')}
    ${rubriquesBox('Rubriques des séries TV', 'tv', 'série')}
    ${rubriquesBox('Rubriques des collections', 'objet', 'objet')}
    <h2>Fichier de sauvegarde</h2>
    <p>${user ? 'En plus du compte, vous pouvez garder une copie dans un fichier.' : "Sans compte, vos livres sont uniquement sur ce téléphone. Gardez une copie dans l'app Fichiers ou par e-mail."}</p>
    <div class="stackv"><button class="primary" data-act="export" ${books.length ? '' : 'disabled'}>Sauvegarder ma bibliothèque (${books.length})</button>
    <label class="filebtn">Restaurer une sauvegarde<input type="file" id="import" accept=".json,application/json"></label>
    ${stats()}
    <p class="muted">Dernière sauvegarde : ${last ? longDate(last) : 'jamais'}</p>
    <p class="muted">Version ${VERSION} de l'app</p></div>`
  },
}

// ---------- Films et séries : où on en est ----------

const FILM_GROUPS = [['soon', 'Bientôt au cinéma', (a, b) => compare(a.release, b.release)], ['todo', 'À voir', (a, b) => b.added - a.added], ['seen', 'Vus', (a, b) => compare(b.seenDate, a.seenDate) || b.added - a.added]]
const TV_GROUPS = [
  ['watching', 'À regarder', (a, b) => b.lastSeen - a.lastSeen],
  ['todo', 'À commencer', (a, b) => b.added - a.added],
  ['uptodate', 'À jour', (a, b) => compare(a.upcoming || '9999', b.upcoming || '9999')],
  ['done', 'Terminées', (a, b) => b.lastSeen - a.lastSeen],
]
const filmState = film => film.read ? 'seen' : film.release > today() ? 'soon' : 'todo'
/** watching : commencée, des épisodes restent ; uptodate : tout est vu mais la série continue. */
function tvState(item) {
  if (!item.tvmaze) return item.read ? 'done' : 'todo'
  if (item.nextKey) return item.seen.length ? 'watching' : 'todo'
  return item.ended && item.aired ? 'done' : 'uptodate'
}
const meter = (n, total) => `<span class="progress" role="img" aria-label="${n} sur ${total}"><i style="width:${total ? Math.round(100 * Math.min(n, total) / total) : 0}%"></i></span>`
const dayMonth = iso => new Date(iso + 'T12:00').toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'long' })
const tvNews = item => item.upcoming ? `${item.upcomingLabel ? `${item.upcomingLabel} le ` : 'Prochain épisode le '}${dayMonth(item.upcoming)}`
  : item.ended ? 'Série terminée' : "En attente d'une nouvelle saison"
function tvLines(item) {
  if (!item.tvmaze) return seriesLine(item) ? `<span>${esc(seriesLine(item))}</span>` : ''
  const state = tvState(item)
  const count = `<span class="muted">${item.seen.length} / ${plural(item.aired, 'épisode')} vu${item.seen.length > 1 ? 's' : ''}</span>`
  if (state === 'watching' || state === 'todo') return `<span>${esc(item.nextLabel)}</span>${meter(item.seen.length, item.aired)}${count}`
  if (state === 'uptodate') return `<span class="done">${esc(tvNews(item))}</span>${count}`
  return `<span class="muted">${plural(item.seen.length, 'épisode')} vu${item.seen.length > 1 ? 's' : ''}</span>`
}
const tvRow = item => {
  const next = item.tvmaze && item.nextKey
  return `<div class="row swipe tv" data-id="${esc(item.id)}">
  <div class="behind" aria-hidden="true"><span class="mark">${next ? 'Épisode vu' : item.tvmaze ? '' : item.read ? 'Non vu' : 'Vu'}</span></div>
  <div class="slide"><button class="open" data-act="book" data-id="${esc(item.id)}">${cover(item)}<span class="text">
    <b>${esc(item.title)}</b>${tvLines(item)}
  </span></button>${next ? `<button class="tick" data-act="next-ep" data-id="${esc(item.id)}" aria-label="Marquer ${esc(item.nextLabel.split(' · ')[0])} comme vu">${icon('check')}</button>` : ''}</div>
</div>`
}

// TVmaze : copie des séries ouvertes pendant cette session.
const shows = new Map()
async function getShow(id, fresh = false) {
  if (fresh || !shows.has(id)) shows.set(id, await loadShow(id))
  return shows.get(id)
}
/** Résumé enregistré avec la série, pour afficher la liste sans Internet. */
function summarize(item, show) {
  const now = today()
  const aired = show.episodes.filter(e => e.airdate && e.airdate <= now)
  const seen = new Set(item.seen)
  const next = aired.find(e => !seen.has(e.key))
  const coming = show.episodes.find(e => e.airdate > now)
  return { ...item, aired: aired.length, ended: show.ended,
    nextKey: next?.key ?? '', nextLabel: next ? `${code(next)}${next.name ? ` · ${next.name}` : ''}` : '',
    upcoming: coming?.airdate ?? '', upcomingLabel: coming ? code(coming) : '', read: Boolean(show.ended && aired.length && !next) }
}
const SUMMARY = ['aired', 'ended', 'nextKey', 'nextLabel', 'upcoming', 'upcomingLabel', 'read']
const changedSummary = (a, b) => SUMMARY.some(key => a[key] !== b[key])

/** Coche (ou décoche) des épisodes, puis enregistre. */
async function setEpisodes(item, keys, on) {
  const show = await getShow(item.tvmaze)
  const seen = new Set(item.seen)
  for (const key of keys) on ? seen.add(key) : seen.delete(key)
  const order = new Map(show.episodes.map((e, i) => [e.key, i]))
  const updated = summarize({ ...item, seen: [...seen].sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9)), lastSeen: on ? Date.now() : item.lastSeen }, show)
  await saveBook(updated)
  return updated
}
async function markNext(item) {
  try {
    const show = await getShow(item.tvmaze)
    const fresh = summarize(item, show)
    if (!fresh.nextKey) { await saveBook(fresh); return toast('Vous êtes à jour sur cette série.') }
    const label = fresh.nextLabel.split(' · ')[0]
    await setEpisodes(fresh, [fresh.nextKey], true)
    toast(`${label} vu`)
  } catch (error) {
    console.warn(error)
    toast("Les épisodes n'ont pas pu être chargés. Vérifiez la connexion.")
  }
}

// Mise à jour des séries (nouveaux épisodes, dates) une fois par ouverture de l'app.
const refreshed = new Set()
let refreshing = false
async function refreshShows() {
  if (refreshing || !navigator.onLine) return
  refreshing = true
  let changed = false
  try {
    for (const item of books.filter(b => b.type === 'tv' && !refreshed.has(b.id))) {
      refreshed.add(item.id)
      try {
        let current = item
        if (!current.tvmaze) {
          // Série ajoutée avant le suivi des épisodes : on la relie si le titre correspond exactement.
          const match = (await searchShows(current.title)).find(s => fold(s.title) === fold(current.title))
          if (!match) continue
          current = { ...current, tvmaze: match.tvmaze, cover: current.cover || match.cover, authors: current.authors || match.authors, year: current.year || match.year }
        }
        const updated = summarize(current, await getShow(current.tvmaze, true))
        if (updated.tvmaze !== item.tvmaze || updated.cover !== item.cover || changedSummary(updated, item)) {
          await commit({ books: [updated] })
          books[books.findIndex(b => b.id === item.id)] = updated
          changed = true
        }
      } catch (error) { console.warn(error) }
    }
  } finally { refreshing = false }
  if (changed && tab === 'tv' && !$('#search')?.value && document.activeElement?.id !== 'search') $('#results').innerHTML = results()
}

// Dates de sortie des films « À voir », une fois par ouverture de l'app.
async function refreshFilms() {
  if (refreshing || !navigator.onLine) return
  refreshing = true
  let changed = false
  try {
    // Films à voir (date de sortie) et films sans affiche.
    for (const film of books.filter(b => b.type === 'film' && (!b.read || !b.cover) && !refreshed.has(b.id))) {
      refreshed.add(film.id)
      try {
        const wikidata = film.wikidata || await filmId(film.title, film.year)
        if (!wikidata) continue
        const release = film.read ? film.release : await releaseDate(wikidata)
        const cover = film.cover || (await postersFor([wikidata]))[wikidata] || ''
        if (wikidata === film.wikidata && release === film.release && cover === film.cover) continue
        const updated = { ...film, wikidata, release, cover }
        if (cover !== film.cover) keepCover(cover)
        await commit({ books: [updated] })
        books[books.findIndex(b => b.id === film.id)] = updated
        changed = true
      } catch (error) { console.warn(error) }
    }
  } finally { refreshing = false }
  if (changed && tab === 'films' && document.activeElement?.id !== 'search') $('#results').innerHTML = results()
}

// ---------- Notifications ----------

const VAPID_PUBLIC_KEY = 'BCqki92p3nj4_XLQYcuykAiGIC-l61Y1_Tcm7tWsZfueBQZq2Sk3Io-J87myKqVrf9043CbcHnCsXJv_GhTvd7o'
const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
const pushOn = () => localStorage.getItem('notifications') === '1' && Notification.permission === 'granted'
function notificationsBox() {
  let text, button = ''
  if (!canPush()) text = needsInstall()
    ? "Installez d'abord l'app sur l'écran d'accueil (Partager, puis « Sur l'écran d'accueil »), puis ouvrez-la depuis son icône."
    : "Cet appareil ne peut pas recevoir de notifications. Sur iPhone, il faut iOS 16.4 ou plus récent et l'app installée sur l'écran d'accueil."
  else if (!user) text = 'Connectez-vous à votre compte (en haut) pour être prévenu des nouveaux épisodes et des sorties au cinéma.'
  else if (Notification.permission === 'denied') text = "Les notifications sont refusées pour Ma Biblio. Autorisez-les dans Réglages > Notifications > Ma Biblio, puis revenez ici."
  else if (pushOn()) { text = "Activées sur cet appareil. Chaque matin, vous êtes prévenu d'un nouvel épisode d'une série commencée, ou d'un film de votre liste « À voir » qui sort au cinéma."; button = '<button class="line danger" data-act="push-off">Désactiver les notifications</button>' }
  else { text = "Soyez prévenu d'un nouvel épisode d'une série commencée, ou d'un film de votre liste « À voir » qui sort au cinéma."; button = '<button class="line" data-act="push-on">Activer les notifications</button>' }
  return `<div class="box"><p class="notes">${text}</p>${button}</div>`
}
const base64Key = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
async function pushOnAction() {
  try {
    if (await Notification.requestPermission() !== 'granted') return render()
    const registration = await navigator.serviceWorker.ready
    const subscription = await registration.pushManager.getSubscription()
      ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64Key(VAPID_PUBLIC_KEY) })
    await cloud.savePush(user.uid, subscription)
    localStorage.setItem('notifications', '1')
    toast('Notifications activées')
  } catch (error) {
    console.warn(error)
    toast("Les notifications n'ont pas pu être activées. Vérifiez la connexion et réessayez.")
  }
  render()
}
async function pushOffAction(quiet = false) {
  try {
    const subscription = await (await navigator.serviceWorker.ready).pushManager.getSubscription()
    if (subscription) {
      if (user) await cloud.removePush(user.uid, subscription.endpoint).catch(console.warn)
      await subscription.unsubscribe()
    }
  } catch (error) { console.warn(error) }
  localStorage.removeItem('notifications')
  if (!quiet) { toast('Notifications désactivées'); render() }
}

function stats() {
  const films = books.filter(b => b.type === 'film' && b.read).length
  const tvs = books.filter(b => b.type === 'tv')
  const episodes = tvs.reduce((n, b) => n + b.seen.length, 0)
  return films || episodes ? `<p class="muted">Vous avez vu ${plural(films, 'film')} et ${plural(episodes, 'épisode')} de ${plural(tvs.filter(b => b.seen.length || b.read).length, 'série')}.</p>` : ''
}

function results() {
  if (tab === 'collections') return openCollection ? collectionResults(openCollection) : objectResults()
  const type = TYPES[tab] ?? ''
  if (!books.some(b => typeOf(b) === type)) return type
    ? `<div class="empty"><b>Aucun${type === 'tv' ? 'e série' : ' film'} pour l'instant</b><p>Touchez + en haut pour chercher ${type === 'tv' ? 'une série par son titre' : 'un film par son titre'}. L'affiche est ajoutée quand elle est trouvée.</p><button class="primary" data-act="add">Ajouter ${type === 'tv' ? 'une série' : 'un film'}</button></div>`
    : '<div class="empty"><b>Votre bibliothèque est vide</b><p>Scannez le code-barres au dos d\'un livre pour l\'ajouter.</p><button class="primary" data-act="scan">Scanner un livre</button></div>'
  const found = visibleBooks()
  const filtering = search || (tab === 'library' && Object.values(filters).some(Boolean)) || chosen[type]
  if (!found.length) return '<div class="empty"><b>Aucun résultat</b><p>Rien ne correspond à cette recherche ou à ces filtres.</p><button class="secondary" data-act="clear">Tout afficher</button></div>'
  const head = `<div class="count"><span>${plural(found.length, WORDS[type].one)}</span>${filtering ? '<button class="filebtn" data-act="clear">Tout afficher</button>' : ''}</div>`
  const list = items => layout === 'mosaique' ? `<div class="mosaic">${items.map(tile).join('')}</div>` : items.map(type === 'tv' ? tvRow : b => row(b)).join('')
  if (!type) return head + (search ? list(found) : bookList(found))
  const groups = type === 'tv' ? TV_GROUPS : FILM_GROUPS
  return head + groups.map(([key, title, order]) => {
    const own = found.filter(b => (type === 'tv' ? tvState(b) : filmState(b)) === key)
    if (order) own.sort(order)
    return own.length ? `<section><h2>${title} <span class="muted">${own.length}</span></h2>${list(own)}</section>` : ''
  }).join('')
}

function render() {
  const chipsScroll = $('.chips')?.scrollLeft ?? 0
  $('#view').innerHTML = views[tab]()
  if ($('.chips')) $('.chips').scrollLeft = chipsScroll
  document.querySelectorAll('[data-tab]').forEach(button => {
    if (button.dataset.tab === (tab === 'backup' ? lastTab : tab)) button.setAttribute('aria-current', 'page')
    else button.removeAttribute('aria-current')
  })
}

let toastTimer
function toast(message) {
  const box = $('#toast')
  // Un dialogue ouvert recouvre la page : le message doit être dedans pour rester visible.
  ;([...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body).append(box)
  box.textContent = message
  box.classList.add('on')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => box.classList.remove('on'), 2800)
}

// ---------- Panneaux ----------

/** Ouvre un panneau et renvoie la valeur passée à close(), ou undefined s'il est annulé. */
function openSheet(dialog, html, setup) {
  return new Promise(resolve => {
    const rescueToast = () => { if (dialog.contains($('#toast'))) document.body.append($('#toast')) }
    rescueToast()
    dialog.innerHTML = html
    dialog.unsaved = false
    dialog.oninput = event => { if (event.target.form && event.target.type !== 'search') dialog.unsaved = true }
    let finished = false
    const close = result => {
      if (finished) return
      finished = true
      if (dialog.open) dialog.close()
      rescueToast()
      dialog.innerHTML = ''
      resolve(result)
    }
    // L'événement « close » arrive en retard : on l'ignore si un autre panneau s'est ouvert entre-temps.
    dialog.onclose = () => { if (!dialog.open) close() }
    dialog.onclick = event => { if (event.target.closest('[data-close]')) close() }
    setup?.(close)
    dialog.showModal()
    dialog.scrollTop = 0
  })
}

const bar = (title, action) => `<div class="bar"><button type="button" data-close>Annuler</button><strong>${esc(title)}</strong>${action ? `<button>${esc(action)}</button>` : '<span></span>'}</div>`

const ask = (title, text, action, danger = true) => openSheet($('#top-sheet'), `<div class="stackv"><h2 style="margin:0">${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}
  <button class="primary" ${danger ? 'style="background:var(--danger);color:var(--bg)"' : ''} data-ok>${esc(action)}</button><button class="secondary" data-close>Annuler</button></div>`,
  close => { $('#top-sheet [data-ok]').onclick = () => close(true) })

const option = (value, label, current) => `<option value="${esc(value)}" ${value === current ? 'selected' : ''}>${esc(label)}</option>`

const blankBook = () => ({ id: newId(), title: '', authors: '', series: '', volume: '', publisher: '', year: '', isbn: '', notes: '',
  cover: '', read: false, rubrique: '', borrower: '', loanDate: '', type: '', added: Date.now(), seriesTotal: '', ref: '',
  // Films : date de visionnage. Séries : épisodes vus et résumé tiré de TVmaze.
  seenDate: '', wikidata: '', release: '', tvmaze: '', seen: [], aired: 0, nextKey: '', nextLabel: '', upcoming: '', upcomingLabel: '', ended: false, lastSeen: 0 })

function bookForm(book, { isNew, message, coverTask } = {}) {
  let coverUrl = book.cover
  const input = (name, label, extra = '') => `<label>${label}<input name="${name}" value="${esc(book[name])}" autocomplete="off" ${extra}></label>`
  return openSheet($('#sheet'), `<form>${bar(isNew ? 'Nouveau livre' : 'Modifier', isNew ? 'Ajouter' : 'Enregistrer')}
    ${message ? `<p class="notice">${esc(message)}</p>` : ''}
    <p class="notice" id="series-info" hidden></p>
    ${isNew ? `<div class="finder"><input type="search" id="find-text" placeholder="Titre, série ou auteur" aria-label="Chercher un livre par titre, série ou auteur" autocomplete="off" enterkeyhint="search"><button type="button" class="secondary" id="find-go">Chercher</button></div><div id="found" role="status"></div>` : ''}
    <div class="fields"><div class="cover-edit"><span id="cover-preview" style="--w:76px"></span><label class="filebtn"><span></span><input type="file" accept="image/*" id="cover-file"></label></div>
    ${input('title', 'Titre', 'required')}
    <button type="button" class="translate" id="to-french" hidden>Ajouter le titre français</button>
    ${input('authors', 'Auteurs, séparés par une virgule')}
    <label>Rubrique<select name="rubrique">${option('', 'Sans rubrique', book.rubrique)}${rubriquesFor('').map(r => option(r.id, r.name, book.rubrique)).join('')}${option('new', 'Nouvelle rubrique…', '')}</select></label>
    <label class="toggle">J'ai lu ce livre<input type="checkbox" name="read" ${book.read ? 'checked' : ''}></label>
    ${input('series', 'Série')}
    <div class="two">${input('volume', 'Tome', 'inputmode="numeric"')}${input('year', 'Année', 'inputmode="numeric"')}</div>
    ${input('publisher', 'Éditeur')}${input('isbn', 'ISBN')}
    <label>Notes<textarea name="notes" rows="3">${esc(book.notes)}</textarea></label></div></form>`,
  close => {
    const form = $('#sheet form')
    const preview = () => {
      const color = rubriques.find(r => r.id === form.rubrique.value)?.color ?? 'gray'
      $('#cover-preview').innerHTML = cover({ title: form.elements.title.value, cover: coverUrl }, color)
      $('.filebtn span', form).textContent = coverUrl ? 'Changer la couverture' : 'Ajouter une couverture'
    }
    preview()
    form.rubrique.onchange = form.elements.title.onchange = preview
    const showSeries = () => {
      const text = seriesInfo(form.elements.series.value, book.id)
      $('#series-info').textContent = text
      $('#series-info').hidden = !text
    }
    showSeries()
    form.elements.series.oninput = showSeries
    // Titre japonais tapé ou déjà enregistré : sa traduction se met devant, l'original entre parenthèses.
    const translateButton = $('#to-french')
    const showTranslate = () => { translateButton.hidden = !needsFrench(form.elements.title.value) }
    showTranslate()
    form.elements.title.oninput = showTranslate
    translateButton.onclick = async () => {
      const original = form.elements.title.value
      translateButton.disabled = true
      translateButton.textContent = 'Traduction…'
      const result = await withFrench(original)
      translateButton.disabled = false
      translateButton.textContent = 'Ajouter le titre français'
      if (!form.isConnected || form.elements.title.value !== original) return
      if (result === original) return toast("La traduction n'a pas pu être trouvée. Vérifiez votre connexion.")
      form.elements.title.value = result
      showTranslate()
      preview()
    }
    $('#cover-file').onchange = async event => {
      try { coverUrl = await shrinkImage(event.target.files[0]); preview() } catch { toast("Cette image n'a pas pu être lue.") }
    }
    // La couverture arrive après la fiche, sans remplacer une image choisie entre-temps.
    let coverChosen = false
    coverTask?.then(url => { if (url && !coverChosen && !coverUrl && form.isConnected) { coverUrl = url; preview() } })
    if (isNew) setupFinder(form, url => { coverChosen = true; coverUrl = url; preview() })
    form.onsubmit = event => {
      event.preventDefault()
      const result = { ...book, cover: coverUrl, read: form.read.checked }
      for (const name of ['title', 'authors', 'series', 'volume', 'year', 'publisher', 'isbn', 'notes', 'rubrique']) result[name] = form.elements[name].value.trim()
      if (!result.title) return toast('Donnez un titre au livre.')
      result.isbn = normalizeISBN(result.isbn) ?? result.isbn
      close(result)
    }
  })
}

/** Recherche par titre dans la fiche : utile quand l'ISBN de l'exemplaire n'est pas au catalogue. */
function setupFinder(form, setCover) {
  const box = $('#found')
  const input = $('#find-text')
  let run = 0
  const go = async () => {
    const text = input.value.trim()
    if (text.length < 2) return
    const current = ++run
    input.blur()
    box.innerHTML = '<p class="muted">Recherche…</p>'
    let found
    try { found = await searchBooks(text) } catch (error) {
      console.warn(error)
      if (current === run) box.innerHTML = "<p>Le catalogue n'a pas répondu. Réessayez dans un instant.</p>"
      return
    }
    if (current !== run) return
    box.innerHTML = found.length ? found.map((info, index) => `<button type="button" data-index="${index}"><b>${esc(info.title)}</b>
      <span>${esc([seriesLine(info), info.publisher, info.year].filter(Boolean).join(' · '))}</span></button>`).join('')
      : "<p>Aucun livre trouvé. Essayez avec moins de mots, ou remplissez la fiche à la main.</p>"
    box.onclick = async event => {
      const info = found[event.target.closest('button')?.dataset.index]
      if (!info) return
      const choice = ++run
      for (const key of ['title', 'series', 'volume', 'publisher', 'year']) form.elements[key].value = info[key]
      form.elements.series.oninput()
      form.elements.title.oninput()
      form.elements.authors.value = info.authors.join(', ')
      if (rubriques.some(r => r.id === info.kind)) form.rubrique.value = info.kind
      // L'ISBN scanné est celui de l'exemplaire : on le garde.
      form.elements.isbn.value ||= info.isbn
      box.innerHTML = ''
      setCover('')
      const url = await findCover(info.isbn, info.ark)
      if (choice === run && form.isConnected) setCover(url)
    }
  }
  $('#find-go').onclick = go
  input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); go() } }
}

/** Fiche d'un film ou d'une série TV, avec recherche par titre. */
function mediaForm(item, { isNew } = {}) {
  const tv = item.type === 'tv'
  let coverUrl = item.cover
  let link = item.tvmaze
  let wikidata = item.wikidata
  let ended = item.ended
  const input = (name, label, extra = '') => `<label>${label}<input name="${name}" value="${esc(item[name])}" autocomplete="off" ${extra}></label>`
  return openSheet($('#sheet'), `<form>${bar(isNew ? (tv ? 'Nouvelle série' : 'Nouveau film') : 'Modifier', isNew ? 'Ajouter' : 'Enregistrer')}
    ${isNew ? `<div class="finder"><input type="search" id="find-text" placeholder="Titre ${tv ? 'de la série' : 'du film'}" aria-label="Chercher par titre" autocomplete="off" enterkeyhint="search"><button type="button" class="secondary" id="find-go">Chercher</button></div><div id="found" role="status"></div>` : ''}
    <div class="fields"><div class="cover-edit"><span id="cover-preview" style="--w:76px"></span><label class="filebtn"><span></span><input type="file" accept="image/*" id="cover-file"></label></div>
    ${input('title', 'Titre', 'required')}
    ${input('authors', tv ? 'Chaîne' : 'Réalisateur')}
    <label>Rubrique<select name="rubrique">${option('', 'Sans rubrique', item.rubrique)}${rubriquesFor(item.type).map(r => option(r.id, r.name, item.rubrique)).join('')}${option('new', 'Nouvelle rubrique…', '')}</select></label>
    ${tv ? `<p class="muted" id="tv-hint">${link ? 'Vous cocherez les épisodes vus sur la fiche de la série.' : 'Choisissez la série dans la recherche pour suivre ses épisodes.'}</p>`
      : `<label class="toggle">J'ai vu ce film<input type="checkbox" name="read" ${item.read ? 'checked' : ''}></label>`}
    ${input('year', 'Année', 'inputmode="numeric"')}
    <label>Notes<textarea name="notes" rows="3">${esc(item.notes)}</textarea></label></div></form>`,
  close => {
    const form = $('#sheet form')
    const preview = () => {
      $('#cover-preview').innerHTML = cover({ title: form.elements.title.value, cover: coverUrl }, tv ? 'purple' : 'blue')
      $('.filebtn span', form).textContent = coverUrl ? "Changer l'affiche" : 'Ajouter une affiche'
    }
    preview()
    form.elements.title.onchange = preview
    $('#cover-file').onchange = async event => {
      try { coverUrl = await shrinkImage(event.target.files[0]); preview() } catch { toast("Cette image n'a pas pu être lue.") }
    }
    if (isNew) {
      const box = $('#found')
      const field = $('#find-text')
      let run = 0
      const go = async () => {
        const text = field.value.trim()
        if (text.length < 2) return
        const current = ++run
        field.blur()
        box.innerHTML = '<p class="muted">Recherche…</p>'
        let found
        try { found = await (tv ? searchShows(text) : searchMedia(text, 'film')) } catch (error) {
          console.warn(error)
          if (current === run) box.innerHTML = "<p>La recherche n'a pas répondu. Vérifiez la connexion et réessayez.</p>"
          return
        }
        if (current !== run) return
        const owned = new Set(books.filter(b => b.tvmaze).map(b => b.tvmaze))
        box.innerHTML = found.length ? found.map((info, index) => `<button type="button" data-index="${index}" class="hit">${info.cover ? `<img src="${esc(info.cover)}" alt="" loading="lazy">` : '<span class="noimg"></span>'}<span><b>${esc(info.title)}</b>
          <span>${esc([info.year, tv ? info.authors : info.authors.join(', '), owned.has(info.tvmaze) && 'déjà dans vos séries'].filter(Boolean).join(' · '))}</span></span></button>`).join('')
          : `<p>Aucun${tv ? 'e série trouvée' : ' film trouvé'}. Vérifiez l'orthographe, ou remplissez la fiche à la main.</p>`
        box.onclick = async event => {
          const info = found[event.target.closest('button')?.dataset.index]
          if (!info) return
          const choice = ++run
          form.elements.title.value = info.title
          form.elements.year.value = info.year
          form.elements.authors.value = tv ? info.authors : info.authors.join(', ')
          if (!tv) wikidata = info.wikidata ?? ''
          if (tv) { link = info.tvmaze; ended = info.ended; $('#tv-hint').textContent = 'Vous cocherez les épisodes vus sur la fiche de la série.' }
          box.innerHTML = ''
          coverUrl = info.cover
          preview()
          if (!tv && !info.cover) {
            const url = await findPoster(info, 'film')
            if (url && choice === run && form.isConnected && !coverUrl) { coverUrl = url; preview() }
          }
        }
      }
      $('#find-go').onclick = go
      field.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); go() } }
    }
    form.onsubmit = event => {
      event.preventDefault()
      const result = { ...item, cover: coverUrl, tvmaze: link, ended, wikidata, release: wikidata === item.wikidata ? item.release : '' }
      if (!tv) {
        result.read = form.read.checked
        result.seenDate = result.read ? item.seenDate || today() : ''
      }
      for (const name of ['title', 'authors', 'year', 'notes']) result[name] = form.elements[name].value.trim()
      result.rubrique = form.rubrique.value
      if (!result.title) return toast(`Donnez un titre ${tv ? 'à la série' : 'au film'}.`)
      if (tv && link && books.some(b => b.id !== item.id && b.tvmaze === link)) return toast('Cette série est déjà dans vos séries.')
      close(result)
    }
  })
}

/** Fiche d'une série suivie : saisons et épisodes à cocher. */
async function showTv(id) {
  for (;;) {
    let item = books.find(b => b.id === id)
    if (!item) return
    let show = shows.get(item.tvmaze)
    const head = () => `<div class="hero">${cover(item)}<b>${esc(item.title)}</b><span class="muted">${esc([item.authors, item.year].filter(Boolean).join(' · '))}</span></div>
      <div class="box tv-head">${meter(item.seen.length, item.aired)}
        <p><b>${item.seen.length} / ${plural(item.aired, 'épisode')} vu${item.seen.length > 1 ? 's' : ''}</b></p>
        ${item.nextKey ? `<button class="primary" data-do="next">${icon('check')} ${esc(item.nextLabel.split(' · ')[0])} vu</button><p class="muted">À voir ensuite : ${esc(item.nextLabel)}</p>`
          : `<p class="done">${esc(item.aired ? (item.ended ? 'Vous avez tout vu.' : `Vous êtes à jour. ${tvNews(item)}.`) : tvNews(item))}</p>`}</div>`
    const seasons = () => {
      if (!show) return '<p class="muted">Chargement des épisodes…</p>'
      const now = today()
      const seen = new Set(item.seen)
      const bySeason = Map.groupBy ? Map.groupBy(show.episodes, e => e.season) : show.episodes.reduce((m, e) => m.set(e.season, [...(m.get(e.season) ?? []), e]), new Map())
      const current = show.episodes.find(e => e.key === item.nextKey)?.season
      return [...bySeason].map(([season, list]) => {
        const aired = list.filter(e => e.airdate && e.airdate <= now)
        const done = aired.filter(e => seen.has(e.key)).length
        return `<details class="season" ${season === current ? 'open' : ''}><summary><b>Saison ${season}</b><span class="muted">${done} / ${aired.length}${aired.length < list.length ? ` · ${list.length - aired.length} à venir` : ''}</span></summary>
          ${aired.length ? `<button class="filebtn" data-season="${season}">${done === aired.length ? 'Tout décocher' : 'Tout marquer comme vu'}</button>` : ''}
          ${list.map(e => {
            const future = !e.airdate || e.airdate > now
            return `<button class="ep ${seen.has(e.key) ? 'on' : ''}" data-ep="${e.key}" ${future ? 'disabled' : ''}><span class="check">${icon('check')}</span>
              <span class="text"><b>${e.number}. ${esc(e.name)}</b><span class="muted">${e.airdate ? (future ? `Le ${dayMonth(e.airdate)}` : longDate(e.airdate)) : 'Date inconnue'}</span></span></button>`
          }).join('')}</details>`
      }).join('') || '<p class="muted">Aucun épisode annoncé pour le moment.</p>'
    }
    const action = await openSheet($('#sheet'), `<div class="bar"><button data-close>Fermer</button><button data-do="edit">Modifier</button></div>
      <div id="tv-head">${head()}</div><h2>Épisodes</h2><div id="seasons">${seasons()}</div>
      ${item.notes ? `<div class="box"><p class="notes">${esc(item.notes)}</p></div>` : ''}
      <div class="box"><button class="line danger" data-do="delete">Supprimer cette série</button></div>`,
    close => {
      const sheet = $('#sheet')
      const redraw = () => {
        const open = [...sheet.querySelectorAll('details[open] [data-season]')].map(b => b.dataset.season)
        $('#tv-head').innerHTML = head()
        $('#seasons').innerHTML = seasons()
        for (const season of open) sheet.querySelector(`[data-season="${season}"]`)?.closest('details').setAttribute('open', '')
      }
      let busy = false
      const update = async (keys, on) => {
        if (busy) return
        busy = true
        try { item = await setEpisodes(item, keys, on) } catch (error) {
          console.warn(error)
          toast("L'enregistrement a échoué.")
        } finally { busy = false }
        redraw()
      }
      getShow(item.tvmaze, !refreshed.has(item.id)).then(async loaded => {
        refreshed.add(item.id)
        show = loaded
        const fresh = summarize(item, show)
        if (changedSummary(fresh, item)) { item = fresh; await saveBook(item) }
        if (sheet.open) redraw()
      }).catch(error => {
        console.warn(error)
        if (sheet.open) $('#seasons').innerHTML = "<p>Les épisodes n'ont pas pu être chargés. Vérifiez la connexion, puis rouvrez la série.</p>"
      })
      sheet.querySelectorAll('[data-do]:not([data-do=next])').forEach(button => { button.onclick = () => close(button.dataset.do) })
      sheet.onclick = async event => {
        if (event.target.closest('[data-close]')) return close()
        const next = event.target.closest('[data-do=next]')
        const ep = event.target.closest('[data-ep]')
        const season = event.target.closest('[data-season]')
        if (next && item.nextKey) {
          const label = item.nextLabel.split(' · ')[0]
          await update([item.nextKey], true)
          toast(`${label} vu`)
        } else if (ep && show) {
          const key = ep.dataset.ep
          const on = !item.seen.includes(key)
          let keys = [key]
          if (on) {
            // Comme dans les applis de suivi : on propose de cocher aussi les épisodes précédents.
            const now = today()
            const index = show.episodes.findIndex(e => e.key === key)
            const before = show.episodes.slice(0, index).filter(e => e.airdate && e.airdate <= now && !item.seen.includes(e.key))
            if (before.length && await ask(`Marquer aussi ${before.length > 1 ? `les ${before.length} épisodes précédents` : "l'épisode précédent"} comme vu${before.length > 1 ? 's' : ''} ?`, '', 'Oui, tout cocher', false))
              keys = [...before.map(e => e.key), key]
          }
          await update(keys, on)
        } else if (season && show) {
          const now = today()
          const aired = show.episodes.filter(e => String(e.season) === season.dataset.season && e.airdate && e.airdate <= now).map(e => e.key)
          await update(aired, !aired.every(key => item.seen.includes(key)))
        }
      }
    })
    if (action === 'edit') await editBook(books.find(b => b.id === id))
    else if (action === 'delete') { if (await removeBook(books.find(b => b.id === id))) return }
    else return
  }
}

async function shrinkImage(file) {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const scale = Math.min(1, 600 / image.naturalWidth)
    const canvas = Object.assign(document.createElement('canvas'), { width: image.naturalWidth * scale, height: image.naturalHeight * scale })
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.82)
  } finally { URL.revokeObjectURL(url) }
}

/** Fiche d'un objet de collection : photo, nom, collection, possédé ou voulu. */
function objetForm(item, { isNew } = {}) {
  let coverUrl = item.cover
  return openSheet($('#sheet'), `<form>${bar(isNew ? 'Nouvel objet' : 'Modifier', isNew ? 'Ajouter' : 'Enregistrer')}
    <div class="fields"><div class="cover-edit"><span id="cover-preview" style="--w:76px"></span><label class="filebtn"><span></span><input type="file" accept="image/*" id="cover-file"></label></div>
    <label>Nom<input name="title" value="${esc(item.title)}" required autocomplete="off"></label>
    <label>Rubrique<select name="rubrique">${option('', 'Sans rubrique', item.rubrique)}${rubriquesFor('objet').map(r => option(r.id, r.name, item.rubrique)).join('')}${option('new', 'Nouvelle rubrique…', '')}</select></label>
    <label class="toggle">Je l'ai déjà<input type="checkbox" name="read" ${item.read ? 'checked' : ''}></label>
    <p class="muted">Décoché, l'objet va dans « Je le veux ».</p>
    <label>Notes<textarea name="notes" rows="3">${esc(item.notes)}</textarea></label></div></form>`,
  close => {
    const form = $('#sheet form')
    const preview = () => {
      $('#cover-preview').innerHTML = cover({ title: form.elements.title.value, cover: coverUrl }, rubriques.find(r => r.id === form.rubrique.value)?.color ?? 'gray')
      $('.filebtn span', form).textContent = coverUrl ? 'Changer la photo' : 'Ajouter une photo'
    }
    preview()
    form.elements.title.onchange = form.rubrique.onchange = preview
    $('#cover-file').onchange = async event => {
      try { coverUrl = await shrinkImage(event.target.files[0]); preview() } catch { toast("Cette image n'a pas pu être lue.") }
    }
    form.onsubmit = event => {
      event.preventDefault()
      const title = form.elements.title.value.trim()
      if (!title) return toast("Donnez un nom à l'objet.")
      close({ ...item, title, notes: form.notes.value.trim(), read: form.read.checked, cover: coverUrl, rubrique: form.rubrique.value })
    }
  })
}

async function editBook(book, options = {}) {
  let result = await (book.type === 'objet' ? objetForm : book.type ? mediaForm : bookForm)(book, options)
  if (!result) return false
  // « Nouvelle rubrique… » choisi dans la fiche : on la crée d'abord.
  if (result.rubrique === 'new') result = { ...result, rubrique: await editRubrique(null, scopeOf(result.type)) || '' }
  await saveBook(result)
  if (options.isNew && result.series) {
    const count = sameSeries(result.series).length
    if (count > 1) toast(`Vous avez maintenant ${count} tomes de ${result.series}`)
  }
  if (result.cover !== book.cover) dropCover(book.cover)
  if (result.cover && (options.isNew || result.cover !== book.cover)) keepCover(result.cover)
  if (options.isNew && result.type === 'tv' && result.tvmaze) showTv(result.id)
  return true
}

async function showBook(id) {
  for (;;) {
    const book = books.find(b => b.id === id)
    if (!book) return
    const line = (label, value) => value ? `<div class="line"><span class="muted">${label}</span><span>${esc(value)}</span></div>` : ''
    const action = await openSheet($('#sheet'), `<div class="bar"><button data-close>Fermer</button><button data-do="edit">Modifier</button></div>
      <div class="hero">${cover(book)}<b>${esc(book.title)}</b>${seriesLine(book) ? `<span>${esc(seriesLine(book))}</span>` : ''}<span class="muted">${esc(book.authors)}</span>
        ${sameSeries(book.series).length > 1 ? `<button class="filebtn" data-do="series">${esc(plural(sameSeries(book.series).length, 'tome'))} de cette série : ${esc(volumesText(sameSeries(book.series)))}</button>` : ''}</div>
      <div class="box"><label class="toggle">${book.type === 'objet' ? "Je l'ai déjà" : `J'ai ${words(book).read} ${words(book).this}`}<input type="checkbox" ${book.read ? 'checked' : ''}></label>
      ${book.borrower ? `<div class="line"><span class="lent">Prêté à ${esc(book.borrower)}</span><span class="muted">depuis le ${longDate(book.loanDate)}</span></div><button class="line" data-do="return">Marquer comme rendu</button>`
        : `<button class="line" data-do="lend">Prêter ${words(book).this}</button>`}</div>
      ${book.type !== 'objet' ? `<div class="box">${line('Rubrique', rubriqueOf(book)?.name ?? 'Sans rubrique')}${line('Éditeur', book.publisher)}${line('Année', book.year)}${line('ISBN', book.isbn)}</div>` : ''}
      ${book.type === 'objet' ? `<div class="box">${line('Rubrique', rubriqueOf(book)?.name ?? 'Sans rubrique')}</div>` : ''}
      ${book.notes ? `<div class="box"><p class="notes">${esc(book.notes)}</p></div>` : ''}
      <div class="box"><button class="line danger" data-do="delete">Supprimer ${words(book).this}</button></div>`,
    close => {
      $('#sheet [type=checkbox]').onchange = event => saveBook({ ...books.find(b => b.id === id), read: event.target.checked })
      document.querySelectorAll('#sheet [data-do]').forEach(button => { button.onclick = () => close(button.dataset.do) })
    })
    const current = books.find(b => b.id === id)
    if (action === 'edit') await editBook(current)
    else if (action === 'series') {
      openSeries = fold(current.series).trim()
      tab = lastTab = 'library'
      search = ''
      render()
      scrollTo(0, 0)
      return
    }
    else if (action === 'lend') await lend(current)
    else if (action === 'return') await giveBack(current)
    else if (action === 'delete') {
      if (await removeBook(current)) return
    } else return
  }
}

async function removeBook(book) {
  if (!await ask(`Supprimer « ${book.title} » ?`, `${cap(words(book).the)} sera retiré${book.type === 'tv' ? 'e' : ''} de votre bibliothèque.`, 'Supprimer')) return false
  await commit({ deleteBooks: [book.id] })
  books = books.filter(b => b.id !== book.id)
  dropCover(book.cover)
  render()
  return true
}

// ---------- Glisser : à droite pour revenir, à gauche pour marquer un livre ----------

// Onglets déjà vus, pour revenir au précédent.
const trail = []
const here = () => ({ tab, lastTab, openSeries, openCollection, search, y: scrollY })
/** Ce que fait « revenir » à cet endroit, ou null s'il n'y a rien avant. */
function wayBack(target) {
  const dialog = target.closest('dialog[open]')
  if (dialog) return { page: dialog, go: () => $('[data-close], [data-scan=close]', dialog)?.click() }
  if (!$('#view').contains(target) && target.closest('#tabs, #toast')) return null
  const button = $('#view .back')
  if (button) return { page: $('#view'), go: () => button.isConnected ? button.click() : $('#view .back')?.click() }
  if (!trail.length) return null
  return { page: $('#view'), go() {
    const place = trail.pop()
    ;({ tab, lastTab, openSeries, openCollection, search } = place)
    render()
    scrollTo(0, place.y)
  } }
}

let swipe = null
let swiped = false
const SWIPE = 90
document.addEventListener('pointerdown', event => {
  if (swipe || !event.isPrimary || event.button > 0 || event.target.closest('input, textarea, select, .chips')) return
  const line = event.target.closest('#results .swipe')
  swipe = { target: event.target, line, id: line?.dataset.id, pointer: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, moving: null, back: null }
})
document.addEventListener('pointermove', event => {
  if (!swipe || event.pointerId !== swipe.pointer) return
  const dx = event.clientX - swipe.x
  const dy = event.clientY - swipe.y
  // Le premier mouvement net décide : de côté, on glisse ; vers le haut ou le bas, la page défile.
  if (swipe.nowhere) return
  if (!swipe.moving) {
    if (Math.hypot(dx, dy) <= 10) return
    const sideways = Math.abs(dx) > Math.abs(dy) * 1.3
    if (sideways && dx > 0) { swipe.back = wayBack(swipe.target); swipe.moving = swipe.back?.page }
    else if (sideways && swipe.line) swipe.moving = $('.slide', swipe.line)
    if (!sideways) return (swipe = null)
    if (!swipe.moving) return (swipe.nowhere = true)
    ;(swipe.back ? swipe.moving : swipe.line).setPointerCapture?.(event.pointerId)
    ;(swipe.back ? swipe.moving : swipe.line).classList.add('moving')
  }
  // On ne change pas de geste en route : une ligne ne part qu'à gauche, une page qu'à droite.
  swipe.dx = swipe.back ? Math.max(0, dx) : Math.min(0, dx)
  swipe.moving.style.transform = `translateX(${swipe.dx}px)`
  if (!swipe.back) swipe.line.classList.toggle('armed', -swipe.dx > SWIPE)
})
const endSwipe = async event => {
  if (!swipe || event.pointerId !== swipe.pointer) return
  const { line, id, dx, moving, back, nowhere } = swipe
  swipe = null
  if (!moving && !nowhere) return
  // Le doigt levé après un glissement ne doit rien ouvrir.
  swiped = true
  setTimeout(() => { swiped = false }, 400)
  if (nowhere) return
  const done = event.type === 'pointerup' && Math.abs(dx) > SWIPE
  moving.classList.remove('moving')
  line?.classList.remove('moving', 'armed')
  moving.style.transform = ''
  if (!done) return
  if (back) {
    // Un formulaire commencé ne se perd pas d'un geste.
    if (moving.unsaved) return toast('Touchez « Annuler » pour fermer sans enregistrer.')
    swiped = false
    back.go()
    // Le toucher qui termine le geste arrive juste après.
    swiped = true
    return
  }
  const book = books.find(b => b.id === id)
  if (!book) return
  if (book.type === 'tv' && book.tvmaze) return markNext(book)
  await saveBook({ ...book, read: !book.read, seenDate: book.type === 'film' && !book.read ? today() : book.seenDate })
  toast(book.type === 'objet' ? (book.read ? 'Déplacé dans « Je le veux »' : 'Ajouté à votre collection')
    : book.read ? `Marqué comme non ${words(book).read}` : `Marqué comme ${words(book).read}`)
}
document.addEventListener('pointerup', endSwipe)
document.addEventListener('pointercancel', endSwipe)
document.addEventListener('click', event => {
  if (swiped) { event.preventDefault(); event.stopImmediatePropagation() }
}, true)

/** Nombre de tomes parus d'une série : enregistré sur chacun de ses tomes. */
async function editSeriesTotal(key) {
  const c = collections().find(s => s.key === key)
  if (!c) return
  const result = await openSheet($('#sheet'), `<form>${bar('Tomes parus', 'Enregistrer')}<div class="fields"><p>${esc(c.name)}</p>
    <label>Nombre de tomes parus<input name="total" inputmode="numeric" pattern="[0-9]*" value="${c.total || ''}" placeholder="${Math.max(c.list.length, ...c.missing)}" autocomplete="off"></label>
    <p class="muted">Les tomes que vous n'avez pas apparaîtront comme « pas achetés ». Laissez vide pour ne compter que les trous entre vos tomes.</p></div></form>`,
  close => {
    const form = $('#sheet form')
    form.onsubmit = event => {
      event.preventDefault()
      const value = form.total.value.trim()
      if (value && !(+value >= 1 && +value <= 300)) return toast('Indiquez un nombre entre 1 et 300.')
      close({ value: value ? String(+value) : '' })
    }
  })
  if (!result) return
  const updated = c.list.map(b => ({ ...b, seriesTotal: result.value }))
  await commit({ books: updated })
  books = books.map(b => updated.find(u => u.id === b.id) ?? b)
  render()
}

/** Ajoute un tome pas encore acheté, déjà rempli avec la série et le numéro. */
function addMissing(id) {
  const [key, n] = id.split('|')
  const c = collections().find(s => s.key === key)
  if (!c) return
  const model = c.list[0]
  const info = missingInfo[id] ?? {}
  return editBook({ ...blankBook(), series: c.name, volume: n, authors: model.authors, rubrique: model.rubrique, seriesTotal: model.seriesTotal,
    title: info.title || '', isbn: info.isbn || '', publisher: info.publisher || model.publisher, year: info.year || '', cover: info.cover || '' }, { isNew: true })
}

async function lend(book) {
  const names = [...new Set(books.map(b => b.borrower).filter(Boolean))].sort(compare)
  const result = await openSheet($('#sheet'), `<form>${bar('Prêter à…', 'Prêter')}<div class="fields"><p>${esc(book.title)}</p>
    <label>Prénom<input name="person" required autocapitalize="words" autocomplete="off"></label>
    ${names.length ? `<div class="chips">${names.map(n => `<button type="button" class="chip">${esc(n)}</button>`).join('')}</div>` : ''}
    <label>Prêté le<input type="date" name="date" value="${today()}" max="${today()}" required></label></div></form>`,
  close => {
    const form = $('#sheet form')
    form.querySelectorAll('.chip').forEach(chip => { chip.onclick = () => { form.person.value = chip.textContent } })
    form.onsubmit = event => {
      event.preventDefault()
      if (form.person.value.trim()) close({ borrower: form.person.value.trim(), loanDate: form.date.value })
    }
  })
  if (result) {
    await saveBook({ ...book, ...result })
    toast(`Prêté à ${result.borrower}`)
  }
}

async function giveBack(book) {
  await saveBook({ ...book, borrower: '', loanDate: '' })
  toast(`${book.borrower} a rendu le livre`)
}

/** Crée ou modifie une rubrique. Renvoie son identifiant, '' si supprimée. */
async function editRubrique(rubrique, scope = '') {
  const current = rubrique ?? { id: newId(), name: '', color: 'teal', order: Math.max(-1, ...rubriques.map(r => r.order)) + 1, ...(scope ? { scope } : {}) }
  const kind = current.scope ?? ''
  const example = { '': 'Policier, Cuisine, Comics…', film: 'À deux, Classiques, Animation…', tv: 'À deux, Animés, Documentaires…', objet: 'Figurines, Vinyles, Cartes…' }[kind]
  const result = await openSheet($('#sheet'), `<form>${bar(rubrique ? `Modifier la rubrique` : `Nouvelle rubrique`, rubrique ? 'Enregistrer' : 'Créer')}
    <div class="fields"><label>Nom<input name="label" value="${esc(current.name)}" placeholder="${example}" required autocomplete="off"></label>
    <fieldset class="swatches"><legend>Couleur</legend>${Object.entries(COLORS).map(([key, label]) => `<label style="--c:var(--${key})"><input type="radio" name="color" value="${key}" aria-label="${label}" ${key === current.color ? 'checked' : ''}></label>`).join('')}</fieldset>
    ${rubrique ? `<button type="button" class="secondary danger" data-delete>Supprimer la rubrique</button>` : ''}</div></form>`,
  close => {
    const form = $('#sheet form')
    form.onsubmit = event => {
      event.preventDefault()
      if (form.label.value.trim()) close({ ...current, name: form.label.value.trim(), color: form.color.value })
    }
    $('[data-delete]', form)?.addEventListener('click', () => close('delete'))
  })
  if (!result) return
  if (result === 'delete') {
    const kept = { '': 'Ses livres restent dans votre bibliothèque, sans rubrique.', film: 'Ses films restent dans vos films, sans rubrique.', tv: 'Ses séries restent dans vos séries TV, sans rubrique.', objet: 'Ses objets sont gardés, dans « Sans rubrique ».' }[kind]
    if (!await ask(`Supprimer « ${rubrique.name} » ?`, kept, 'Supprimer')) return
    const moved = books.filter(b => b.rubrique === rubrique.id).map(b => ({ ...b, rubrique: '' }))
    await commit({ deleteRubriques: [rubrique.id], books: moved })
    books = books.map(b => moved.find(m => m.id === b.id) ?? b)
    rubriques = rubriques.filter(r => r.id !== rubrique.id)
    if (filters.rubrique === rubrique.id) filters.rubrique = ''
    for (const type in chosen) if (chosen[type] === rubrique.id) chosen[type] = ''
    if (openCollection === rubrique.id) openCollection = ''
    render()
    return ''
  }
  await commit({ rubriques: [result] })
  rubriques = [...rubriques.filter(r => r.id !== result.id), result].sort((a, b) => a.order - b.order)
  render()
  return result.id
}

async function editFilters() {
  const authors = [...new Set(books.filter(isBook).flatMap(authorsOf))].sort(compare)
  const result = await openSheet($('#sheet'), `<form>${bar('Filtrer et trier', 'Appliquer')}<div class="fields">
    <label>Lecture<select name="read">${option('', 'Tous', filters.read)}${option('yes', 'Lus', filters.read)}${option('no', 'Non lus', filters.read)}</select></label>
    <label>Prêt<select name="loan">${option('', 'Tous', filters.loan)}${option('yes', 'Prêtés', filters.loan)}${option('no', 'Chez moi', filters.loan)}</select></label>
    <label>Auteur<select name="author">${option('', 'Tous', filters.author)}${authors.map(a => option(a, a, filters.author)).join('')}</select></label>
    <label>Trier par<select name="sort">${Object.entries(SORTS).map(([key, label]) => option(key, label, sort)).join('')}</select></label></div></form>`,
  close => { $('#sheet form').onsubmit = event => { event.preventDefault(); close(Object.fromEntries(new FormData(event.target))) } })
  if (!result) return
  sort = result.sort
  localStorage.setItem('tri', sort)
  filters = { rubrique: filters.rubrique, read: result.read, loan: result.loan, author: result.author }
  render()
}

// ---------- Scanner ----------

const scanner = $('#scanner')
const HINT = 'Placez le code-barres dans le cadre, à 15-20\u00a0cm'
let busy = false
let added = 0
let last = { code: '', time: 0 }
const hint = text => { $('#scan-hint').textContent = text }

const camera = new Camera($('video', scanner), $('.frame', scanner), code => {
  if (busy) return
  // Le livre qu'on vient de traiter est souvent encore devant l'objectif.
  if (code === last.code && Date.now() - last.time < 4000) return
  last = { code, time: Date.now() }
  const isbn = normalizeISBN(code)
  if (!isbn) return hint("Ce code-barres n'est pas un ISBN. Cherchez celui qui commence par 978 ou 979.")
  scanner.classList.add('hit')
  handleISBN(isbn)
})

async function startCamera() {
  try {
    await camera.start()
    $('[data-scan=torch]').hidden = !camera.hasTorch
  } catch (error) {
    console.warn(error)
    hint(error.name === 'NotAllowedError'
      ? "L'accès à l'appareil photo est refusé. Autorisez-le dans Réglages, ou utilisez une photo ou l'ISBN."
      : "L'appareil photo n'est pas disponible. Utilisez une photo ou tapez l'ISBN.")
  }
}

function openScanner() {
  added = 0
  busy = camera.paused = false
  $('#scan-count').textContent = ''
  hint(HINT)
  scanner.showModal()
  startCamera()
}

async function handleISBN(isbn) {
  if (busy) return
  busy = camera.paused = true
  try {
    const existing = books.find(b => b.isbn === isbn)
    if (existing && !await ask('Déjà dans votre bibliothèque', existing.title, 'Ajouter quand même', false)) return hint(HINT)
    hint('Recherche du livre…')
    const book = { ...blankBook(), isbn }
    let message
    let coverTask
    try {
      const info = await findBook(isbn)
      if (info) {
        for (const key of ['title', 'series', 'volume', 'publisher', 'year']) book[key] = info[key]
        book.authors = info.authors.join(', ')
        book.rubrique = rubriques.some(r => r.id === info.kind) ? info.kind : ''
        coverTask = findCover(isbn, info.ark)
      } else message = `Les catalogues ne connaissent pas le numéro ${isbn}. Cherchez le livre par son titre, ou complétez la fiche à la main.`
    } catch (error) {
      console.warn(error)
      message = `Un catalogue n'a pas répondu pour le numéro ${isbn}. Vérifiez votre connexion et rescannez, ou cherchez par titre.`
    }
    // L'utilisateur a fermé le scanner pendant la recherche.
    if (!scanner.open) return
    if (await editBook(book, { isNew: true, message, coverTask })) {
      // Fiche validée avant l'arrivée de la couverture : on l'ajoute ensuite.
      coverTask?.then(url => {
        const saved = books.find(b => b.id === book.id)
        if (!url || !saved || saved.cover || saved.title !== book.title) return
        keepCover(url)
        return saveBook({ ...saved, cover: url })
      })
      added++
      $('#scan-count').textContent = plural(added, 'livre') + (added > 1 ? ' ajoutés' : ' ajouté')
    }
    hint(HINT)
  } finally {
    busy = camera.paused = false
    last.time = Date.now()
    scanner.classList.remove('hit')
  }
}

// L'événement arrive en retard : on l'ignore si le scanner a déjà été rouvert.
scanner.addEventListener('close', () => { if (!scanner.open) { camera.stop(); torch = false } })
$('[data-scan=close]').onclick = () => scanner.close()
let torch = false
$('[data-scan=torch]').onclick = async () => { if (await camera.set({ torch: !torch })) torch = !torch }
$('#isbn-form').onsubmit = event => {
  event.preventDefault()
  const input = event.target.isbn
  const isbn = normalizeISBN(input.value)
  if (!isbn) return hint("Cet ISBN n'est pas valide. Vérifiez les 10 ou 13 chiffres.")
  input.value = ''
  input.blur()
  handleISBN(isbn)
}
$('.photo input').onchange = async event => {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file) return
  hint('Lecture de la photo…')
  const isbn = normalizeISBN(await readImage(file).catch(() => null) ?? '')
  if (isbn) handleISBN(isbn)
  else hint('Aucun code-barres de livre trouvé. Reprenez la photo de plus près, bien nette.')
}
// iOS coupe la caméra quand l'app passe en arrière-plan.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) camera.release()
  else if (scanner.open) startCamera()
})

// ---------- Sauvegarde ----------

async function exportBackup() {
  const name = `ma-biblio-${today()}.json`
  const file = new File([JSON.stringify({ app: 'ma-biblio', version: 1, books, rubriques })], name, { type: 'application/json' })
  if (/iPhone|iPad|Android/.test(navigator.userAgent) && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }) } catch (error) {
      if (error.name !== 'AbortError') toast("La sauvegarde n'a pas pu être partagée.")
      return
    }
  } else {
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: name })
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 10000)
  }
  localStorage.setItem('sauvegarde', today())
  render()
}

/** Remet au bon format un livre venu d'un fichier ou du compte. */
function cleanBook(b) {
  const book = blankBook()
  for (const key of Object.keys(book)) if (typeof book[key] === 'string') book[key] = typeof b[key] === 'string' ? b[key] : ''
  if (!/^(https:|data:image\/)/.test(book.cover)) book.cover = ''
  if (!(book.type in WORDS)) book.type = ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(book.loanDate)) book.loanDate = book.borrower ? today() : ''
  return { ...book, read: b.read === true, added: Number(b.added) || Date.now(),
    seen: Array.isArray(b.seen) ? [...new Set(b.seen.filter(k => typeof k === 'string'))] : [],
    aired: Number(b.aired) || 0, ended: b.ended === true, lastSeen: Number(b.lastSeen) || 0 }
}
const cleanRubrique = r => ({ id: String(r.id), name: String(r.name), color: r.color in COLORS ? r.color : 'teal', order: Number(r.order) || 0,
  ...(SCOPES.includes(r.scope) ? { scope: r.scope } : {}),
  ...(r.catalog?.source in CATALOGS && Array.isArray(r.catalog.pages) ? { catalog: { source: r.catalog.source, pages: r.catalog.pages.map(String), series: String(r.catalog.series ?? '') } } : {}) })

async function importBackup(file) {
  let data
  try { data = JSON.parse(await file.text()) } catch { /* message ci-dessous */ }
  if (data?.app !== 'ma-biblio' || !Array.isArray(data.books) || !Array.isArray(data.rubriques)) return toast("Ce fichier n'est pas une sauvegarde de Ma Biblio.")
  // Une rubrique du même nom existe déjà : ses livres y vont.
  const sameRubrique = new Map()
  const newRubriques = data.rubriques.filter(r => r?.id && r.name).map(cleanRubrique).filter(r => {
    const twin = rubriques.find(x => x.id !== r.id && fold(x.name) === fold(r.name) && (x.scope ?? '') === (r.scope ?? ''))
    if (twin) sameRubrique.set(r.id, twin.id)
    return !twin
  })
  // Un livre déjà là sous un autre identifiant (même ISBN) n'est pas ajouté une seconde fois.
  const isbns = new Map(books.filter(b => b.isbn).map(b => [b.isbn, b.id]))
  const all = data.books.filter(b => b?.id && b.title).map(cleanBook)
  const newBooks = all.filter(b => !(b.isbn && isbns.has(b.isbn) && isbns.get(b.isbn) !== b.id))
  for (const book of newBooks) book.rubrique = sameRubrique.get(book.rubrique) ?? book.rubrique
  const skipped = all.length - newBooks.length
  if (!newBooks.length) return toast(`Ces ${plural(all.length, 'livre')} sont déjà dans votre bibliothèque.`)
  if (!await ask(`Restaurer ${plural(newBooks.length, 'livre')} ?`, 'Ils seront ajoutés à votre bibliothèque. Un livre déjà présent reprendra sa version sauvegardée.'
    + (skipped ? ` ${skipped > 1 ? `${skipped} autres sont` : 'Un autre est'} déjà dans votre bibliothèque et ne ${skipped > 1 ? 'seront' : 'sera'} pas ajouté${skipped > 1 ? 's' : ''} en double.` : ''), 'Restaurer', false)) return
  await commit({ books: newBooks, rubriques: newRubriques })
  await load()
  render()
  toast(plural(newBooks.length, 'livre') + (newBooks.length > 1 ? ' restaurés' : ' restauré'))
  for (const book of newBooks) if (book.cover) await keepCover(book.cover)
}

// ---------- Compte en ligne ----------

let cloud
let user = null
let status = ''
let linking = false

function accountBox() {
  if (!user) return `<p>Créez un compte pour enregistrer votre bibliothèque en ligne et la retrouver sur un autre appareil.</p>
    <div class="stackv"><button class="primary" data-act="signup">Créer un compte</button><button class="secondary" data-act="signin">J'ai déjà un compte</button></div>
    ${status ? `<p class="notice" style="margin-top:14px">${esc(status)}</p>` : ''}`
  return `<div class="box"><div class="line"><span class="muted">Compte</span><span>${esc(user.email)}</span></div>
    <div class="line"><span class="muted">En ligne</span><span role="status">${esc(status)}</span></div>
    <button class="line" data-act="sync">Synchroniser maintenant</button>
    <button class="line" data-act="signout">Se déconnecter</button>
    <button class="line danger" data-act="delete-account">Supprimer mon compte</button></div>`
}
function setStatus(text) {
  status = text
  if ($('#account')) $('#account').innerHTML = accountBox()
}

const AUTH_ERRORS = {
  'auth/email-already-in-use': 'Un compte existe déjà avec cet e-mail. Connectez-vous.',
  'auth/invalid-credential': 'E-mail ou mot de passe incorrect.',
  'auth/wrong-password': 'Mot de passe incorrect.',
  'auth/user-not-found': 'E-mail ou mot de passe incorrect.',
  'auth/invalid-email': "Cet e-mail n'est pas valide.",
  'auth/weak-password': 'Choisissez un mot de passe plus long ou plus varié.',
  'auth/password-does-not-meet-requirements': 'Choisissez un mot de passe plus long ou plus varié.',
  'auth/too-many-requests': 'Trop d\'essais. Attendez quelques minutes, ou touchez « Mot de passe oublié ».',
  'auth/network-request-failed': 'Pas de connexion Internet. Réessayez une fois connecté.',
  'auth/user-disabled': 'Ce compte est désactivé.',
  'auth/admin-restricted-operation': 'La création de compte est fermée.',
  'auth/operation-not-allowed': 'La création de compte est fermée.',
}
const authError = error => { console.warn(error); return AUTH_ERRORS[error.code] ?? "Le service de compte n'a pas répondu. Réessayez dans un instant." }

let cloudReady
/** Charge Firebase seulement si on s'en sert. */
function startCloud() {
  return cloudReady ??= import('./cloud.js').then(module => {
    cloud = module
    return new Promise(resolve => cloud.watchUser(found => {
      const changed = found?.uid !== user?.uid
      user = found
      if (found) localStorage.setItem('compte', '1')
      if (changed) { setStatus(''); if (tab === 'backup') render() }
      if (changed && found) runSync()
      resolve()
    }))
  }).catch(error => { cloudReady = undefined; throw error })
}

/** Nettoie ce qui vient du compte et ignore ce qui est illisible. */
const cleanChanges = changes => changes.filter(c => c.id && (c.kind === 'books' || c.kind === 'rubriques') && (!c.data || c.data.title || c.data.name))
  .map(c => ({ ...c, data: c.data && { ...(c.kind === 'books' ? cleanBook : cleanRubrique)(c.data), id: c.id } }))

let syncing
let again = false
let syncTimer
const syncSoon = () => { if (user) { clearTimeout(syncTimer); syncTimer = setTimeout(runSync, 1200) } }

function runSync() {
  if (!user || linking) return
  if (syncing) { again = true; return syncing }
  return syncing = syncNow().finally(() => {
    syncing = undefined
    if (again) { again = false; return runSync() }
  })
}

async function syncNow() {
  const { uid } = user
  setStatus('Synchronisation…')
  try {
    const account = await getAccount()
    if (account?.uid !== uid && !await linkAccount(account)) return
    await showChanges(await sync(cloud, uid, cleanChanges))
    const left = await countPending()
    if (user?.uid === uid) setStatus(left ? `${plural(left, 'changement')} à envoyer` : 'À jour')
    if (left) again = true
  } catch (error) {
    console.warn(error)
    if (user?.uid !== uid) return
    const left = await countPending().catch(() => 0)
    const reason = !navigator.onLine ? 'Hors ligne'
      : /permission-denied|unauthenticated|token-expired/.test(error.code) ? 'Reconnectez-vous à votre compte'
        : error.code === 'resource-exhausted' ? 'Limite gratuite du jour atteinte' : "Le service n'a pas répondu"
    setStatus(left ? `${reason} · ${plural(left, 'changement')} à envoyer` : reason)
  }
}

async function linkAccount(previous) {
  let replace = false
  if (previous) {
    // Ces livres appartiennent à un autre compte : ne jamais les mélanger sans demander.
    linking = true
    try {
      const left = await countPending()
      replace = Boolean(await ask('Changer de compte ?', `Ce téléphone contient la bibliothèque de ${previous.email}. Elle sera remplacée par celle de ${user.email}.${
        left ? ` ${plural(left, 'changement')} pas encore envoyé${left > 1 ? 's' : ''} ${left > 1 ? 'seront perdus' : 'sera perdu'}.` : ''}`, 'Remplacer'))
    } finally { linking = false }
    if (!replace) { localStorage.removeItem('compte'); await cloud.signOut(); return false }
  }
  await showChanges(await link(cloud, user, cleanChanges, replace), replace)
  return true
}

async function showChanges(applied, force) {
  if (!applied.length && !force) return
  await load()
  // Ne pas fermer le clavier pendant une recherche.
  if (document.activeElement?.id === 'search') $('#results').innerHTML = results()
  else render()
  for (const { kind, data } of applied) if (kind === 'books' && data?.cover) keepCover(data.cover)
}

async function accountForm(isNew) {
  let loaded = startCloud().catch(error => error)
  const done = await openSheet($('#sheet'), `<form>${bar(isNew ? 'Créer un compte' : 'Se connecter', isNew ? 'Créer' : 'Continuer')}
    <div class="fields"><label>E-mail<input type="email" name="email" required autocomplete="username" autocapitalize="off" spellcheck="false"></label>
    ${isNew ? '<label>Confirmer l\'e-mail<input type="email" name="email2" required autocomplete="off" autocapitalize="off" spellcheck="false"></label>' : ''}
    <label>Mot de passe${isNew ? ' (8 caractères au moins)' : ''}<input type="password" name="password" required ${isNew ? 'minlength="8"' : ''} autocomplete="${isNew ? 'new-password' : 'current-password'}"></label>
    <p id="form-error" class="danger" role="alert"></p>
    ${isNew ? "<p class=\"muted\">Votre e-mail, vos livres et les prénoms des emprunteurs seront enregistrés en ligne chez Google (Firebase), accessibles à votre seul compte dans l'app.</p>"
      : '<button type="button" class="filebtn" id="forgot">Mot de passe oublié ?</button>'}</div></form>`,
  close => {
    const form = $('#sheet form')
    const say = text => { if (form.isConnected) $('#form-error').textContent = text }
    const attempt = async action => {
      const buttons = form.querySelectorAll('button:not([data-close])')
      buttons.forEach(button => { button.disabled = true })
      say('')
      try {
        if (await loaded instanceof Error) { loaded = startCloud().catch(error => error); if (await loaded instanceof Error) throw await loaded }
        await action()
      } catch (error) { say(authError(error)) } finally { buttons.forEach(button => { button.disabled = false }) }
    }
    form.onsubmit = event => {
      event.preventDefault()
      const email = form.email.value.trim()
      // Une faute de frappe dans l'e-mail crée un compte qu'on ne retrouve plus.
      if (isNew && email.toLowerCase() !== form.email2.value.trim().toLowerCase()) return say("Les deux e-mails ne sont pas identiques. Vérifiez-les.")
      if (isNew && form.password.value.length < 8) return say(AUTH_ERRORS['auth/weak-password'])
      attempt(async () => { await (isNew ? cloud.signUp : cloud.signIn)(email, form.password.value); close(true) })
    }
    if (!isNew) $('#forgot').onclick = () => {
      const email = form.email.value.trim()
      if (!email) return say("Écrivez d'abord votre e-mail.")
      attempt(async () => { await cloud.resetPassword(email); toast('Si ce compte existe, un e-mail vient d\'être envoyé.') })
    }
  })
  if (done) toast(isNew ? 'Compte créé' : 'Connecté')
}

async function leaveAccount() {
  const left = await countPending()
  if (!await ask('Se déconnecter ?', `Vos livres restent sur ce téléphone, mais ne seront plus synchronisés.${left ? ` ${plural(left, 'changement')} ${left > 1 ? 'partiront' : 'partira'} à la prochaine connexion.` : ''}`, 'Se déconnecter', false)) return
  localStorage.removeItem('compte')
  if (localStorage.getItem('notifications')) await pushOffAction(true)
  await cloud.signOut()
}

async function removeAccount() {
  const done = await openSheet($('#sheet'), `<form>${bar('Supprimer mon compte', 'Supprimer')}<div class="fields">
    <p>Votre compte et votre bibliothèque en ligne seront effacés définitivement. Les livres restent sur ce téléphone.</p>
    <input type="email" autocomplete="username" value="${esc(user.email)}" hidden>
    <label>Mot de passe<input type="password" name="password" required autocomplete="current-password"></label><p id="form-error" class="danger" role="alert"></p></div></form>`,
  close => {
    const form = $('#sheet form')
    form.onsubmit = async event => {
      event.preventDefault()
      const button = $('.bar button:last-child', form)
      button.disabled = linking = true
      try {
        await syncing
        await cloud.deleteAccount(form.password.value)
        await forgetAccount()
        localStorage.removeItem('compte')
        close(true)
      } catch (error) { if (form.isConnected) $('#form-error').textContent = authError(error) } finally { button.disabled = linking = false }
    }
  })
  if (done) toast('Compte supprimé')
}

addEventListener('online', () => runSync())
document.addEventListener('visibilitychange', () => { if (!document.hidden) runSync() })

// ---------- Actions ----------

const actions = {
  scan: openScanner,
  add: () => tab === 'collections' ? editBook({ ...blankBook(), type: 'objet', read: true, rubrique: rubriques.some(r => r.id === openCollection) ? openCollection : '' }, { isNew: true })
    : TYPES[tab] ? editBook({ ...blankBook(), type: TYPES[tab], rubrique: rubriques.some(r => r.id === chosen[TYPES[tab]]) ? chosen[TYPES[tab]] : '' }, { isNew: true }) : editBook({ ...blankBook(), rubrique: rubriques.some(r => r.id === filters.rubrique) ? filters.rubrique : '' }, { isNew: true }),
  filters: editFilters,
  book: id => books.find(b => b.id === id)?.tvmaze ? showTv(id) : showBook(id),
  'push-on': pushOnAction,
  'push-off': () => pushOffAction(),
  'next-ep': id => markNext(books.find(b => b.id === id)),
  read: id => { const book = books.find(b => b.id === id); return saveBook({ ...book, read: !book.read }) },
  returned: id => giveBack(books.find(b => b.id === id)),
  chip: id => {
    const type = TYPES[tab]
    if (id && id !== 'none' && id === (tab === 'collections' ? openCollection : type ? chosen[type] : filters.rubrique)) return editRubrique(rubriques.find(r => r.id === id))
    if (tab === 'collections') return actions.collection(id)
    if (type) chosen[type] = id
    else filters.rubrique = id
    render()
  },
  layout: () => { layout = layout === 'liste' ? 'mosaique' : 'liste'; localStorage.setItem('affichage', layout); render() },
  clear: () => { search = ''; filters = noFilters(); chosen.film = chosen.tv = ''; render() },
  erase: () => {
    const field = $('#search')
    search = field.value = ''
    $('.erase').hidden = true
    $('#results').innerHTML = results()
  },
  account: () => { if (tab !== 'backup') lastTab = tab; tab = 'backup'; render(); scrollTo(0, 0) },
  back: () => { tab = lastTab; render(); scrollTo(0, 0) },
  serie: key => { openSeries = key; render(); scrollTo(0, 0) },
  'new-rubrique': scope => editRubrique(null, scope),
  'series-total': editSeriesTotal,
  buy: addMissing,
  collection: id => { openCollection = id; search = ''; render(); scrollTo(0, 0) },
  'add-collection': addCollection,
  'catalog-item': addCatalogItem,
  'retry-catalog': () => { catalogs.delete(openCollection); render() },
  'more-items': () => { catalogs.get(openCollection).shown += 60; showCatalog(openCollection) },
  'edit-rubrique': id => editRubrique(rubriques.find(r => r.id === id)),
  export: exportBackup,
  signup: () => accountForm(true),
  signin: () => accountForm(false),
  signout: leaveAccount,
  'delete-account': removeAccount,
  sync: () => runSync(),
}
document.addEventListener('click', event => {
  const button = event.target.closest('[data-act], [data-tab]')
  if (!button) return
  if (button.dataset.tab) {
    if (tab !== button.dataset.tab) { if (tab !== 'backup') trail.push(here()); search = '' }
    tab = lastTab = button.dataset.tab; openSeries = openCollection = ''; render(); scrollTo(0, 0)
  } else actions[button.dataset.act](button.dataset.id)
})
document.addEventListener('input', event => {
  if (event.target.id !== 'search') return
  search = event.target.value
  $('.erase').hidden = !search
  $('#results').innerHTML = results()
})
// La croix ne ferme pas le clavier : le champ garde la main.
document.addEventListener('pointerdown', event => { if (event.target.closest('.erase') && document.activeElement?.id === 'search') event.preventDefault() })
document.addEventListener('keydown', event => { if (event.target.id === 'search' && event.key === 'Enter') event.target.blur() })
document.addEventListener('change', event => { if (event.target.id === 'import' && event.target.files[0]) importBackup(event.target.files[0]) })

async function load() {
  ({ books, rubriques } = await loadAll())
  rubriques.sort((a, b) => a.order - b.order)
}

const startTab = new URLSearchParams(location.search).get('onglet')
if (startTab === 'tv' || startTab === 'films') tab = lastTab = startTab
navigator.serviceWorker?.addEventListener('message', event => {
  const wanted = event.data?.onglet
  if ((wanted === 'tv' || wanted === 'films') && !$('dialog[open]')) { tab = lastTab = wanted; search = ''; render(); scrollTo(0, 0) }
})

try {
  await load()
  render()
} catch (error) {
  console.error(error)
  $('#view').innerHTML = '<div class="empty"><b>Impossible d\'ouvrir la bibliothèque</b><p>Le stockage est bloqué. Quittez la navigation privée, puis rouvrez l\'app.</p></div>'
}
navigator.storage?.persist?.()
if (localStorage.getItem('compte')) startCloud().catch(error => { console.warn(error); setStatus("Le compte n'a pas pu être ouvert. Rouvrez l'app avec Internet.") })
// Le lecteur est chargé d'avance pour que le premier scan soit immédiat.
setTimeout(() => prepare().catch(console.warn), 800)
if (navigator.serviceWorker?.controller) {
  // Une mise à jour vient de s'installer : on recharge, sauf si une fiche est ouverte.
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!$('dialog[open]')) location.reload() }, { once: true })
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(registration => {
  // iOS garde l'app en mémoire : on cherche aussi une mise à jour à chaque retour dans l'app.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) registration.update().catch(() => {}) })
}).catch(console.warn)
