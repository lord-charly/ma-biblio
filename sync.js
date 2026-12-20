// Synchronisation : reçoit les nouveautés du compte, puis envoie les changements du téléphone.
import { getAccount, pending, settle, applyRemote } from './store.js'

// Deux envois presque simultanés peuvent arriver dans le désordre : on relit toujours la dernière minute.
const OVERLAP = 60_000
const MAX_DOC = 900_000 // Firestore refuse plus de 1 Mo par élément.
const MAX_BATCH = 4_000_000

/** Relie ce téléphone au compte : tout est reçu avant de toucher aux livres du téléphone. */
export async function link(cloud, user, clean, replace) {
  const { changes, cursor } = await cloud.pull(user.uid, 0)
  return applyRemote(clean(changes), { uid: user.uid, email: user.email, cursor }, { link: true, replace })
}

/** Renvoie les éléments modifiés sur le téléphone. */
export async function sync(cloud, uid, clean) {
  const account = await getAccount()
  if (account?.uid !== uid) return []
  const { changes, cursor } = await cloud.pull(uid, Math.max(0, account.cursor - OVERLAP))
  const applied = await applyRemote(clean(changes), { ...account, cursor })

  const queue = (await pending()).map(entry => {
    const size = JSON.stringify(entry.data).length
    return size > MAX_DOC ? { ...entry, data: { ...entry.data, cover: '' }, size: 1000 } : { ...entry, size }
  })
  while (queue.length) {
    const batch = []
    let size = 0
    while (queue.length && batch.length < 200 && (!batch.length || size + queue[0].size < MAX_BATCH)) {
      size += queue[0].size
      batch.push(queue.shift())
    }
    await cloud.push(uid, batch)
    await settle(batch)
  }
  return applied
}
