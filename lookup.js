// Recherche d'un livre : Bibliothèque nationale de France, puis Sudoc, Inventaire et Open Library en secours.
import { withFrench } from './translate.js'

const check13 = body => String((10 - [...body].reduce((sum, d, i) => sum + d * (i % 2 ? 3 : 1), 0) % 10) % 10)
const check10 = body => {
  const digit = (11 - [...body].reduce((sum, d, i) => sum + d * (10 - i), 0) % 11) % 11
  return digit === 10 ? 'X' : String(digit)
}

/** ISBN à 13 chiffres si le code est valide (ISBN-10 ou 13), sinon null. */
export function normalizeISBN(raw) {
  const code = String(raw).toUpperCase().replace(/[^0-9X]/g, '')
  if (/^97[89]\d{10}$/.test(code)) return check13(code.slice(0, 12)) === code[12] ? code : null
  if (/^\d{9}[\dX]$/.test(code) && check10(code.slice(0, 9)) === code[9]) {
    const body = '978' + code.slice(0, 9)
    return body + check13(body)
  }
  return null
}

// Les livres d'avant 2007 sont souvent catalogués avec leur ancien ISBN à 10 chiffres.
const toISBN10 = isbn => isbn.startsWith('978') ? isbn.slice(3, 12) + check10(isbn.slice(3, 12)) : null
const yearIn = text => text?.match(/(1[4-9]|20)\d{2}/)?.[0] ?? ''

const MANGA_WORDS = /manga|sh[oôō]nen|seinen|sh[oôō]jo|josei/i
const MANGA_PUBLISHERS = new Set(['kana', 'pika', 'pika édition', 'ki-oon', 'kurokawa', 'kazé', 'kaze', 'crunchyroll',
  'tonkam', 'delcourt-tonkam', 'delcourt/tonkam', 'doki-doki', 'akata', 'nobi nobi', 'nobi nobi !', 'mangetsu',
  'vega', 'véga', 'vega-dupuis', 'noeve grafx', 'meian', 'taifu comics', 'isan manga', 'komikku', 'komikku éditions'])

function detectKind(hints, isComic, originalLanguage) {
  if (hints.some(hint => MANGA_WORDS.test(hint) || MANGA_PUBLISHERS.has(hint.toLowerCase()))) return 'manga'
  if (isComic) return originalLanguage === 'jpn' ? 'manga' : 'bd'
  return 'livre'
}

async function get(url, timeout = 12000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout) })
  if (!response.ok) throw new Error(`Erreur ${response.status}`)
  return response
}

/** Lit toutes les notices UNIMARC d'une réponse (BnF ou Sudoc). */
export function parseUnimarc(xml) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml')
  if (doc.querySelector('parsererror')) throw new Error('Réponse illisible')
  return [...doc.getElementsByTagNameNS('*', 'record')]
    .filter(record => [...record.children].some(child => child.localName === 'datafield'))
    .map(parseRecord).filter(Boolean)
}

