// Lecture du code-barres avec l'appareil photo. Safari n'a pas de lecteur intégré : on utilise zxing-wasm.
const THOROUGH = { formats: ['EAN13'], tryHarder: true, maxNumberOfSymbols: 1 }
// Passe rapide, sur chaque image ; la passe complète ne sert qu'une fois sur trois.
const FAST = { ...THOROUGH, tryHarder: false, tryRotate: false, tryInvert: false, tryDownscale: false }

let ready
export function prepare() {
  return ready ??= ZXingWASM.prepareZXingModule({
    overrides: { locateFile: path => path.endsWith('.wasm') ? new URL('vendor/zxing_reader.wasm', document.baseURI).href : path },
    fireImmediately: true,
  }).catch(error => { ready = null; throw error })
}

export async function readImage(file) {
  await prepare()
  return (await ZXingWASM.readBarcodes(file, THOROUGH))[0]?.text ?? null
}

export class Camera {
  constructor(video, frame, onCode) {
    this.video = video
    this.frame = frame
    this.paused = false
    this.onCode = onCode
    this.canvas = document.createElement('canvas')
    this.run = 0
  }

  async start() {
    const run = ++this.run
    const reader = prepare()
    reader.catch(() => {})
    clearTimeout(this.releaseTimer)
    // La caméra encore ouverte depuis le dernier scan évite à iOS de redemander l'autorisation.
    if (this.track?.readyState === 'live') {
      this.track.enabled = true
      this.video.srcObject = this.stream
      await this.play(run)
      await reader
      return this.loop(run)
    }
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('Pas de caméra', 'NotFoundError')
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
    })
    // L'écran a pu être fermé pendant la demande d'autorisation.
    if (run !== this.run) return stream.getTracks().forEach(track => track.stop())
    this.stream = stream
    this.track = stream.getVideoTracks()[0]
    this.capabilities = this.track.getCapabilities?.() ?? {}
    // Les iPhone récents ne font pas la mise au point de très près : zoomer permet de rester à 15-20 cm.
    if (this.capabilities.zoom?.max >= 2) this.set({ zoom: 2 })
    this.video.srcObject = stream
    await this.play(run)
    await reader
    this.loop(run)
  }

  /** Une fermeture pendant le démarrage interrompt la vidéo : ce n'est pas une panne. */
  play(run) {
    return this.video.play().catch(error => { if (run === this.run) throw error })
  }

  get hasTorch() { return Boolean(this.capabilities?.torch) }

  async set(constraint) {
    try { await this.track.applyConstraints({ advanced: [constraint] }); return true } catch { return false }
  }

  /** Zone de l'image vidéo située sous le cadre affiché, avec une marge. */
  scanArea(margin) {
    const { videoWidth: w, videoHeight: h } = this.video
    const view = this.video.getBoundingClientRect()
    const frame = this.frame.getBoundingClientRect()
    const zoom = Math.max(view.width / w, view.height / h)
    const width = Math.min(w, frame.width * margin / zoom)
    const height = Math.min(h, frame.height * margin / zoom)
    const x = w / 2 + (frame.left + frame.width / 2 - view.left - view.width / 2) / zoom - width / 2
    const y = h / 2 + (frame.top + frame.height / 2 - view.top - view.height / 2) / zoom - height / 2
    return [Math.max(0, Math.min(x, w - width)), Math.max(0, Math.min(y, h - height)), width, height]
  }

  async loop(run) {
    const context = this.canvas.getContext('2d', { willReadFrequently: true })
    let count = 0
    while (run === this.run) {
      if (!this.paused && this.video.videoWidth) {
        const thorough = ++count % 3 === 0
        const area = this.scanArea(thorough ? 1.6 : 1.15)
        const scale = Math.min(1, 1100 / area[2])
        this.canvas.width = area[2] * scale
        this.canvas.height = area[3] * scale
        context.drawImage(this.video, ...area, 0, 0, this.canvas.width, this.canvas.height)
        try {
          const image = context.getImageData(0, 0, this.canvas.width, this.canvas.height)
          const [result] = await ZXingWASM.readBarcodes(image, thorough ? THOROUGH : FAST)
          if (result?.text && run === this.run && !this.paused) this.onCode(result.text)
        } catch (error) { console.error(error) }
      }
      await new Promise(resolve => setTimeout(resolve, this.paused ? 150 : 15))
    }
  }

  /** Ferme le scanner en gardant la caméra en veille quelques minutes, pour le scan suivant. */
  stop() {
    this.run++
    this.video.srcObject = null
    if (!this.track) return
    if (this.hasTorch) this.set({ torch: false })
    this.track.enabled = false
    clearTimeout(this.releaseTimer)
    this.releaseTimer = setTimeout(() => this.release(), 10 * 60_000)
  }

  /** Libère vraiment la caméra (app en arrière-plan, ou plus de scan depuis un moment). */
  release() {
    this.run++
    clearTimeout(this.releaseTimer)
    this.stream?.getTracks().forEach(track => track.stop())
    this.stream = this.track = null
    this.video.srcObject = null
  }
}
