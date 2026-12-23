// Roda no AudioWorklet (separado da tela, sem travar quando o palco está ocupado): muda o tom com o SoundTouch.
// O palco carrega antes /vendor/soundtouch.js no mesmo worklet (ele define globalThis.NerdookeSoundTouch).
// Números medidos numa simulação com músicas de verdade (blocos de 128 quadros, +2 semitons): com sequência
// de 40 ms e folga de 2048 quadros não houve nenhuma falha, e o som fica uns 45 ms atrás da imagem.
const { SoundTouch } = globalThis.NerdookeSoundTouch;
const SEQUENCIA_MS = 40, FOLGA = 2048, TETO = 6144, VOLTA = 3072;

class Tom extends AudioWorkletProcessor {
  constructor() {
    super();
    this.st = null;
    this.semitons = 0;
    this.pronto = false;
    this.saida = new Float32Array(0);
    this.entrada = new Float32Array(0);
    this.port.onmessage = (e) => this.setTom(e.data.tom);
  }

  setTom(n) {
    const antes = this.semitons;
    this.semitons = Math.max(-12, Math.min(12, Math.round(n) || 0));
    if (!this.semitons) this.st = null;
    else if (!this.st || !antes) {
      this.st = new SoundTouch();
      this.st.stretch.setParameters(sampleRate, SEQUENCIA_MS, 0, 8);
      this.st.pitchSemitones = this.semitons;
      this.pronto = false;
    } else this.st.pitchSemitones = this.semitons;
  }

  process(inputs, outputs) {
    const [inp] = inputs, [out] = outputs;
    const outL = out[0], outR = out[1] || out[0];
    if (!inp?.length) { outL.fill(0); outR.fill(0); return true; }
    const inL = inp[0], inR = inp[1] || inp[0], n = inL.length;
    if (!this.semitons || !this.st) { outL.set(inL); outR.set(inR); return true; }
    if (this.entrada.length < n * 2) { this.entrada = new Float32Array(n * 2); this.saida = new Float32Array(n * 2); }
    for (let i = 0; i < n; i++) { this.entrada[2 * i] = inL[i]; this.entrada[2 * i + 1] = inR[i]; }
    this.st.inputBuffer.putSamples(this.entrada, 0, n);
    this.st.process();
    const fifo = this.st.outputBuffer;
    if (!this.pronto && fifo.frameCount < FOLGA) { outL.fill(0); outR.fill(0); return true; } // folga antes de começar
    this.pronto = true;
    if (fifo.frameCount > TETO) fifo.receive(fifo.frameCount - VOLTA); // não deixa o atraso crescer
    const k = Math.min(n, fifo.frameCount);
    fifo.receiveSamples(this.saida, k);
    for (let i = 0; i < k; i++) { outL[i] = this.saida[2 * i]; outR[i] = this.saida[2 * i + 1]; }
    if (k < n) { outL.fill(0, k); outR.fill(0, k); this.pronto = false; }
    return true;
  }
}
registerProcessor("nerdooke-tom", Tom);
