// Collections par marque, sans clé : LEGO (liste de Rebrickable copiée dans lego.json), ReAction (boutique Super7), Kenner et Mattel (wikis de Fandom).
import { api, englishNames, plain, fold, says, tables, column, fileOf, once } from './catalog.js'

const BRANDS = {
  lego: /\blegos?\b/,
  reaction: /\bre ?action\b|\bsuper ?7\b/,
  kenner: /\bkenner\b/,
  mattel: /\bmattel\b|\bhot ?wheels?\b|\bmatchbox\b|\bbarbies?\b|\bmonster ?high\b|\bmusclor\b|\bmaitres? de l univers\b|\bmasters of the universe\b|\bmotu\b/,
}
export const isBrand = source => source in BRANDS

// ---------- LEGO ----------
const legoSets = () => once('lego', async () => {
  const response = await fetch('lego.json', { cache: 'no-cache' })
  if (!response.ok) throw new Error(`LEGO : ${response.status}`)
  const themes = await response.json()
  return Object.entries(themes).map(([name, sets]) => ({ page: name, name: `LEGO – ${name}`, items: sets.map(([number, title, year, photo]) => {
    const short = number.replace(/-1$/, '')
    return { number, title, year: String(year), series: name, detail: `n° ${short} · ${year}`,
      file: photo ? `https://cdn.rebrickable.com/media/thumbs/sets/${/\D/.test(photo) ? photo : `${number}/${photo}.jpg`}/250x250p.jpg` : '' }
  }) }))
})

// ---------- ReAction (Super7) ----------
const SAME = [[/^(the )?munsters$/i, 'The Munsters'], [/^mighty morphin/i, 'Mighty Morphin Power Rangers'], [/^dungeons/i, 'Dungeons & Dragons'], [/^beavis/i, 'Beavis and Butt-Head'],
  [/^(godzilla|rodan|toho)\b/i, 'Toho (Godzilla)'], [/^nba\b/i, 'NBA'], [/^uswnt/i, 'USWNT'], [/^the worst\b/i, 'The Worst'], [/^jem and/i, 'Jem and the Holograms'], [/^back to the future/i, 'Back to the Future'],
  [/metaluna mutant/i, 'Metaluna Mutant'], [/^breakin/i, 'Breakin’'], [/corpse bride/i, 'Corpse Bride'], [/^powell/i, 'Powell-Peralta'], [/^toxic avenger/i, 'Toxic Avenger'], [/^motorhead/i, 'Motorhead'], [/^halloween ii/i, 'Halloween II'], [/^(gpk|garbage pail)/i, 'Garbage Pail Kids']]
function reactionSeries(title) {
  const before = title.match(/^(.*?)\s*[-–:]?\s*\bRe-?Action\b/i)?.[1] ?? title.split(/\s+(?:Supersports|Vintage Figures?|Figures?|Blind Box|Wave|W\d)\b| - /)[0]
  const name = before.replace(/\s+Super ?sports$/i, '').trim()
  return SAME.find(([pattern]) => pattern.test(name))?.[1] ?? (name || 'Autres')
}
const reactionSets = () => once('reaction', async () => {
  const get = async page => {
    const response = await fetch(`https://super7.com/collections/reaction-figures/products.json?limit=250&page=${page}`)
    if (!response.ok) throw new Error(`Super7 : ${response.status}`)
    return (await response.json()).products
  }
  const products = []
  for (let page = 1; page < 40; page += 6) {
    const answers = await Promise.all([0, 1, 2, 3, 4, 5].map(i => get(page + i)))
    products.push(...answers.flat())
    if (answers.at(-1).length < 250) break
  }
  const sets = new Map()
  for (const product of products) {
    // Les lots de plusieurs articles et les boîtes surprises entières ne sont pas des figurines à part.
    if (/\bbundle\b|blind box flat|mystery/i.test(product.title) || product.tags.includes('Bundle')) continue
    const series = reactionSeries(product.title)
    const key = fold(series)
    if (!sets.has(key)) sets.set(key, { page: key, name: `ReAction – ${series}`, items: [] })
    const cut = product.title.indexOf(' - ')
    const wave = product.title.match(/\b(?:Wave|W)\s?0*(\d+)/i)?.[1]
    const photo = product.images[0]?.src
    sets.get(key).items.push({ number: String(product.id), title: cut > 0 ? product.title.slice(cut + 3).trim() : product.title, year: '', series,
      detail: [series, wave && `vague ${wave}`].filter(Boolean).join(' · '), file: photo ? `${photo}${photo.includes('?') ? '&' : '?'}width=300` : '' })
  }
  return [...sets.values()].sort((a, b) => b.items.length - a.items.length)
})

