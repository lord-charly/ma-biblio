// Robot quotidien (GitHub Actions) : cherche les nouveaux épisodes des séries suivies
// et les films de la liste « À voir » qui sortent au cinéma, puis envoie une notification.
// Secrets (réglages du dépôt GitHub) : FIREBASE_SERVICE_ACCOUNT, VAPID_PRIVATE_KEY.
import crypto from 'node:crypto'
import webpush from 'web-push'

const VAPID_PUBLIC_KEY = 'BCqki92p3nj4_XLQYcuykAiGIC-l61Y1_Tcm7tWsZfueBQZq2Sk3Io-J87myKqVrf9043CbcHnCsXJv_GhTvd7o'
const APP = 'https://lord-charly.github.io/ma-biblio/'
const account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
webpush.setVapidDetails(APP, VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY)

const parisDate = (offsetDays = 0) => new Intl.DateTimeFormat('sv', { timeZone: 'Europe/Paris' }).format(Date.now() + offsetDays * 864e5)
const TODAY = parisDate()
const YESTERDAY = parisDate(-1)

// ---------- Firestore (API REST, compte de service) ----------

async function accessToken() {
  const now = Math.floor(Date.now() / 1000)
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: account.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), account.private_key).toString('base64url')
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
  })
  if (!response.ok) throw new Error(`Jeton refusé : ${response.status} ${await response.text()}`)
  return (await response.json()).access_token
}
const token = await accessToken()
const BASE = `https://firestore.googleapis.com/v1/projects/${account.project_id}/databases/(default)/documents`
async function firestore(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, { ...options, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`Firestore ${path} : ${response.status} ${await response.text()}`)
  return response.json()
}
/** Valeur Firestore → valeur JavaScript. */
function plain(value) {
  if (!value) return null
  if ('stringValue' in value) return value.stringValue
  if ('integerValue' in value) return Number(value.integerValue)
  if ('doubleValue' in value) return value.doubleValue
  if ('booleanValue' in value) return value.booleanValue
  if ('timestampValue' in value) return value.timestampValue
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(plain)
  if ('mapValue' in value) return Object.fromEntries(Object.entries(value.mapValue.fields ?? {}).map(([k, v]) => [k, plain(v)]))
  return null
}

// ---------- Sources ----------

const memo = new Map()
const once = (key, task) => { if (!memo.has(key)) memo.set(key, task().catch(error => { console.warn(key, error.message); return null })); return memo.get(key) }
const getJSON = async url => {
  const response = await fetch(url, { headers: { 'user-agent': 'ma-biblio-robot (https://github.com/lord-charly/ma-biblio)' } })
  if (!response.ok) throw new Error(`${response.status} ${url}`)
  return response.json()
}
const episodesOf = id => once(`tv${id}`, () => getJSON(`https://api.tvmaze.com/shows/${encodeURIComponent(id)}/episodes`))
const code = e => `S${String(e.season).padStart(2, '0')}E${String(e.number).padStart(2, '0')}`

