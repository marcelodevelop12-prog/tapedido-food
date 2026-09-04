// Servico de balanca serial — protocolo Toledo/Filizola com framing STX/ETX.
//
// O pacote e binario, nao textual: STX + 5 caracteres ASCII + terminador.
// Os 5 caracteres sao o peso em gramas sem ponto decimal ("00500" = 0,500 kg).
// Por isso a leitura e por byte; o ReadlineParser antigo, que quebrava em
// '\r\n', nunca via pacote nenhum quando o terminador era ETX.
//
// Dois modos, porque o parametro C14 da Prix Plus decide qual a balanca usa e
// isso so da para confirmar com o equipamento ligado:
//   continuo — a balanca despeja o peso sozinha, o PDV so escuta.
//   enq      — a balanca so responde depois de receber ENQ (0x05) do PC.
let SerialPort

try {
  SerialPort = require('serialport').SerialPort
} catch (e) {
  console.warn('[balanca] serialport nao disponivel:', e.message)
}

const STX = 0x02
const ETX = 0x03
const ENQ = 0x05
const CR  = 0x0d

const CORPO_ESPERADO   = 5     // 2 digitos de kg + 3 de gramas
const TIMEOUT_PADRAO   = 1000  // quanto esperar a resposta ao ENQ
const MAX_BUFFER       = 64    // teto antes de assumir que o terminador nao vem

// ── Parser ───────────────────────────────────────────────────────────────────

// Valida o corpo de um pacote ja desemoldurado e devolve o evento correspondente.
function interpretarCorpo(corpo) {
  const texto = corpo.toString('ascii')

  // Peso negativo nao e um peso: a balanca esta abaixo do zero (tara errada,
  // prato encostando em algo). Virar 0 aqui faria o PDV cobrar zero em silencio.
  if (texto.includes('-')) {
    return { tipo: 'indisponivel', motivo: 'peso negativo — rezere a balanca' }
  }
  if (texto.length !== CORPO_ESPERADO) {
    return { tipo: 'descartado', motivo: `tamanho invalido (${texto.length}, esperado ${CORPO_ESPERADO})`, bruto: texto }
  }
  if (!/^\d+$/.test(texto)) {
    return { tipo: 'descartado', motivo: 'corpo nao numerico', bruto: texto }
  }
  return { tipo: 'peso', peso: parseInt(texto, 10) / 1000 }
}

// Acumula bytes entre chegadas e devolve os eventos completos de cada chunk.
// Um pacote pode chegar partido em varios 'data' e varios pacotes podem chegar
// no mesmo — os dois casos passam despercebidos numa leitura ingenua.
function criarAcumulador() {
  let buffer = Buffer.alloc(0)

  function alimentar(chunk) {
    buffer = Buffer.concat([buffer, Buffer.from(chunk)])
    const eventos = []

    while (buffer.length > 0) {
      const inicio = buffer.indexOf(STX)
      if (inicio === -1) {
        // Nada aqui abre pacote: e ruido de linha ou resto de transmissao
        // anterior. Guardar isso so serviria para estourar o buffer.
        buffer = Buffer.alloc(0)
        break
      }
      if (inicio > 0) buffer = buffer.subarray(inicio)

      const corpoEDepois = buffer.subarray(1)
      const fimCR  = corpoEDepois.indexOf(CR)
      const fimETX = corpoEDepois.indexOf(ETX)
      const fins   = [fimCR, fimETX].filter(i => i !== -1)
      const fim    = fins.length ? Math.min(...fins) : -1
      const proxSTX = corpoEDepois.indexOf(STX)

      // Novo pacote comecou antes do terminador do anterior: o anterior veio
      // truncado. Deixar passar juntaria os dois num peso inventado.
      if (proxSTX !== -1 && (fim === -1 || proxSTX < fim)) {
        eventos.push({
          tipo: 'descartado',
          motivo: 'pacote truncado (novo STX antes do terminador)',
          bruto: corpoEDepois.subarray(0, proxSTX).toString('ascii'),
        })
        buffer = corpoEDepois.subarray(proxSTX)
        continue
      }

      if (fim === -1) {
        // Pacote ainda incompleto — espera o proximo chunk, a menos que ja
        // tenha passado do tamanho de qualquer pacote possivel.
        if (buffer.length > MAX_BUFFER) {
          eventos.push({ tipo: 'descartado', motivo: 'estouro de buffer sem terminador', bruto: buffer.toString('ascii') })
          buffer = Buffer.alloc(0)
        }
        break
      }

      eventos.push(interpretarCorpo(corpoEDepois.subarray(0, fim)))
      buffer = corpoEDepois.subarray(fim + 1)
    }

    return eventos
  }

  return { alimentar }
}

