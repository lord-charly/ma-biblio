// Lecture du code-barres avec l'appareil photo. Safari n'a pas de lecteur intégré : on utilise zxing-wasm.
const OPTIONS = { formats: ['EAN13'], tryHarder: true, maxNumberOfSymbols: 1 }

let ready
function prepare() {
  return ready ??= ZXingWASM.prepareZXingModule({
    overrides: { locateFile: path => path.endsWith('.wasm') ? new URL('vendor/zxing_reader.wasm', document.baseURI).href : path },
    fireImmediately: true,
  }).catch(error => { ready = null; throw error })
}

export async function readImage(file) {
  await prepare()
  return (await ZXingWASM.readBarcodes(file, OPTIONS))[0]?.text ?? null
}

export class Camera {
  constructor(video, onCode) {
    this.video = video
    this.onCode = onCode
    this.canvas = document.createElement('canvas')
    this.run = 0
  }

  async start() {
    const run = ++this.run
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
    if (this.capabilities.zoom?.max >= 2) await this.set({ zoom: 2 })
    this.video.srcObject = stream
    await this.video.play()
    await prepare()
    this.loop(run)
  }

  get hasTorch() { return Boolean(this.capabilities?.torch) }

  async set(constraint) {
    try { await this.track.applyConstraints({ advanced: [constraint] }); return true } catch { return false }
  }

  async loop(run) {
    const context = this.canvas.getContext('2d', { willReadFrequently: true })
    while (run === this.run) {
      const { videoWidth: w, videoHeight: h } = this.video
      if (w && h) {
        // Seul le centre de l'image est analysé, autour du cadre affiché.
        const sw = w * 0.9, sh = h * 0.6
        const scale = Math.min(1, 1280 / Math.max(sw, sh))
        this.canvas.width = sw * scale
        this.canvas.height = sh * scale
        context.drawImage(this.video, (w - sw) / 2, (h - sh) / 2, sw, sh, 0, 0, this.canvas.width, this.canvas.height)
        try {
          const image = context.getImageData(0, 0, this.canvas.width, this.canvas.height)
          const [result] = await ZXingWASM.readBarcodes(image, OPTIONS)
          if (result?.text && run === this.run) this.onCode(result.text)
        } catch (error) { console.error(error) }
      }
      await new Promise(resolve => setTimeout(resolve, 120))
    }
  }

  stop() {
    this.run++
    this.stream?.getTracks().forEach(track => track.stop())
    this.stream = null
    this.video.srcObject = null
  }
}