function parseRecord(record) {
  const fields = [...record.getElementsByTagNameNS('*', 'datafield')].map(node => ({
    tag: node.getAttribute('tag'),
    subs: [...node.children].map(sub => [
      sub.getAttribute('code'),
      // La BnF entoure les articles initiaux de caractères de contrôle invisibles.
      sub.textContent.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim(),
    ]),
  }))
  const all = (...tags) => fields.filter(field => tags.includes(field.tag))
  const sub = (field, code) => field?.subs.find(([c]) => c === code)?.[1] ?? ''
  const volumeIn = text => text.match(/\d+/)?.[0] ?? text

  const titleField = all('200')[0]
  const mainTitle = sub(titleField, 'a')
  if (!mainTitle) return null
  const info = { title: mainTitle, authors: [], series: '', volume: '' }

  const parent = all('461').find(field => sub(field, 't'))
  if (parent) {
    info.series = sub(parent, 't').replace(/\s*\.$/, '')
    info.volume = volumeIn(sub(parent, 'v'))
  } else if (sub(titleField, 'h')) {
    info.series = mainTitle
    info.volume = volumeIn(sub(titleField, 'h'))
    info.title = sub(titleField, 'i') || mainTitle
  }

  // 440 = illustrateur ; les traducteurs et préfaciers sont ignorés.
  const people = [...all('700', '701'), ...all('702').filter(field => sub(field, '4') === '440')]
  info.authors = [...new Set(people.map(p => `${sub(p, 'b')} ${sub(p, 'a')}`.replaceAll(',', '').trim()).filter(Boolean))]
  if (!info.authors.length && sub(titleField, 'f')) info.authors = [sub(titleField, 'f')]

  const editions = all('210', '214')
  info.publisher = sub(editions[0], 'c')
  info.year = editions.map(field => yearIn(sub(field, 'd'))).find(Boolean) ?? ''

  const genres = all('606', '608').flatMap(field => field.subs.map(([, value]) => value))
  const isComic = genres.some(genre => /bandes? dessinées?/i.test(genre))
    || all('676').some(field => sub(field, 'a').startsWith('741.5'))
    || all('686').some(field => sub(field, 'a') === '805')
  const hints = [...all('225', '410', '461').flatMap(field => [sub(field, 'a'), sub(field, 't')]),
    info.publisher, ...genres.filter(genre => /manga/i.test(genre))]
  info.kind = detectKind(hints, isComic, sub(all('101')[0], 'c'))
  info.ark = record.parentElement?.parentElement?.getElementsByTagNameNS('*', 'recordIdentifier')[0]?.textContent.trim() ?? ''
  info.ean = all('073').map(field => normalizeISBN(sub(field, 'a'))).find(Boolean) ?? ''
  info.isbn = all('010', '073').map(field => normalizeISBN(sub(field, 'a'))).find(Boolean) ?? ''
  return info
}

async function fromBnF(isbn) {
  const old = toISBN10(isbn)
  const query = `bib.isbn adj "${isbn}"` + (old ? ` or bib.isbn adj "${old}"` : '')
  return (await searchBnF(query, 1, 12000))[0] ?? null
}

async function searchBnF(query, maximumRecords, timeout) {
  const params = new URLSearchParams({
    version: '1.2', operation: 'searchRetrieve', recordSchema: 'unimarcxchange', maximumRecords, query,
  })
  return parseUnimarc(await (await get(`https://catalogue.bnf.fr/api/SRU?${params}`, timeout)).text())
}

async function fromSudoc(isbn) {
  const response = await fetch(`https://www.sudoc.fr/services/isbn2ppn/${isbn}`, { signal: AbortSignal.timeout(12000) })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`Erreur ${response.status}`)
  const ids = [...(await response.text()).matchAll(/<ppn>([\dX]+)<\/ppn>/g)].slice(0, 4).map(match => match[1])
  const results = await Promise.allSettled(ids.map(async id => parseUnimarc(await (await get(`https://www.sudoc.fr/${id}.xml`)).text())[0]))
  const records = results.map(result => result.value).filter(Boolean)
  if (!records.length && results.length) throw results.find(result => result.reason)?.reason ?? new Error('Notice vide')
  // Plusieurs éditions peuvent citer le même ISBN : celle dont c'est le code-barres d'abord.
  return records.find(record => record.ean === isbn) ?? records.find(record => record.isbn === isbn) ?? records[0] ?? null
}