// ── Diagnostico ──────────────────────────────────────────────────────────────
// O teste com a Prix Plus real acontece na loja do cliente, sem acesso fisico
// nosso. A captura crua e a unica forma de descobrir qual protocolo o C14 esta
// usando: ela mostra o que chega antes de qualquer filtro.

function formatarHex(bytes) {
  return (bytes.toString('hex').toUpperCase().match(/../g) || []).join(' ')
}

function doisDigitos(n) { return String(n).padStart(2, '0') }

function formatarLinhaDiagnostico({ em, bytes }) {
  const d = new Date(em)
  const hora = `${doisDigitos(d.getHours())}:${doisDigitos(d.getMinutes())}:${doisDigitos(d.getSeconds())}` +
               `.${String(d.getMilliseconds()).padStart(3, '0')}`
  const hex = formatarHex(bytes)
  return hex ? `[${hora}] ${hex}` : `[${hora}]`
}

const INTERVALO_ENQ_DIAG = 1000

// ── Servico ──────────────────────────────────────────────────────────────────

function abrirPortaReal({ path, baudRate }) {
  if (!SerialPort) throw new Error('serialport nao disponivel neste ambiente')
  return new SerialPort({ path, baudRate, autoOpen: true })
}

function listarPortasReal() {
  if (!SerialPort) return Promise.resolve([])
  return SerialPort.list()
    .then(l => l.map(p => ({ path: p.path, manufacturer: p.manufacturer || '' })))
    .catch(() => [])
}

