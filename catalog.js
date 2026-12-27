// Catalogues de collections, sans clé : listes Funko Pop! (Funko Wiki), Labubu de POP MART (The Monsters Wiki) et Monchhichi (site officiel européen).
// Les marques (LEGO, ReAction, Kenner, Mattel) sont dans brands.js.
import { isBrand, isMattelLine, mattelLine, searchBrand, brandItems } from './brands.js'
const WIKIS = { funko: 'funko', popmart: 'labubu' }

/** Une panne passagère du wiki est courante : on réessaie une fois. */
export async function api(source, params) {
  try { return await ask(source, params) } catch {
    await new Promise(resolve => setTimeout(resolve, 900))
    return ask(source, params)
  }
}
async function ask(source, params) {
  const response = await fetch(`https://${WIKIS[source] ?? source}.fandom.com/api.php?${new URLSearchParams({ format: 'json', formatversion: 2, origin: '*', ...params })}`)
  if (!response.ok) throw new Error(`Catalogue : ${response.status}`)
  const data = await response.json()
  if (data.error) throw new Error(`Catalogue : ${data.error.code}`)
  return data
}

export const fold = text => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
/** Texte simple d'un passage de wiki. */
export function plain(text) {
  const box = document.createElement('textarea')
  box.innerHTML = text.replace(/<ref[\s\S]*?(<\/ref>|\/>)/g, '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '')
    .replace(/\[\[(?:File|Image):[^\]]*\]\]/gi, '').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/\[https?:\S+ ?([^\]]*)\]/g, '$1')
    .replace(/\{\{[^}]*\}\}/g, '').replace(/'{2,}/g, '')
  return box.value.replace(/\s+/g, ' ').trim()
}
export const fileOf = text => text.match(/\[\[(?:File|Image):\s*([^\]|]+)/i)?.[1].trim() ?? ''

/** Tableaux d'une page de wiki : [{ colonne: contenu }], cellules fusionnées en hauteur comprises. « marked » : les titres sont les lignes faites de « ! ». */
export function tables(wikitext, marked = false) {
  const rows = []
  for (const [, body] of wikitext.matchAll(/^\{\|[^\n]*\n([\s\S]*?)^\|\}/gm)) {
    let heads = null
    let spans = []
    for (const part of body.split(/^\|-[^\n]*$/m)) {
      const cells = []
      for (const line of part.split('\n')) {
        if (/^\|\+/.test(line)) continue
        if (/^[|!]/.test(line)) cells.push(...line.slice(1).split(line[0] === '!' ? /!!|\|\|/ : /\|\|/))
        else if (cells.length) cells[cells.length - 1] += `\n${line}`
      }
      if (!cells.length) continue
      const isHead = marked && cells.length > 1 && !/^\|(?!\+)/m.test(part)
      const row = []
      for (let i = 0; cells.length || spans[i]; i++) {
        if (spans[i]) { row[i] = spans[i].text; if (!--spans[i].left) spans[i] = null; continue }
        let text = cells.shift()
        const bar = text.match(/^([^|[{]*=[^|[{]*)\|/)
        if (bar) text = text.slice(bar[0].length)
        row[i] = text
        const down = Number(bar?.[1].match(/rowspan\s*=\s*"?(\d+)/i)?.[1])
        if (down > 1) spans[i] = { text, left: down - 1 }
      }
      const names = row.map(cell => fold(plain(cell)))
      if (marked ? isHead : names.some(name => /^image/.test(name)) || (!heads && names.some(name => /^(series|release year)/.test(name)))) { heads = names; spans = []; continue }
      if (heads) rows.push(Object.fromEntries(heads.map((head, i) => [head, row[i] ?? ''])))
    }
  }
  return rows
}

export const column = (row, pattern) => Object.entries(row).find(([head]) => pattern.test(head))?.[1] ?? ''

/** Figurines d'une gamme Funko : [{ number, title, file, year, series }]. */
export function funkoRows(wikitext) {
  return tables(wikitext).map(row => {
    const number = plain(column(row, /^(number|)$/)).replace(/^#/, '')
    const title = plain(column(row, /name$|^pop( figure)?$|^pop player/) || column(row, /^(pop|name|item)/))
    const series = plain(column(row, /series|^license$|^set$|^team$/)).replace(/^Shonen Jump /, '')
    return { number, title, file: fileOf(column(row, /^image/)), year: plain(column(row, /year|^figure release|^release/)).match(/\d{4}/)?.[0] ?? '', series }
  }).filter(row => row.title && !/^\(?(dne|tba|tbd|n\/a|unknown|\?+)\)?$/i.test(row.title))
}

/** Labubu : les séries en plusieurs pièces, puis les figurines et les poupées vendues seules. */
export function monsterSets(pages) {
  const sets = []
  const single = { Figurine: [], Doll: [] }
  for (const { title, text } of pages) {
    const year = text.match(/\| *released *=[^\n]*?(\d{4})/)?.[1] ?? ''
    const items = []
    const add = (name, file) => { if (name && !items.some(i => fold(i.title) === fold(name))) items.push({ number: '', title: name, file, year, series: title }) }
    const titles = [...text.matchAll(/^=+ *([^=\n]+?) *=+ *$/gm)]
    titles.forEach((head, i) => {
      if (!/^(characters|(secret|regular|special) editions?)$/i.test(head[1])) return
      const part = text.slice(head.index, titles[i + 1]?.index)
      const secret = /^secret/i.test(head[1]) ? ' (secrète)' : ''
      for (const [, body] of part.matchAll(/<gallery[^>]*>([\s\S]*?)<\/gallery>/g)) for (const line of body.trim().split('\n')) {
        const [, file, caption = ''] = line.match(/^(?:File:|Image:)?([^|]+)\|?(.*)$/) ?? []
        if (!file) continue
        const name = plain(caption.replace(/\|?link=[^|]*$/, '')) || file.replace(/\.\w+$/, '').split('-').at(-1)
        add(name, file.trim())
      }
      const alone = secret && fileOf(part)
      if (alone && !items.some(item => fold(item.file) === fold(alone))) {
        const name = alone.replace(/\.\w+$/, '').split('-').at(-1).replace(/_/g, ' ').trim()
        if (!items.some(item => fold(item.title) === fold(name))) add(name + secret, alone)
      }
    })
    if (items.length > 1) sets.push({ page: title, name: `Labubu – ${title.replace('/', ' : ')}`, items })
    else {
      const type = text.match(/\| *type *= *(Figurine|Doll) *$/m)?.[1]
      const file = text.match(/\| *image1 *= *([^\n|]+)/)?.[1].trim()
      if (type && file) single[type].push({ number: '', title: title.replace('/', ' : '), file, year, series: title })
    }
  }
  for (const [type, name] of [['Figurine', 'Labubu – Figurines vendues seules'], ['Doll', 'Labubu – Poupées']]) if (single[type].length) sets.push({ page: `#${type}`, name, items: single[type] })
  return sets
}

// Chaque liste n'est demandée qu'une fois par ouverture de l'app ; une erreur n'est pas gardée.
const kept = new Map()
export const once = (key, load) => {
  if (!kept.has(key)) kept.set(key, load().catch(error => { kept.delete(key); throw error }))
  return kept.get(key)
}
const members = (source, category) => once(`liste/${category}`, async () => (await api(source, { action: 'query', list: 'categorymembers', cmtitle: `Category:${category}`, cmnamespace: 0, cmlimit: 500 })).query.categorymembers.map(p => p.title))
const funkoLines = () => members('funko', 'Pop! Categories')
const funkoLine = page => once(`funko/${page}`, async () => funkoRows((await api('funko', { action: 'parse', page, prop: 'wikitext' })).parse.wikitext)
  .map(row => ({ ...row, line: page, series: row.series || page.replace('Pop! ', '') })))
const monsters = () => once('labubu', async () => {
  const titles = await members('popmart', 'Collectibles')
  const groups = []
  for (let i = 0; i < titles.length; i += 40) groups.push(titles.slice(i, i + 40))
  const answers = await Promise.all(groups.map(group => api('popmart', { action: 'query', titles: group.join('|'), prop: 'revisions', rvprop: 'content', rvslots: 'main' })))
  return monsterSets(answers.flatMap(a => a.query.pages).map(p => ({ title: p.title, text: p.revisions?.[0]?.slots?.main?.content ?? '' })))
})

const monchhichis = () => once('monchhichi', async () => {
  const get = async path => {
    const response = await fetch(`https://monchhichi.eu/wp-json/wp/v2/${path}`)
    if (!response.ok) throw new Error(`Monchhichi : ${response.status}`)
    return response.json()
  }
  const [posts, categories] = await Promise.all([get('posts?per_page=100&_fields=id,title,categories,_links,_embedded&_embed=wp:featuredmedia'), get('categories?per_page=100&_fields=id,name')])
  const sizes = new Map(categories.map(c => [c.id, c.name.match(/^(\d+) CM/i)?.[1]]))
  return posts.map(post => {
    const photo = post._embedded?.['wp:featuredmedia']?.[0]
    const size = post.categories.map(id => sizes.get(id)).find(Boolean)
    // La référence du fabricant est au début du nom de la photo.
    const code = photo?.source_url?.match(/\/(\d{6})[^/]*$/)?.[1] ?? ''
    return { number: code || String(post.id), title: plain(post.title.rendered), year: '', series: 'Monchhichi',
      file: photo?.media_details?.sizes?.medium?.source_url ?? photo?.source_url ?? '', detail: [size && `${size} cm`, code && `réf. ${code}`].filter(Boolean).join(' · ') || 'Monchhichi' }
  }).sort((a, b) => a.title.localeCompare(b.title))
})

// « Stranger Things (Series 1) » et « Stranger Things » vont ensemble.
const seriesName = text => text.replace(/\s*\(series \d+\)$/i, '')
const seriesKey = text => fold(seriesName(text))
const linesWith = async (text, loose = false) => {
  const find = async srsearch => (await api('funko', { action: 'query', list: 'search', srsearch, srlimit: 100, srprop: '' })).query.search.map(p => p.title)
  // L'expression exacte évite d'ouvrir de grandes listes pour rien ; « loose » cherche les mots séparés.
  const words = text.replace(/"/g, '')
  const [lines, titles] = await Promise.all([funkoLines(), find(loose ? words : `"${words}"`)])
  const found = titles.filter(t => lines.includes(t))
  const named = lines.filter(t => fold(t).includes(fold(text)))
  return [...new Set([...named, ...found])].slice(0, 14)
}

// Un mot peut être collé dans le catalogue ou dans la recherche : « Spider-Man », « spiderman ».
export const says = (text, terms) => { const spaced = fold(text); const tight = spaced.replace(/ /g, ''); return terms.every(t => spaced.includes(t) || tight.includes(t)) }
/** Lignes sans doublon, chacune avec sa référence ; deux variantes du même numéro se distinguent par leur photo. */
function withRefs(source, rows) {
  const seen = new Map()
  for (const row of rows) {
    const ref = [source, row.line ?? row.series, row.number, fold(row.title)].join('|')
    const key = !seen.has(ref) || seen.get(ref).file === row.file ? ref : `${ref}|${fold(row.file)}`
    if (!seen.has(key)) seen.set(key, row)
  }
  return [...seen].map(([ref, row]) => ({ ...row, ref }))
}

function group(rows, terms) {
  const sets = new Map()
  for (const row of rows) {
    const key = seriesKey(row.series)
    if (!sets.has(key)) sets.set(key, { source: 'funko', name: seriesName(row.series), items: [], hits: [], pages: new Set() })
    const set = sets.get(key)
    set.items.push(row)
    set.pages.add(row.line)
    if (terms.length && says(`${row.title} ${row.series}`, terms)) set.hits.push(row.title)
  }
  return [...sets.values()].map(set => ({ ...set, named: terms.length > 0 && says(set.name, terms) }))
}
const describe = set => ({ source: set.source, name: set.source === 'funko' ? `Funko Pop – ${set.name}` : set.name, count: withRefs(set.source, set.items).length, named: set.named ? 1 : 0, hits: set.named ? [] : [...new Set(set.hits ?? [])],
  file: set.items.find(i => i.file)?.file ?? '', catalog: { source: set.source, pages: set.page ? [set.page] : [...set.pages], series: set.page ? '' : set.name } })

/** Séries d'une gamme Funko, les plus grandes d'abord. */
export async function lineCollections(page) {
  if (isMattelLine(page)) return mattelLine(page)
  return group(await funkoLine(page), []).sort((a, b) => b.items.length - a.items.length).map(describe)
}

async function funkoSearch(text) {
  const terms = fold(text).split(' ')
  for (const loose of [false, true]) {
    const rows = (await Promise.all((await linesWith(text, loose)).map(funkoLine))).flat()
    const found = group(rows, terms).filter(set => set.named || set.hits.length)
    if (found.length) return found.sort((a, b) => b.named - a.named || (a.named ? b.items.length - a.items.length : b.hits.length - a.hits.length)).slice(0, 40).map(describe)
  }
  return []
}
async function monsterSearch(terms) {
  return (await monsters()).map(set => ({ ...set, source: 'popmart', hits: terms.length ? set.items.map(i => i.title).filter(t => says(t, terms)) : [],
    named: says(set.name, terms) })).filter(set => set.named || set.hits.length)
    .sort((a, b) => b.named - a.named || b.items.length - a.items.length).map(describe)
}

/** Titre anglais d'une licence tapée en français : « La Reine des neiges » → « Frozen ». */
export async function englishNames(text) {
  const response = await fetch(`https://www.wikidata.org/w/api.php?${new URLSearchParams({ action: 'wbsearchentities', search: text, language: 'fr', uselang: 'en', limit: 5, format: 'json', origin: '*' })}`)
  if (!response.ok) return []
  const names = (await response.json()).search.map(e => e.display?.label?.value ?? e.label ?? '').map(name => name.replace(/ \(.*\)$/, ''))
  return [...new Set(names)].filter(name => name && fold(name) !== fold(text)).slice(0, 2)
}

/** Cherche des collections. Renvoie { lines } (gammes Funko à ouvrir) ou { found }. */
export async function searchCollections(text) {
  const all = fold(text)
  const wantsMart = /\b(pop ?mart|labubu|the monsters)\b/.test(all)
  if (/\bmonc?h+ic+h+is?\b/.test(all) || all === 'kiki') {
    const terms = all.replace(/\bmonc?h+ic+h+is?\b|\bkiki\b|\b(figurines?|poupees?|peluches?|collections?)\b/g, ' ').trim().split(/\s+/).filter(Boolean)
    const items = await monchhichis()
    const hits = terms.length ? items.map(i => i.title).filter(t => says(t, terms)) : []
    return { found: [describe({ source: 'monchhichi', page: 'Monchhichi', name: 'Monchhichi', items, hits, named: !hits.length })] }
  }
  const brand = await searchBrand(all)
  if (brand) return brand
  const wantsFunko = /\bfunko\b/.test(all)
  const rest = all.replace(/\b(pop ?mart|the monsters|labubu|funko|pops?|figurines?|collections?)\b/g, ' ').replace(/\s+/g, ' ').trim()
  if (!rest) return wantsMart ? { found: await monsterSearch([]) } : { lines: (await funkoLines()).filter(t => t !== 'Pop! ConventionExclusive.com') }
  const run = async words => {
    const parts = await Promise.allSettled([wantsMart && !wantsFunko ? [] : funkoSearch(words), wantsFunko && !wantsMart ? [] : monsterSearch(words.split(' '))])
    const sets = parts.flatMap(p => p.value ?? [])
    const failed = parts.find(p => p.status === 'rejected')
    if (!sets.length && failed) throw failed.reason
    return sets
  }
  const found = await run(rest)
  // Aucune collection de ce nom : on essaie le titre anglais ou l'écriture exacte (« spiderman » → « Spider-Man »).
  if (!found.some(set => says(set.name, rest.split(' ')))) for (const name of await englishNames(rest).catch(() => [])) {
    const more = await run(fold(name)).catch(() => [])
    for (const set of more) if (!found.some(f => f.name === set.name)) found.push(set)
  }
  found.sort((a, b) => (b.named ?? 0) - (a.named ?? 0))
  return { found, onlyMart: wantsMart }
}

/** Toutes les gammes où figure cette série, pour que la collection soit complète. */
export async function completeCatalog(catalog) {
  if (catalog.source !== 'funko') return catalog
  const pages = [...new Set([...catalog.pages, ...await linesWith(catalog.series)])]
  const rows = (await Promise.all(pages.map(funkoLine))).flat().filter(row => seriesKey(row.series) === seriesKey(catalog.series))
  // La gamme qui compte le plus de figurines passe en premier.
  const size = page => rows.filter(row => row.line === page).length
  return { ...catalog, pages: [...new Set(rows.map(row => row.line))].sort((a, b) => size(b) - size(a)) }
}

/** Objets d'une collection : [{ ref, title, file, detail, year }]. « ref » relie un objet possédé à sa ligne du catalogue. */
export async function collectionItems(catalog) {
  const rows = catalog.source === 'funko'
    ? (await Promise.all(catalog.pages.map(funkoLine))).flat().filter(row => seriesKey(row.series) === seriesKey(catalog.series))
    : isBrand(catalog.source) ? await brandItems(catalog)
    : catalog.source === 'monchhichi' ? await monchhichis()
    : (await monsters()).filter(set => catalog.pages.includes(set.page)).flatMap(set => set.items)
  return withRefs(catalog.source, rows).map(row => ({ ref: row.ref, title: row.title, file: row.file, year: row.year,
    detail: row.detail || [row.line ? `${row.line}${row.number ? ` n° ${row.number}` : ''}` : 'POP MART', row.year].filter(Boolean).join(' · ') }))
}

const urls = new Map()
/** Adresses des photos, par paquets de 50 : nom de fichier → adresse. */
export async function pictures(source, files) {
  const name = file => { const text = file.replace(/_/g, ' ').trim(); return text[0].toUpperCase() + text.slice(1) }
  const wanted = [...new Set(files.filter(Boolean))]
  if (source === 'kenner' || source === 'mattel') {
    // Ces marques puisent dans plusieurs wikis : la photo s'écrit « wiki:fichier ».
    const wikis = Map.groupBy ? Map.groupBy(wanted, file => file.split(':')[0]) : wanted.reduce((map, file) => map.set(file.split(':')[0], [...(map.get(file.split(':')[0]) ?? []), file]), new Map())
    const parts = await Promise.all([...wikis].map(async ([wiki, list]) => {
      const found = await pictures(wiki, list.map(file => file.slice(wiki.length + 1)))
      return Object.entries(found).map(([file, url]) => [`${wiki}:${file}`, url])
    }))
    return Object.fromEntries(parts.flat())
  }
  if (['lego', 'reaction', 'monchhichi'].includes(source)) return Object.fromEntries(wanted.map(file => [file, file]))
  const missing = wanted.filter(file => !urls.has(`${source}/${file}`))
  const groups = []
  for (let i = 0; i < missing.length; i += 50) groups.push(missing.slice(i, i + 50))
  await Promise.all(groups.map(async list => {
    const { query } = await api(source, { action: 'query', titles: list.map(file => `File:${file}`).join('|'), prop: 'imageinfo', iiprop: 'url', iiurlwidth: 300 })
    const byName = new Map((query.pages ?? []).map(p => [p.title.replace(/^[^:]+:/, ''), p.imageinfo?.[0]?.thumburl ?? p.imageinfo?.[0]?.url ?? '']))
    for (const file of list) urls.set(`${source}/${file}`, byName.get(name(file)) ?? '')
  }))
  return Object.fromEntries(wanted.map(file => [file, urls.get(`${source}/${file}`) ?? '']))
}