/** Recherche libre par titre, série ou auteur. Les BD et manga d'abord, puis par série et tome. */
export async function searchBooks(text) {
  const words = text.replace(/["\\]/g, ' ').trim()
  const compare = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' }).compare
  const found = await Promise.all((await searchBnF(`bib.anywhere all "${words}"`, 60, 25000)).filter(info => info.isbn).map(inFrench))
  return found.sort((a, b) => (a.kind === 'livre') - (b.kind === 'livre')
    || compare(a.series || a.title, b.series || b.title) || compare(a.volume, b.volume))
}

// ---------- Tomes pas encore achetés ----------

const keyOf = text => String(text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const quoted = text => text.replace(/["\\]/g, ' ').trim()
const uniqueIsbn = list => list.filter((r, i) => list.findIndex(x => x.isbn === r.isbn) === i)

/** Éditions d'un tome trouvées par la série et le numéro, celles du même éditeur d'abord. */
export async function volumeEditions(series, volume, publisher = '') {
  const query = `bib.title all "${quoted(series)}" and bib.anywhere all "${volume}"`
  const house = quoted(publisher).split(/\s+/).find(word => !/^(e|é)ditions?$|^(les?|la|l'.*|d'.*|de|du)$/i.test(word)) ?? ''
  const ok = r => r.isbn && r.ark && keyOf(r.series) === keyOf(series) && parseInt(r.volume, 10) === +volume
  // Une requête à la fois : le catalogue refuse les demandes trop nombreuses.
  if (house) {
    const same = uniqueIsbn((await searchBnF(`${query} and bib.publisher all "${house}"`, 50, 20000)).filter(ok))
    if (same.length) return same
  }
  return uniqueIsbn((await searchBnF(query, 50, 20000)).filter(ok))
}

/** Éditions d'un album connu par son titre, dans la série donnée (le nom de la série doit figurer dans la notice). */
export async function titleEditions(title, series) {
  if (keyOf(title).length < 4) return []
  const found = await searchBnF(`bib.title all "${quoted(title)}" and bib.anywhere all "${quoted(series)}"`, 30, 20000)
  const exact = r => keyOf(r.title) === keyOf(title)
  const close = r => keyOf(r.title).includes(keyOf(title))
  return uniqueIsbn([...found.filter(r => r.isbn && r.ark && exact(r)), ...found.filter(r => r.isbn && r.ark && !exact(r) && close(r))])
}

/** Titre de chaque tome d'une série d'après Wikidata : { 1: 'Astérix le Gaulois', 2: 'La Serpe d'or', … }. */
export async function seriesTitles(series) {
  const search = await (await get(`https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&origin=*&language=fr&uselang=fr&limit=7&search=${encodeURIComponent(series)}`)).json()
  const ids = (search.search ?? []).filter(item => keyOf(item.label) === keyOf(series)).map(item => item.id)
  if (!ids.length) return {}
  const query = `SELECT ?serie ?num ?itemLabel WHERE { VALUES ?serie { ${ids.map(id => `wd:${id}`).join(' ')} }
    ?item p:P179 ?part . ?part ps:P179 ?serie ; pq:P1545 ?num .
    SERVICE wikibase:label { bd:serviceParam wikibase:language "fr,en". } } LIMIT 1000`
  const rows = (await (await get(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`, 20000)).json()).results.bindings
  // La série qui a le plus de tomes numérotés l'emporte.
  const groups = new Map()
  for (const row of rows) groups.set(row.serie.value, [...(groups.get(row.serie.value) ?? []), row])
  const best = [...groups.values()].sort((a, b) => b.length - a.length)[0] ?? []
  const titles = {}
  for (const row of best) if (/^\d+$/.test(row.num.value) && !/^Q\d+$/.test(row.itemLabel.value)) titles[+row.num.value] ??= row.itemLabel.value
  return titles
}

/** Le titre le plus fréquent parmi les éditions, en écartant le seul nom de la série. */
export function commonTitle(editions, series) {
  const counts = new Map()
  for (const r of editions) if (keyOf(r.title) && keyOf(r.title) !== keyOf(series)) counts.set(r.title, (counts.get(r.title) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
}

/** Première couverture trouvée parmi plusieurs éditions. */
export async function firstCover(editions, tries = 4) {
  for (const edition of editions.slice(0, tries)) {
    const url = await findCover(edition.isbn, edition.ark)
    if (url) return { url, edition }
  }
  return null
}

async function fromOpenLibrary(isbn) {
  const found = await (await get(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`)).json()
  const book = Object.values(found)[0]
  if (!book?.title) return null
  const publishers = (book.publishers ?? []).map(p => p.name)
  return {
    title: book.title, authors: (book.authors ?? []).map(a => a.name), series: '', volume: '',
    publisher: publishers[0] ?? '', year: yearIn(book.publish_date),
    kind: detectKind([book.title, ...publishers], false), ark: '',
  }
}

const label = entity => entity?.labels?.fr ?? entity?.labels?.fromclaims ?? Object.values(entity?.labels ?? {})[0] ?? ''

async function fromInventaire(isbn) {
  const links = ['wdt:P629', 'wdt:P50', 'wdt:P179', 'wdt:P123'].join('|')
  const { entities } = await (await get(`https://inventaire.io/api/entities?action=by-uris&uris=isbn:${isbn}&relatives=${encodeURIComponent(links)}`)).json()
  const edition = Object.values(entities ?? {}).find(entity => entity.type === 'edition')
  if (!edition) return null
  const work = entities[edition.claims['wdt:P629']?.[0]]
  const linked = (entity, claim) => (entity?.claims?.[claim] ?? []).map(uri => label(entities[uri])).filter(Boolean)
  const serie = entities[work?.claims?.['wdt:P179']?.[0]]
  const types = [edition, work, serie].flatMap(entity => entity?.claims?.['wdt:P31'] ?? [])
  const publisher = linked(edition, 'wdt:P123')[0] ?? ''
  const isComic = types.some(type => ['wd:Q1004', 'wd:Q14406742', 'wd:Q1760610'].includes(type))
  return {
    title: edition.claims['wdt:P1476']?.[0] ?? label(edition), authors: linked(work, 'wdt:P50'), series: label(serie),
    volume: work?.claims?.['wdt:P1545']?.[0] ?? '', publisher, year: yearIn(edition.claims['wdt:P577']?.[0]),
    kind: types.some(type => ['wd:Q8274', 'wd:Q21198342', 'wd:Q21202185'].includes(type)) ? 'manga' : detectKind([publisher], isComic),
    ark: '', isbn, image: edition.image?.url?.startsWith('/img/') ? `https://inventaire.io${edition.image.url}` : '',
  }
}

/** Titre et série en japonais : la traduction française d'abord, l'original entre parenthèses. */
async function inFrench(info) {
  if (!info) return info
  const [title, series] = await Promise.all([withFrench(info.title), withFrench(info.series)])
  return { ...info, title, series, volume: arabic(info.volume) }
}

/** Tome écrit en chiffres japonais (« 十二 ») : en chiffres ordinaires (« 12 »). */
function arabic(volume) {
  const text = String(volume ?? '').normalize('NFKC').trim()
  if (!/^[〇零一二三四五六七八九十百]+$/.test(text)) return volume
  const digit = c => '〇一二三四五六七八九'.indexOf(c === '零' ? '〇' : c)
  let total = 0
  let current = 0
  for (const c of text) {
    if (c === '百') { total += (current || 1) * 100; current = 0 }
    else if (c === '十') { total += (current || 1) * 10; current = 0 }
    else current = current * 10 + digit(c)
  }
  return String(total + current)
}

/** null = livre inconnu. Lève une erreur si un catalogue en panne empêche de conclure. */
export const findBook = async isbn => inFrench(await findInCatalogues(isbn))

async function findInCatalogues(isbn) {
  const settle = async work => (await Promise.allSettled([work]))[0]
  const bnfTask = settle(fromBnF(isbn))
  const sudocTask = settle(fromSudoc(isbn))
  // La BnF suffit presque toujours, et vite. Si elle traîne, on prend le Sudoc sans l'attendre.
  const early = await Promise.race([bnfTask, new Promise(resolve => setTimeout(resolve, 1500))])
  if (early?.value) return early.value
  const sudoc = await sudocTask
  if (sudoc.value) return sudoc.value
  const lastTasks = [settle(fromInventaire(isbn)), settle(fromOpenLibrary(isbn))]
  const results = [await bnfTask, sudoc]
  if (results[0].value) return results[0].value
  for (const task of lastTasks) {
    const result = await task
    if (result.value?.title) return result.value
    results.push(result)
  }
  const failure = results.find(result => result.status === 'rejected')
  if (failure) throw failure.reason
  return null
}

const imageLoads = url => new Promise(resolve => {
  const image = new Image()
  const timer = setTimeout(() => finish(false), 8000)
  const finish = ok => { clearTimeout(timer); resolve(ok) }
  image.onload = () => finish(image.naturalWidth > 40)
  image.onerror = () => finish(false)
  image.src = url
})

/** Adresse de la couverture, ou '' si aucune. */
export async function findCover(isbn, ark) {
  const tries = [`https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`]
  if (ark) tries.unshift(`https://catalogue.bnf.fr/couverture?appName=NE&idArk=${encodeURI(ark)}&couverture=1`)
  const checks = tries.map(async url => await imageLoads(url) ? url : '')
  checks.push(fromInventaire(isbn).then(async info => info?.image && await imageLoads(info.image) ? info.image : '').catch(() => ''))
  for (const check of checks) {
    const url = await check
    if (url) return url
  }
  return ''
}