/** Date de sortie au cinéma : en France si Wikidata la connaît, sinon aux États-Unis, sinon la première. */
const releaseOf = qid => once(`wd${qid}`, async () => {
  const data = await getJSON(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&ids=${encodeURIComponent(qid)}`)
  const claims = Object.values(data.entities ?? {})[0]?.claims?.P577 ?? []
  // Les dates périmées (reportées, annulées) sont ignorées.
  const dates = claims.filter(c => c.rank !== 'deprecated').map(c => ({ time: c.mainsnak?.datavalue?.value, places: (c.qualifiers?.P291 ?? []).map(q => q.datavalue?.value?.id) }))
    .filter(d => d.time?.precision === 11).map(d => ({ date: d.time.time.slice(1, 11), places: d.places }))
  const pick = dates.find(d => d.places.includes('Q142')) ?? dates.find(d => d.places.includes('Q30')) ?? dates.sort((a, b) => a.date.localeCompare(b.date))[0]
  return pick?.date ?? null
})

// ---------- Tournée ----------

const found = await firestore(':runQuery', { method: 'POST', body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'push', allDescendants: true }] } }) })
const subscriptions = new Map()
for (const { document } of found ?? []) {
  if (!document) continue
  const uid = document.name.split('/users/')[1]?.split('/')[0]
  const data = plain({ mapValue: { fields: document.fields } })
  if (uid && data.endpoint && data.keys?.p256dh && data.keys?.auth) subscriptions.set(uid, [...(subscriptions.get(uid) ?? []), { name: document.name, data }])
}
console.log(`${subscriptions.size} compte(s) avec notifications`)

let sentTotal = 0
for (const [uid, subs] of subscriptions) {
  const items = []
  for (let page = ''; ;) {
    const list = await firestore(`/users/${uid}/items?pageSize=300${page ? `&pageToken=${page}` : ''}`)
    for (const doc of list?.documents ?? []) {
      const { kind, data } = plain({ mapValue: { fields: doc.fields } })
      if (kind === 'books' && data && (data.type === 'tv' || data.type === 'film')) items.push(data)
    }
    if (!list?.nextPageToken) break
    page = list.nextPageToken
  }
  const state = await firestore(`/robot/${uid}`)
  const sent = new Set(plain(state?.fields?.sent) ?? [])
  const messages = []

  // Séries commencées et pas finies : épisodes sortis hier ou aujourd'hui, pas encore vus.
  for (const show of items.filter(i => i.type === 'tv' && i.tvmaze && (i.seen ?? []).length && !i.read)) {
    const episodes = await episodesOf(show.tvmaze)
    const seen = new Set(show.seen)
    const fresh = (episodes ?? []).filter(e => e.number != null && (e.airdate === TODAY || e.airdate === YESTERDAY)
      && !seen.has(`${e.season}.${e.number}`) && !sent.has(`tv:${show.tvmaze}:${e.season}.${e.number}`))
    if (!fresh.length) continue
    fresh.forEach(e => sent.add(`tv:${show.tvmaze}:${e.season}.${e.number}`))
    messages.push({
      title: fresh.length > 1 ? `${fresh.length} nouveaux épisodes` : 'Nouvel épisode',
      body: `${show.title} : ${fresh.map(e => `${code(e)}${fresh.length === 1 && e.name ? ` · ${e.name}` : ''}`).join(', ')}`,
      tab: 'tv', tag: `tv-${show.tvmaze}`,
    })
  }

  // Films de la liste « À voir » qui sortent aujourd'hui au cinéma.
  for (const film of items.filter(i => i.type === 'film' && !i.read && i.wikidata)) {
    const date = await releaseOf(film.wikidata)
    if (date !== TODAY || sent.has(`film:${film.wikidata}:${date}`)) continue
    sent.add(`film:${film.wikidata}:${date}`)
    messages.push({ title: 'Au cinéma aujourd\'hui', body: `${film.title} sort aujourd'hui au cinéma.`, tab: 'films', tag: `film-${film.wikidata}` })
  }

  // Lancement à la main avec « test » : un message pour vérifier que tout fonctionne.
  if (process.env.TEST === 'true') messages.push({ title: 'Ma Biblio', body: 'Les notifications fonctionnent.', tab: 'tv', tag: 'test' })
  if (!messages.length) continue
  for (const sub of subs) {
    for (const message of messages) {
      try {
        await webpush.sendNotification({ endpoint: sub.data.endpoint, keys: sub.data.keys }, JSON.stringify({ ...message, url: `${APP}?onglet=${message.tab}` }), { TTL: 86400 })
        sentTotal++
      } catch (error) {
        console.warn('envoi refusé', error.statusCode)
        // Abonnement expiré (app supprimée, notifications coupées) : on l'oublie.
        if (error.statusCode === 404 || error.statusCode === 410) { await fetch(`https://firestore.googleapis.com/v1/${sub.name}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } }); break }
      }
    }
  }
  // On garde les 500 derniers envois pour ne jamais prévenir deux fois.
  const keep = [...sent].slice(-500)
  await firestore(`/robot/${uid}`, { method: 'PATCH', body: JSON.stringify({ fields: { sent: { arrayValue: { values: keep.map(stringValue => ({ stringValue })) } } } }) })
}
console.log(`${sentTotal} notification(s) envoyée(s)`)
