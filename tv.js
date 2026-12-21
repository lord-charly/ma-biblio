// Séries TV : saisons, épisodes et dates de diffusion viennent de TVmaze (gratuit, sans clé).
// Une série déjà ouverte reste consultable hors connexion.

const API = 'https://api.tvmaze.com'
const CACHE = 'tvmaze'

const showInfo = show => ({
  tvmaze: String(show.id),
  title: show.name,
  year: (show.premiered ?? '').slice(0, 4),
  authors: show.network?.name ?? show.webChannel?.name ?? '',
  cover: show.image?.original ?? show.image?.medium ?? '',
  ended: show.status === 'Ended',
})

/** Séries qui correspondent au texte. */
export async function searchShows(text, signal) {
  const response = await fetch(`${API}/search/shows?q=${encodeURIComponent(text)}`, { signal })
  if (!response.ok) throw new Error(`${response.status}`)
  return (await response.json()).map(found => showInfo(found.show)).slice(0, 12)
}

/** La série et tous ses épisodes (hors épisodes spéciaux), depuis Internet ou, à défaut, la dernière copie. */
export async function loadShow(id) {
  const url = `${API}/shows/${encodeURIComponent(id)}?embed=episodes`
  let data
  try {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${response.status}`)
    data = await response.clone().json()
    caches.open(CACHE).then(cache => cache.put(url, response)).catch(() => {})
  } catch (error) {
    const copy = await caches.open(CACHE).then(cache => cache.match(url)).catch(() => undefined)
    if (!copy) throw error
    data = await copy.json()
  }
  const episodes = (data._embedded?.episodes ?? []).filter(e => e.number != null)
    .map(e => ({ key: `${e.season}.${e.number}`, season: e.season, number: e.number, name: e.name ?? '', airdate: e.airdate ?? '', runtime: e.runtime ?? 0 }))
  return { ...showInfo(data), episodes }
}

/** « S02E05 » */
export const code = ep => `S${String(ep.season).padStart(2, '0')}E${String(ep.number).padStart(2, '0')}`
