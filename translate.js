// Titre français d'un livre japonais : le titre officiel connu de Wikidata, sinon une traduction automatique.
const JAPANESE = /[\u3040-\u30ff\u31f0-\u31ff\u3400-\u4dbf\u4e00-\u9fff\uff66-\uff9f]/
const cache = new Map()

/** Vrai si le titre est en japonais et n'a pas encore sa traduction devant. */
export const needsFrench = text => JAPANESE.test(text.replace(/\s*\([^()]*\)\s*$/, ''))

const getJSON = async url => {
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}
const same = (a, b) => a.normalize('NFKC').replace(/\s+/g, '') === b.normalize('NFKC').replace(/\s+/g, '')

async function official(text) {
  const { search = [] } = await getJSON('https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&type=item&limit=5&origin=*'
    + `&language=ja&uselang=fr&search=${encodeURIComponent(text)}`)
  const hit = search.find(item => same(item.match?.text ?? '', text) && item.display?.label?.language === 'fr')
  return hit?.display.label.value ?? ''
}

async function machine(text) {
  const { responseData } = await getJSON(`https://api.mymemory.translated.net/get?langpair=ja|fr&q=${encodeURIComponent(text)}`)
  const result = responseData?.translatedText?.trim() ?? ''
  return /MYMEMORY|QUOTA|INVALID/i.test(result) ? '' : result
}

/** Traduction française, ou '' si aucun service n'a répondu. */
export function french(text) {
  text = text.trim()
  if (!cache.has(text)) cache.set(text, (async () => {
    for (const find of [official, machine]) {
      try {
        const result = await find(text)
        if (result && !JAPANESE.test(result)) return result
      } catch (error) { console.warn(error) }
    }
    cache.delete(text)
    return ''
  })())
  return cache.get(text)
}

/** « Traduction (titre original) » pour un titre japonais ; les autres titres restent tels quels. */
export async function withFrench(text) {
  if (!text || !needsFrench(text)) return text
  const translation = await french(text)
  return translation ? `${translation} (${text.trim()})` : text
}