// ---------- Kenner et Mattel ----------
const page = async (wiki, title) => (await api(wiki, { action: 'parse', page: title, prop: 'wikitext', redirects: 1 })).parse.wikitext
const linkOf = text => text.match(/\[\[(?!File:|Image:)([^\]|#]+)/i)?.[1].trim() ?? ''
const PLACEHOLDER = /not.?available|no.?(image|photo|picture)|placeholder|coming.?soon/i
const photoOf = (wiki, file) => file && !PLACEHOLDER.test(file) ? `${wiki}:${file.replace(/_/g, ' ')}` : ''

/** Image principale de la page de chaque article, quand la liste n'a pas de photo. */
async function withPhotos(wiki, items) {
  const links = [...new Set(items.filter(item => !item.file && item.link).map(item => item.link))]
  const groups = []
  for (let i = 0; i < links.length; i += 50) groups.push(links.slice(i, i + 50))
  const files = new Map()
  await Promise.all(groups.map(async group => {
    const { query } = await api(wiki, { action: 'query', titles: group.join('|'), redirects: 1, prop: 'pageimages', piprop: 'name', pilimit: 50 })
    const images = new Map(query.pages.map(p => [p.title, p.pageimage]))
    const moved = new Map([...(query.normalized ?? []), ...(query.redirects ?? [])].map(r => [r.from, r.to]))
    for (const link of group) {
      let title = link
      for (let i = 0; i < 3 && moved.has(title); i++) title = moved.get(title)
      files.set(link, images.get(title))
    }
  })).catch(error => console.warn(error))
  return items.map(({ link, ...item }) => ({ ...item, file: item.file || photoOf(wiki, files.get(link)) }))
}

/** Articles donnés en liste à puces : « *[[Page|Nom]] with… ». « keep » choisit les titres de parties. */
function bullets(text, keep = () => true) {
  const items = []
  let heading = ''
  let kept = keep('')
  for (const line of text.split('\n')) {
    const head = line.match(/^=+\s*(.+?)\s*=+\s*$/)
    if (head) { heading = plain(head[1]); kept = keep(heading); continue }
    const body = kept && line.match(/^\*+\s*(.+)$/)?.[1]
    if (!body) continue
    if (/\((cancell?ed|unreleased)/i.test(body)) continue
    const title = plain(body.replace(/\s*\(includes .*$/, '')).replace(/\s+(with|featuring) .*$/i, '').replace(/[.:]$/, '')
    if (title && title.length < 90) items.push({ number: '', title, link: linkOf(body), detail: heading })
  }
  return items
}
function galleries(wiki, text) {
  const items = []
  for (const part of text.split(/^(?==)/m)) {
    const heading = plain(part.match(/^=+\s*(.+?)\s*=+\s*$/m)?.[1] ?? '')
    for (const [, body] of part.matchAll(/<gallery[^>]*>([\s\S]*?)<\/gallery>/g)) for (const line of body.trim().split('\n')) {
      const [, file, caption = ''] = line.match(/^(?:File:|Image:)?([^|]+)\|?(.*)$/i) ?? []
      const title = plain(caption.replace(/\|?link=[^|]*$/, ''))
      if (file && title && !/mini.?comic|back$/i.test(title)) items.push({ number: '', title, detail: heading, file: photoOf(wiki, file.trim()) })
    }
  }
  return items
}
const rowsOf = (wiki, text, name, number, detail) => tables(text, true).map(row => ({ title: plain(column(row, name)), number: plain(column(row, number)).replace(/^(No\.|Item #:)\s*/i, ''),
  // Un lien au milieu du nom mène à un lieu ou un vaisseau, pas au personnage.
  link: /^\s*\[\[/.test(column(row, name)) ? linkOf(column(row, name)) : '', file: photoOf(wiki, Object.values(row).map(fileOf).find(Boolean)), detail: detail(row) })).filter(item => item.title && !/^[-–?]+$|^(tba|n\/a|unknown)$/i.test(item.title))

const starWars = title => async () => {
  const rows = rowsOf('starwars', await page('starwars', title), /^action figure/, /^product no/, row => plain(column(row, /^debut year/)))
  return withPhotos('starwars', rows.map(row => ({ ...row, detail: ['Kenner', row.number && `n° ${row.number}`, row.detail].filter(Boolean).join(' · ') })))
}
const alien = title => async () => withPhotos('avp', bullets(await page('avp', title), head => /^(series|other|alien vs|aliens vs|mail|figures|vehicles|accessories)/i.test(head) && !/^other media/i.test(head)))
const jurassic = (...titles) => async () => (await Promise.all(titles.map(async title => withPhotos('jurassicpark',
  bullets(await page('jurassicpark', title), head => !/^(see|trivia|reference|external|gallery|note|cancel|unreleased|source)/i.test(head)))))).flat()

const KENNER = [
  ['Star Wars (1978-1979)', starWars('Star Wars (Kenner toy line)')],
  ['L’Empire contre-attaque – Star Wars', starWars('Star Wars: The Empire Strikes Back (toy line)')],
  ['Le Retour du Jedi – Star Wars', starWars('Star Wars: Return of the Jedi (toy line)')],
  ['The Power of the Force 1985 – Star Wars', starWars('Star Wars: The Power of the Force (1985 toy line)')],
  ['Droids – Star Wars', starWars('Star Wars: Droids (toy line)')],
  ['Ewoks – Star Wars', starWars('Star Wars: Ewoks (toy line)')],
  ['The Real Ghostbusters (SOS Fantômes)', async () => {
    const text = (await page('ghostbusters', 'Kenner The Real Ghostbusters Toy Line')).split(/^===\s*Unreleased Toys/m)[0]
    return withPhotos('ghostbusters', rowsOf('ghostbusters', text, /^item name/, /^proof/, row => plain(column(row, /^proof/)).replace('Item #:', 'n° ').replace(/\s+/g, ' ').trim()))
  }],
  ['M.A.S.K.', async () => {
    const text = (await page('mask', 'M.A.S.K. (toyline)')).split(/^==\s*2025/m)[0]
    return withPhotos('mask', text.split(/^(?===[^=])/m).flatMap(part => {
      const year = part.match(/^==\s*(\d{4})/)?.[1]
      return year ? rowsOf('mask', part, /^vehicle|^playset|^set$|^adventure/, /^number/, row => [year, plain(column(row, /^action figure/))].filter(Boolean).join(' · ')) : []
    }))
  }],
  ['Aliens', alien('Aliens (Kenner)')],
  ['Predator', alien('Predator (Kenner)')],
  ['Jurassic Park', jurassic('Jurassic Park Series 1', 'Jurassic Park Series 2')],
  ['Le Monde perdu – Jurassic Park', jurassic('The Lost World Series 1', 'The Lost World Series 2')],
  ['Chaos Effect – Jurassic Park', jurassic('Jurassic Park: Chaos Effect (toyline)')],
]

const byYear = (wiki, year, brand) => async () => {
  const text = await page(wiki, `List of ${year} ${brand}`)
  let rows = rowsOf(wiki, text, /^(model name|car name|casting|name)/, /^(toy|series no|man|model$|model )/, row => plain(column(row, /^(series$|series name|sub series$|world segment)/)))
  // 1997 et 1998 : un modèle de ligne « {{List0000…|n°|rang|nom|série|…}} » suivi de sa photo. 1970 à 1973 : de simples galeries.
  if (!rows.length) rows = [...text.matchAll(/\{\{List0\w+\|([^|]*)\|[^|]*\|((?:\[\[[^\]]*\]\]|[^|{}])*)\|([^|}]*)[^}]*\}\}([^{]*)/g)].map(([, number, name, series, rest]) => ({ number: number.trim(), title: plain(name), detail: plain(series), file: photoOf(wiki, fileOf(rest)) })).filter(row => row.title)
  if (!rows.length) rows = galleries(wiki, text)
  return rows.filter(row => !/planned release/i.test(row.title)).map(row => ({ ...row, year, detail: [brand, row.number && `n° ${row.number}`, row.detail?.replace(new RegExp(`^${year} `), ''), year].filter(Boolean).join(' · ') }))
}
const years = (wiki, brand) => () => once(`années/${wiki}`, async () => (await api(wiki, { action: 'query', list: 'allpages', apprefix: 'List of ', aplimit: 500 })).query.allpages
  .map(p => p.title.match(new RegExp(`^List of (\\d{4}) ${brand}$`))?.[1]).filter(Boolean).map(year => [`${brand} ${year}`, byYear(wiki, year, brand)]))
/** Pages d'une ou plusieurs catégories, chacune avec son image. */
const category = (wiki, ...names) => async () => {
  const items = new Map()
  for (const name of names) {
    let more = {}
    do {
      const data = await api(wiki, { action: 'query', generator: 'categorymembers', gcmtitle: `Category:${name}`, gcmnamespace: 0, gcmlimit: 50, prop: 'pageimages', piprop: 'name', pilimit: 50, ...more })
      for (const p of data.query?.pages ?? []) items.set(p.title, { number: '', title: p.title.replace(/ \(doll assortment\)$/, ''), detail: 'Mattel', file: photoOf(wiki, p.pageimage) })
      more = data.continue
    } while (more)
  }
  return [...items.values()].sort((a, b) => a.title.localeCompare(b.title, 'fr', { numeric: true }))
}
const barbie = (name, ...names) => [`Barbie – ${name}`, category('barbie', ...names)]
const MATTEL = {
  'Hot Wheels': years('hotwheels', 'Hot Wheels'),
  Matchbox: years('matchbox', 'Matchbox'),
  Barbie: async () => [barbie('Toutes les poupées', 'Dolls', 'Barbie Dolls'), barbie('Fashionistas', 'Barbie Fashionistas Dolls', 'Fashionistas Dolls', 'Ken Fashionistas Dolls'),
    barbie('Poupées du monde', 'Dolls of the World Dolls'), barbie('Célébrités', 'Celebrity Dolls'), barbie('Bob Mackie', 'Bob Mackie Dolls'),
    barbie('The Look', 'The Barbie Look Collection Dolls'), barbie('Barbie and the Rockers', 'Barbie and the Rockers Dolls'), barbie('Collector', 'Collector Edition')],
  'Monster High': async () => [['Monster High – Gammes de poupées', category('monsterhigh', 'Doll assortments')]],
  'Les Maîtres de l’Univers': async () => [
    ['Les Maîtres de l’Univers (années 80)', async () => withPhotos('he-man', bullets(await page('he-man', 'Masters of the Universe (classic toyline)'), head => /^wave/i.test(head)))],
    ['Les Maîtres de l’Univers Origins', async () => galleries('he-man', await page('he-man', 'Masters of the Universe Origins'))]],
}
const MATTEL_WORDS = { 'Hot Wheels': /\bhot ?wheels?\b/, Matchbox: /\bmatchbox\b/, Barbie: /\bbarbies?\b/, 'Monster High': /\bmonster ?high\b/, 'Les Maîtres de l’Univers': /\bmusclor\b|\bmaitres? de l univers\b|\bmasters of the universe\b|\bmotu\b/ }

const itemsOf = (source, name, load) => once(`${source}/${name}`, async () => (await load()).map(item => ({ year: '', ...item, series: name })))
const mattelEntry = async name => {
  const line = Object.keys(MATTEL).find(key => name.startsWith(key))
  return line && (await MATTEL[line]()).find(([title]) => title === name)
}

// ---------- Pour catalog.js ----------
const show = (source, set, hits = [], named = 1) => ({ source, name: set.name, count: set.items?.length ?? 0, named, hits: named ? [] : [...new Set(hits)], file: set.items?.find(i => i.file)?.file ?? '',
  catalog: { source, pages: [set.page], series: '' } })
function pick(source, sets, terms) {
  return sets.map(set => {
    const named = says(set.name, terms)
    return { set, named, hits: named ? [] : set.items.filter(item => says(`${set.name} ${item.title} ${item.number}`, terms)).map(item => item.title) }
  }).filter(({ set, named, hits }) => set.items.length && (named || hits.length))
    .sort((a, b) => b.named - a.named || (a.named ? 0 : b.hits.length - a.hits.length)).slice(0, terms.length ? 40 : 250).map(({ set, named, hits }) => show(source, set, hits, named ? 1 : 0))
}

/** Rien sous ce nom : on essaie le titre anglais (« tortues ninja » → « Teenage Mutant Ninja Turtles »). */
async function inEnglish(source, sets, terms) {
  const found = pick(source, sets, terms)
  if (found.length || !terms.length) return found
  for (const name of await englishNames(terms.join(' ')).catch(() => [])) {
    const more = pick(source, sets, fold(name).split(' '))
    if (more.length) return more
  }
  return found
}

/** Gammes Mattel à ouvrir : Hot Wheels par année, Barbie par thème… */
export const isMattelLine = name => name in MATTEL
export const mattelLine = async name => (await MATTEL[name]()).map(([title]) => show('mattel', { page: title, name: title }))

/** Recherche dans une marque ; null si le texte n'en nomme aucune. */
export async function searchBrand(all) {
  const source = Object.keys(BRANDS).find(key => BRANDS[key].test(all))
  if (!source || /\bfunko\b/.test(all)) return null
  const FRENCH = { chateau: 'castle', chateaux: 'castle', ville: 'city', espace: 'space', noel: 'christmas', dinosaures: 'jurassic' }
  const clean = text => text.replace(/\b(figurines?|jouets?|poupees?|voitures?|sets?|boites?|collections?|figures?|mattel)\b/g, ' ').trim().split(/\s+/).filter(Boolean)
  if (source !== 'mattel') {
    const terms = clean(all.replace(BRANDS[source], ' '))
    if (source === 'lego') terms.forEach((term, i) => { terms[i] = FRENCH[term] ?? term })
    if (source !== 'kenner') return { found: await inEnglish(source, await (source === 'lego' ? legoSets() : reactionSets()), terms) }
    const answers = await Promise.allSettled(KENNER.map(async ([name, load]) => ({ page: name, name: `Kenner – ${name}`, items: await itemsOf('kenner', name, load) })))
    const sets = answers.flatMap(a => a.value ?? [])
    if (!sets.length) throw answers[0].reason
    return { found: await inEnglish(source, sets, terms) }
  }
  const line = Object.keys(MATTEL).find(key => MATTEL_WORDS[key].test(all))
  if (!line) return { lines: Object.keys(MATTEL), hint: 'Choisissez une marque de Mattel.' }
  const terms = clean(all.replace(MATTEL_WORDS[line], ' '))
  const entries = await mattelLine(line)
  if (!terms.length) return { found: entries }
  const named = entries.filter(set => says(set.name, terms))
  if (named.length) return { found: named }
  // Un modèle précis se cherche dans les gammes, sauf pour les petites voitures : il faudrait ouvrir plus de 50 années.
  if (/^(Hot Wheels|Matchbox)$/.test(line)) return { found: entries }
  const sets = await Promise.all((await MATTEL[line]()).map(async ([name, load]) => ({ page: name, name, items: await itemsOf('mattel', name, load) })))
  return { found: pick('mattel', sets, terms) }
}

export async function brandItems({ source, pages: [name] }) {
  if (source === 'lego' || source === 'reaction') return (await (source === 'lego' ? legoSets() : reactionSets())).find(set => set.page === name)?.items ?? []
  const entry = source === 'kenner' ? KENNER.find(([title]) => title === name) : await mattelEntry(name)
  return entry ? itemsOf(source, name, entry[1]) : []
}
