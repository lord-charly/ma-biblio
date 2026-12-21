// Recherche de films et de séries TV, sans clé ni compte :
// Wikipédia en français pour le titre, l'année et le réalisateur, le catalogue iTunes pour l'affiche.

const fold = text => String(text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const IS = {
  film: /^(court-|moyen-|long-)?(métrage|film)\b|\bfilm (d['’]|de |du |des |réalisé|américain|français|britannique|japonais|italien|espagnol|allemand|belge|canadien|franco|sud-coréen|coréen|indien|chinois)/i,
  tv: /^(?!saison)(.*)(série (télévisée|d['’]animation|animée|de télévision)|feuilleton|sitcom|mini-série|anime)/i,
}

async function getJSON(url, signal) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`${response.status}`)
  return response.json()
}

/** « Intouchables (film) » → « Intouchables » */
const cleanTitle = title => title.replace(/\s*\((film|série|téléfilm|feuilleton|anime|mini-série|sitcom)[^)]*\)$/i, '')
const yearIn = text => text.match(/\b(18|19|20)\d{2}\b/)?.[0] ?? ''
const peopleIn = text => text.match(/(?:\bde |\bd['’]|réalisée? par |créée? par )([A-ZÀ-Ý][^,(]*?)(?=,| sorti| et sorti| \(|$)/)?.[1]
  .split(/ et |, /).map(name => name.trim()).filter(Boolean) ?? []

async function fromWikipedia(text, type, signal) {
  const hint = type === 'film' ? 'film' : 'série télévisée'
  const pages = []
  for (const query of [text, `${text} ${hint}`]) {
    const url = 'https://fr.wikipedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrlimit=15&prop=description|pageprops&ppprop=wikibase_item&gsrsearch=' + encodeURIComponent(query)
    const data = await getJSON(url, signal)
    pages.push(...Object.values(data.query?.pages ?? {}).sort((a, b) => a.index - b.index))
  }
  const seen = new Set()
  return pages.filter(page => IS[type].test(page.description ?? '') && !seen.has(page.pageid) && seen.add(page.pageid))
    .map(page => ({ title: cleanTitle(page.title), year: yearIn(page.description), authors: peopleIn(page.description), cover: '', wikidata: page.pageprops?.wikibase_item ?? '' }))
}

const itunes = (term, extra, signal) => getJSON(`https://itunes.apple.com/search?country=fr&limit=50&${extra}&term=${encodeURIComponent(term)}`, signal)
  .then(data => data.results ?? [])
const bigArt = (url, size) => url?.replace(/\/\d+x\d+bb\./, `/${size}bb.`) ?? ''
// « Breaking Bad, Saison 2 (VF) » → « Breaking Bad »
const showName = result => result.artistName || result.collectionName.replace(/,? (saison|season) \d+.*$/i, '')

async function fromItunes(text, type, signal) {
  if (type === 'film') {
    const found = (await itunes(text, 'media=all', signal)).filter(r => r.kind === 'feature-movie')
    return found.map(r => ({ title: r.trackName.replace(/\s*\((VF|VOST|VOSTFR)\)$/i, ''), year: (r.releaseDate ?? '').slice(0, 4), authors: r.artistName ? [r.artistName] : [], cover: bigArt(r.artworkUrl100, '600x900') }))
  }
  const seasons = await itunes(text, 'media=tvShow&entity=tvSeason', signal)
  const shows = new Map()
  for (const r of seasons) {
    const name = showName(r)
    const year = (r.releaseDate ?? '').slice(0, 4)
    const known = shows.get(fold(name))
    if (!known) shows.set(fold(name), { title: name, year, authors: [], cover: bigArt(r.artworkUrl100, '600x600') })
    else if (year && year < known.year) known.year = year
  }
  return [...shows.values()]
}

/** Affiches des pages Wikipédia en anglais, par fiche Wikidata : { Q123: url }. */
export async function postersFor(qids, signal) {
  const ids = [...new Set(qids.filter(Boolean))].slice(0, 50)
  if (!ids.length) return {}
  const data = await getJSON(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&origin=*&props=sitelinks&sitefilter=enwiki&ids=${ids.join('|')}`, signal)
  const byTitle = {}
  for (const [qid, entity] of Object.entries(data.entities ?? {})) {
    const title = entity.sitelinks?.enwiki?.title
    if (title) byTitle[title] = qid
  }
  if (!Object.keys(byTitle).length) return {}
  const pages = await getJSON('https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&prop=pageimages&piprop=thumbnail&pithumbsize=600&pilicense=any&pilimit=50&titles=' + encodeURIComponent(Object.keys(byTitle).join('|')), signal)
  const asked = Object.fromEntries((pages.query?.normalized ?? []).map(n => [n.to, n.from]))
  const posters = {}
  for (const page of Object.values(pages.query?.pages ?? {})) {
    const qid = byTitle[asked[page.title] ?? page.title]
    if (qid && page.thumbnail?.source) posters[qid] = page.thumbnail.source.split('?')[0]
  }
  return posters
}

/** Films (type « film ») ou séries TV (type « tv ») qui correspondent au texte. */
export async function searchMedia(text, type, signal) {
  const [wiki, store] = await Promise.allSettled([fromWikipedia(text, type, signal), fromItunes(text, type, signal)])
  if (wiki.status === 'rejected' && store.status === 'rejected') throw wiki.reason
  const results = wiki.value ?? []
  const titles = new Set(results.map(r => fold(r.title)))
  // L'affiche trouvée dans iTunes complète le résultat Wikipédia du même titre.
  for (const r of store.value ?? []) {
    const twin = results.find(w => fold(w.title) === fold(r.title) && (!w.year || !r.year || Math.abs(w.year - r.year) <= 1))
    if (twin) { twin.cover ||= r.cover; if (!twin.authors.length) twin.authors = r.authors }
    else if (!titles.has(fold(r.title))) { titles.add(fold(r.title)); results.push(r) }
  }
  const shown = results.slice(0, 12)
  // Apple ne trouve presque plus de films : les affiches viennent surtout de Wikipédia en anglais.
  if (type === 'film') {
    try {
      const posters = await postersFor(shown.filter(r => !r.cover).map(r => r.wikidata), signal)
      for (const r of shown) r.cover ||= posters[r.wikidata] ?? ''
    } catch (error) { if (error.name === 'AbortError') throw error }
  }
  return shown
}

/** Cherche l'affiche d'un titre choisi (quand Wikipédia n'en donne pas). */
export async function findPoster(info, type) {
  try {
    if (type === 'film' && info.wikidata) {
      const url = (await postersFor([info.wikidata]))[info.wikidata]
      if (url) return url
    }
    const found = await fromItunes(info.title, type)
    const key = fold(info.title)
    const same = found.filter(r => fold(r.title) === key)
    const best = same.find(r => info.year && r.year === String(info.year)) ?? same[0]
      ?? (type === 'film' ? found.find(r => fold(r.title).startsWith(key)) : undefined)
    return best?.cover ?? ''
  } catch { return '' }
}

/** Date de sortie au cinéma (AAAA-MM-JJ) : en France si connue, sinon aux États-Unis, sinon la première. */
export async function releaseDate(qid) {
  const data = await getJSON(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&origin=*&props=claims&ids=${encodeURIComponent(qid)}`)
  const claims = Object.values(data.entities ?? {})[0]?.claims?.P577 ?? []
  // Les dates périmées (reportées, annulées) sont ignorées.
  const dates = claims.filter(c => c.rank !== 'deprecated').map(c => ({ time: c.mainsnak?.datavalue?.value, places: (c.qualifiers?.P291 ?? []).map(q => q.datavalue?.value?.id) }))
    .filter(d => d.time?.precision === 11).map(d => ({ date: d.time.time.slice(1, 11), places: d.places }))
  const pick = dates.find(d => d.places.includes('Q142')) ?? dates.find(d => d.places.includes('Q30')) ?? dates.sort((a, b) => a.date.localeCompare(b.date))[0]
  return pick?.date ?? ''
}

/** Retrouve la fiche Wikidata d'un film ajouté sans elle (titre exact, même année si connue). */
export async function filmId(title, year) {
  const found = await fromWikipedia(title, 'film')
  const key = fold(title)
  return found.find(f => fold(f.title) === key && (!year || !f.year || f.year === String(year)))?.wikidata ?? ''
}