// `abrirPorta`, `listar` e `agora` sao injetaveis para que os testes exercitem o
// protocolo inteiro sem hardware.
function criarBalanca({ abrirPorta = abrirPortaReal, listar = listarPortasReal, agora = () => Date.now() } = {}) {
  let porta      = null
  let acumulador = criarAcumulador()
  let leitura    = null   // { peso, em } da ultima leitura valida
  let modo       = 'continuo'
  let timeoutMs  = TIMEOUT_PADRAO
  let pendentes  = []     // solicitacoes ENQ esperando resposta

  let diagAtivo  = false
  let timerDiag  = null

  const ouvintesPeso   = []
  const ouvintesStatus = []
  const ouvintesDiag   = []

  function emitirStatus(s) {
    const evento = { conectado: estaConectado(), porta: s.porta ?? null, modo, erro: s.erro ?? null }
    for (const cb of ouvintesStatus) cb(evento)
  }

  function resolverPendentes(resultado) {
    const lista = pendentes
    pendentes = []
    for (const p of lista) {
      clearTimeout(p.timer)
      p.resolve(resultado)
    }
  }

  function aoReceber(chunk) {
    const bytes = Buffer.from(chunk)

    // Antes do acumulador de proposito: o parser descarta ruido, lixo antes do
    // STX e pacote incompleto, que e exatamente o que precisamos enxergar.
    if (diagAtivo) {
      const em = agora()
      const evento = { em, hex: formatarHex(bytes), linha: formatarLinhaDiagnostico({ em, bytes }) }
      for (const cb of ouvintesDiag) cb(evento)
    }

    for (const ev of acumulador.alimentar(bytes)) {
      if (ev.tipo === 'peso') {
        leitura = { peso: ev.peso, em: agora() }
        for (const cb of ouvintesPeso) cb(leitura)
        resolverPendentes({ ok: true, peso: leitura.peso, em: leitura.em })
      } else if (ev.tipo === 'indisponivel') {
        console.warn('[balanca] peso indisponivel:', ev.motivo)
        resolverPendentes({ ok: false, erro: ev.motivo })
      } else {
        // Pacote corrompido nunca vira peso; so vira log, para dar o que
        // investigar quando o C14 estiver no protocolo errado.
        console.warn('[balanca] pacote descartado:', ev.motivo, JSON.stringify(ev.bruto))
      }
    }
  }

  function encerrar(erro) {
    const p = porta
    if (!p) return
    porta = null            // antes do close(), senao o proprio 'close' reentra aqui
    try { if (p.isOpen) p.close() } catch {}
    try { p.removeAllListeners() } catch {}

    pararDiagnostico()
    acumulador = criarAcumulador()
    leitura = null          // peso de uma conexao morta nao pode reaparecer
    resolverPendentes({ ok: false, erro: erro || 'balanca desconectada' })
    emitirStatus({ erro })
  }

  function conectar({ porta: caminho, baud, modo: modoDesejado, timeoutMs: tmo } = {}) {
    desconectar()
    modo = modoDesejado === 'enq' ? 'enq' : 'continuo'
    timeoutMs = parseInt(tmo) || TIMEOUT_PADRAO

    if (!caminho) return { ok: false, erro: 'porta nao configurada' }

    try {
      porta = abrirPorta({ path: caminho, baudRate: parseInt(baud) || 9600 })
    } catch (err) {
      porta = null
      console.error('[balanca] falha ao conectar:', err.message)
      return { ok: false, erro: err.message }
    }

    porta.on('data', aoReceber)
    porta.on('error', err => encerrar(err.message))
    porta.on('close', () => encerrar(null))

    // A SerialPort com autoOpen abre em outro tick: ate o 'open' chegar,
    // isOpen e false e qualquer write vai para o lixo.
    const aoAbrir = () => {
      console.log(`[balanca] conectada em ${caminho} @ ${baud || 9600} baud, modo ${modo}`)
      emitirStatus({ porta: caminho })
      // No modo sob demanda a balanca fica muda ate o primeiro ENQ.
      if (modo === 'enq') {
        try { porta.write(Buffer.from([ENQ])) } catch (err) {
          console.error('[balanca] falha ao enviar ENQ inicial:', err.message)
        }
      }
    }
    if (porta.isOpen) aoAbrir()
    else porta.once('open', aoAbrir)

    return { ok: true, modo }
  }

  function desconectar() {
    if (porta) encerrar(null)
  }

  function estaConectado() {
    return !!(porta && porta.isOpen)
  }

  // Pede uma leitura e espera a resposta. No modo continuo nao escreve nada,
  // so aguarda o proximo pacote do fluxo.
  function solicitarPeso() {
    if (!estaConectado()) return Promise.resolve({ ok: false, erro: 'balanca desconectada' })

    if (modo === 'enq') {
      try {
        porta.write(Buffer.from([ENQ]))
      } catch (err) {
        return Promise.resolve({ ok: false, erro: `falha ao enviar ENQ: ${err.message}` })
      }
    }

    return new Promise(resolve => {
      const pendente = { resolve }
      pendente.timer = setTimeout(() => {
        pendentes = pendentes.filter(p => p !== pendente)
        resolve({ ok: false, erro: `a balanca nao respondeu em ${timeoutMs}ms (verifique o protocolo C14 e o modo de leitura)` })
      }, timeoutMs)
      pendente.timer.unref?.()
      pendentes.push(pendente)
    })
  }

  function enviarEnq() {
    try { porta?.write(Buffer.from([ENQ])) } catch (err) {
      console.error('[balanca] falha ao enviar ENQ:', err.message)
    }
  }

  // Vale nos dois modos: e sobre ver o que chega cru, nao sobre validar o
  // parser. No modo enq a balanca so fala quando cutucada, entao cutuca.
  function iniciarDiagnostico({ intervaloEnqMs = INTERVALO_ENQ_DIAG } = {}) {
    if (!estaConectado()) return { ok: false, erro: 'balanca desconectada' }
    pararDiagnostico()
    diagAtivo = true

    if (modo === 'enq') {
      enviarEnq()   // sem este, a captura leva um intervalo inteiro para dar sinal
      timerDiag = setInterval(enviarEnq, intervaloEnqMs)
      timerDiag.unref?.()
    }
    console.log('[balanca] diagnostico iniciado, modo', modo)
    return { ok: true, modo }
  }

  function pararDiagnostico() {
    if (timerDiag) { clearInterval(timerDiag); timerDiag = null }
    diagAtivo = false
    return { ok: true }
  }

  return {
    listarPortas: () => Promise.resolve(listar()),
    conectar,
    desconectar,
    estaConectado,
    solicitarPeso,
    ultimaLeitura: () => leitura,
    aoPeso:   cb => { ouvintesPeso.push(cb) },
    aoStatus: cb => { ouvintesStatus.push(cb) },
    iniciarDiagnostico,
    pararDiagnostico,
    diagnosticoAtivo: () => diagAtivo,
    aoDiagnostico: cb => { ouvintesDiag.push(cb) },
  }
}

// Instancia unica usada pelo processo principal.
const instancia = criarBalanca()

module.exports = {
  STX, ETX, ENQ, CR, CORPO_ESPERADO, TIMEOUT_PADRAO,
  criarAcumulador,
  criarBalanca,
  formatarHex,
  formatarLinhaDiagnostico,
  listarPortas:  ()   => instancia.listarPortas(),
  conectar:      opts => instancia.conectar(opts),
  desconectar:   ()   => instancia.desconectar(),
  estaConectado: ()   => instancia.estaConectado(),
  solicitarPeso: ()   => instancia.solicitarPeso(),
  ultimaLeitura: ()   => instancia.ultimaLeitura(),
  aoPeso:        cb   => instancia.aoPeso(cb),
  aoStatus:      cb   => instancia.aoStatus(cb),
  iniciarDiagnostico: opts => instancia.iniciarDiagnostico(opts),
  pararDiagnostico:   ()   => instancia.pararDiagnostico(),
  diagnosticoAtivo:   ()   => instancia.diagnosticoAtivo(),
  aoDiagnostico:      cb   => instancia.aoDiagnostico(cb),
}
