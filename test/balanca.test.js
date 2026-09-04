import { describe, it, expect, vi, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { criarAcumulador, criarBalanca, formatarLinhaDiagnostico, STX, ETX, CR, ENQ } = require('../electron/balanca.js')

// Monta o pacote como a balanca manda: STX + 5 caracteres + terminador.
function pacote(corpo, fim = CR) {
  return Buffer.concat([Buffer.from([STX]), Buffer.from(corpo, 'ascii'), Buffer.from([fim])])
}

// ── Parser de pacote ─────────────────────────────────────────────────────────

describe('acumulador de pacotes', () => {
  it('le um pacote com terminador CR', () => {
    const acc = criarAcumulador()
    expect(acc.alimentar(pacote('00500'))).toEqual([{ tipo: 'peso', peso: 0.5 }])
  })

  it('aceita ETX como terminador', () => {
    // O C14 da Prix Plus muda o terminador conforme o protocolo escolhido.
    const acc = criarAcumulador()
    expect(acc.alimentar(pacote('01250', ETX))).toEqual([{ tipo: 'peso', peso: 1.25 }])
  })

  it('le peso zero como zero, nao como ausencia de leitura', () => {
    const acc = criarAcumulador()
    expect(acc.alimentar(pacote('00000'))).toEqual([{ tipo: 'peso', peso: 0 }])
  })

  it('le a capacidade cheia da balanca', () => {
    const acc = criarAcumulador()
    expect(acc.alimentar(pacote('99999'))).toEqual([{ tipo: 'peso', peso: 99.999 }])
  })

  it('descarta ruido antes do STX e le o pacote seguinte', () => {
    // Abrir a porta no meio de uma transmissao deixa bytes orfaos no buffer.
    const acc = criarAcumulador()
    const sujo = Buffer.concat([Buffer.from('\x00lixo', 'ascii'), pacote('00750')])
    expect(acc.alimentar(sujo)).toEqual([{ tipo: 'peso', peso: 0.75 }])
  })

  it('le dois pacotes que chegaram no mesmo chunk', () => {
    const acc = criarAcumulador()
    const dois = Buffer.concat([pacote('00500'), pacote('00600')])
    expect(acc.alimentar(dois)).toEqual([
      { tipo: 'peso', peso: 0.5 },
      { tipo: 'peso', peso: 0.6 },
    ])
  })

  it('junta um pacote partido entre dois chunks', () => {
    // Leitura por linha nunca via isso; leitura por byte precisa acumular.
    const acc = criarAcumulador()
    const p = pacote('01500')
    expect(acc.alimentar(p.subarray(0, 3))).toEqual([])
    expect(acc.alimentar(p.subarray(3))).toEqual([{ tipo: 'peso', peso: 1.5 }])
  })

  it('descarta pacote com corpo de tamanho errado', () => {
    const acc = criarAcumulador()
    const [ev] = acc.alimentar(pacote('0050'))
    expect(ev.tipo).toBe('descartado')
    expect(ev.motivo).toMatch(/tamanho/i)
  })

  it('descarta pacote com caractere nao numerico', () => {
    const acc = criarAcumulador()
    const [ev] = acc.alimentar(pacote('00A00'))
    expect(ev.tipo).toBe('descartado')
    expect(ev.motivo).toMatch(/nao numerico/i)
  })

  it('descarta pacote truncado quando um novo STX chega antes do terminador', () => {
    const acc = criarAcumulador()
    const truncado = Buffer.concat([Buffer.from([STX]), Buffer.from('007', 'ascii')])
    const eventos = acc.alimentar(Buffer.concat([truncado, pacote('00800')]))
    expect(eventos[0].tipo).toBe('descartado')
    expect(eventos[1]).toEqual({ tipo: 'peso', peso: 0.8 })
  })

  it('nao emite nada para bytes sem nenhum STX', () => {
    const acc = criarAcumulador()
    expect(acc.alimentar(Buffer.from('00500\r', 'ascii'))).toEqual([])
  })

  it('descarta o buffer quando o terminador nunca chega', () => {
    // Balanca em protocolo errado pode despejar bytes sem terminador para
    // sempre. Sem teto, o buffer cresce ate o processo morrer.
    const acc = criarAcumulador()
    const eventos = []
    acc.alimentar(Buffer.from([STX]))
    for (let i = 0; i < 40; i++) eventos.push(...acc.alimentar(Buffer.from('0123456789', 'ascii')))
    expect(eventos.some(e => e.tipo === 'descartado' && /estouro/i.test(e.motivo))).toBe(true)
    // Depois de limpar, volta a ler normalmente.
    expect(acc.alimentar(pacote('00500'))).toEqual([{ tipo: 'peso', peso: 0.5 }])
  })

  it('trata peso negativo como indisponivel, nunca como peso valido', () => {
    const acc = criarAcumulador()
    const [ev] = acc.alimentar(pacote('-0050'))
    expect(ev.tipo).toBe('indisponivel')
    expect(ev.motivo).toMatch(/negativ/i)
  })
})

// ── Servico de conexao ───────────────────────────────────────────────────────

// Porta serial falsa: registra o que foi escrito e deixa o teste empurrar bytes.
function portaFalsa() {
  const p = new EventEmitter()
  p.isOpen = true
  p.escrito = []
  p.write = (buf) => { p.escrito.push(Buffer.from(buf)) }
  p.close = () => { p.isOpen = false; p.emit('close') }
  p.receber = (buf) => p.emit('data', buf)
  return p
}

// A SerialPort real com autoOpen abre em outro tick: isOpen so vira true
// quando o evento 'open' chega. Esta porta reproduz esse atraso.
function portaFalsaLenta() {
  const p = portaFalsa()
  p.isOpen = false
  p.abrir = () => { p.isOpen = true; p.emit('open') }
  return p
}

function balancaFalsa(opts = {}) {
  const porta = portaFalsa()
  const balanca = criarBalanca({ abrirPorta: () => porta, ...opts })
  return { porta, balanca }
}

describe('conexao', () => {
  it('conecta em modo continuo sem escrever nada na porta', () => {
    const { porta, balanca } = balancaFalsa()
    expect(balanca.conectar({ porta: 'COM3', baud: 9600, modo: 'continuo' }).ok).toBe(true)
    expect(balanca.estaConectado()).toBe(true)
    expect(porta.escrito).toEqual([])
  })

  it('entrega o peso lido a quem assinou', () => {
    const { porta, balanca } = balancaFalsa({ agora: () => 1700000000000 })
    const lidos = []
    balanca.aoPeso(l => lidos.push(l))
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    porta.receber(pacote('00500'))
    expect(lidos).toEqual([{ peso: 0.5, em: 1700000000000 }])
  })

  it('carimba a hora de cada leitura para o renderer detectar peso velho', () => {
    let t = 1000
    const { porta, balanca } = balancaFalsa({ agora: () => t })
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    porta.receber(pacote('00500'))
    expect(balanca.ultimaLeitura()).toEqual({ peso: 0.5, em: 1000 })
    t = 5000
    porta.receber(pacote('00600'))
    expect(balanca.ultimaLeitura()).toEqual({ peso: 0.6, em: 5000 })
  })

  it('nao repassa pacote corrompido como peso', () => {
    const { porta, balanca } = balancaFalsa()
    const lidos = []
    balanca.aoPeso(l => lidos.push(l))
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    porta.receber(pacote('00A00'))
    expect(lidos).toEqual([])
    expect(balanca.ultimaLeitura()).toBe(null)
  })

  it('devolve erro quando a porta nao abre', () => {
    const balanca = criarBalanca({
      abrirPorta: () => { throw new Error('Access denied') },
    })
    const r = balanca.conectar({ porta: 'COM9' })
    expect(r.ok).toBe(false)
    expect(r.erro).toMatch(/Access denied/)
    expect(balanca.estaConectado()).toBe(false)
  })
})

describe('modo sob demanda (ENQ)', () => {
  it('escreve ENQ ao abrir a conexao', () => {
    const { porta, balanca } = balancaFalsa()
    balanca.conectar({ porta: 'COM3', modo: 'enq' })
    expect(porta.escrito).toEqual([Buffer.from([ENQ])])
  })

  it('solicitarPeso escreve ENQ e resolve com o peso da resposta', async () => {
    const { porta, balanca } = balancaFalsa()
    balanca.conectar({ porta: 'COM3', modo: 'enq' })
    porta.escrito.length = 0

    const promessa = balanca.solicitarPeso()
    expect(porta.escrito).toEqual([Buffer.from([ENQ])])
    porta.receber(pacote('02500'))

    await expect(promessa).resolves.toMatchObject({ ok: true, peso: 2.5 })
  })

  it('solicitarPeso reporta timeout quando a balanca nao responde', async () => {
    const { balanca } = balancaFalsa()
    balanca.conectar({ porta: 'COM3', modo: 'enq', timeoutMs: 20 })
    const r = await balanca.solicitarPeso()
    expect(r.ok).toBe(false)
    expect(r.erro).toMatch(/nao respondeu/i)
  })

  it('solicitarPeso reporta peso indisponivel quando a balanca responde negativo', async () => {
    // Instavel, negativa ou acima da capacidade: a balanca cala ou manda sinal.
    const { porta, balanca } = balancaFalsa()
    balanca.conectar({ porta: 'COM3', modo: 'enq', timeoutMs: 50 })
    const promessa = balanca.solicitarPeso()
    porta.receber(pacote('-0050'))
    const r = await promessa
    expect(r.ok).toBe(false)
    expect(r.erro).toMatch(/negativ/i)
  })

  it('solicitarPeso falha de imediato se nao houver conexao', async () => {
    const { balanca } = balancaFalsa()
    const r = await balanca.solicitarPeso()
    expect(r.ok).toBe(false)
    expect(r.erro).toMatch(/desconectada/i)
  })
})

describe('abertura assincrona da porta', () => {
  it('so envia o ENQ inicial depois que a porta abre de fato', () => {
    // Escrever antes do 'open' joga o byte fora e a balanca nunca responde.
    const porta = portaFalsaLenta()
    const balanca = criarBalanca({ abrirPorta: () => porta })
    balanca.conectar({ porta: 'COM3', modo: 'enq' })
    expect(porta.escrito).toEqual([])
    porta.abrir()
    expect(porta.escrito).toEqual([Buffer.from([ENQ])])
  })

  it('so anuncia conectado quando a porta abre', () => {
    const porta = portaFalsaLenta()
    const balanca = criarBalanca({ abrirPorta: () => porta })
    const status = []
    balanca.aoStatus(s => status.push(s.conectado))
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    expect(status).toEqual([])
    expect(balanca.estaConectado()).toBe(false)
    porta.abrir()
    expect(status).toEqual([true])
    expect(balanca.estaConectado()).toBe(true)
  })
})

describe('mudanca de status', () => {
  it('avisa ao conectar e ao desconectar', () => {
    const { balanca } = balancaFalsa()
    const status = []
    balanca.aoStatus(s => status.push(s.conectado))
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    balanca.desconectar()
    expect(status).toEqual([true, false])
  })

  it('avisa quando a balanca cai sozinha durante o uso', () => {
    // O bug antigo: cabo caia e o renderer seguia mostrando o ultimo peso.
    const { porta, balanca } = balancaFalsa()
    const status = []
    balanca.aoStatus(s => status.push(s))
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    porta.emit('error', new Error('Port is not open'))

    expect(balanca.estaConectado()).toBe(false)
    expect(status.at(-1)).toMatchObject({ conectado: false, erro: 'Port is not open' })
  })

  it('limpa a ultima leitura ao desconectar', () => {
    // Peso velho de uma conexao morta nao pode reaparecer na proxima.
    const { porta, balanca } = balancaFalsa()
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    porta.receber(pacote('00500'))
    balanca.desconectar()
    expect(balanca.ultimaLeitura()).toBe(null)
  })
})

// ── Modo diagnostico ─────────────────────────────────────────────────────────
// Existe porque o teste com a Prix Plus real acontece na loja do cliente, sem
// acesso fisico nosso: e a unica forma de ver o que a balanca emite de fato.

describe('formatacao das linhas de diagnostico', () => {
  it('formata timestamp local e bytes em hexa maiusculo', () => {
    const em = new Date(2024, 0, 1, 14, 32, 5, 123).getTime()
    const linha = formatarLinhaDiagnostico({ em, bytes: pacote('00500') })
    expect(linha).toBe('[14:32:05.123] 02 30 30 35 30 30 0D')
  })

  it('preenche milissegundos com zeros a esquerda', () => {
    const em = new Date(2024, 0, 1, 9, 5, 3, 7).getTime()
    expect(formatarLinhaDiagnostico({ em, bytes: Buffer.from([0x05]) })).toBe('[09:05:03.007] 05')
  })

  it('formata chunk vazio sem deixar espaco sobrando', () => {
    const em = new Date(2024, 0, 1, 0, 0, 0, 0).getTime()
    expect(formatarLinhaDiagnostico({ em, bytes: Buffer.alloc(0) })).toBe('[00:00:00.000]')
  })
})

describe('captura de diagnostico', () => {
  it('captura o chunk bruto em hexa com a hora da chegada', () => {
    const { porta, balanca } = balancaFalsa({ agora: () => 1700000000000 })
    const capturado = []
    balanca.aoDiagnostico(d => capturado.push(d))
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    balanca.iniciarDiagnostico()

    porta.receber(pacote('00500'))

    expect(capturado).toHaveLength(1)
    expect(capturado[0].hex).toBe('02 30 30 35 30 30 0D')
    expect(capturado[0].em).toBe(1700000000000)
  })

  it('nao descarta ruido, lixo antes do STX nem pacote incompleto', () => {
    // O parser normal joga tudo isso fora — e justamente o que precisamos ver.
    const { porta, balanca } = balancaFalsa()
    const capturado = []
    balanca.aoDiagnostico(d => capturado.push(d))
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    balanca.iniciarDiagnostico()

    porta.receber(Buffer.from([0x00, 0xff]))          // ruido puro
    porta.receber(Buffer.from('lixo', 'ascii'))        // sem STX
    porta.receber(Buffer.from([STX, 0x30, 0x30]))      // pacote pela metade

    expect(capturado.map(d => d.hex)).toEqual(['00 FF', '6C 69 78 6F', '02 30 30'])
  })

  it('carimba cada chunk com a hora em que ele chegou', () => {
    let t = 1000
    const { porta, balanca } = balancaFalsa({ agora: () => t })
    const capturado = []
    balanca.aoDiagnostico(d => capturado.push(d))
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    balanca.iniciarDiagnostico()

    porta.receber(Buffer.from([0x01]))
    t = 2500
    porta.receber(Buffer.from([0x02]))

    expect(capturado.map(d => d.em)).toEqual([1000, 2500])
  })

  it('nao emite nada enquanto a captura nao foi iniciada', () => {
    const { porta, balanca } = balancaFalsa()
    const capturado = []
    balanca.aoDiagnostico(d => capturado.push(d))
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    porta.receber(pacote('00500'))
    expect(capturado).toEqual([])
  })

  it('para de emitir depois de parar a captura', () => {
    const { porta, balanca } = balancaFalsa()
    const capturado = []
    balanca.aoDiagnostico(d => capturado.push(d))
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    balanca.iniciarDiagnostico()
    porta.receber(pacote('00500'))
    balanca.pararDiagnostico()
    porta.receber(pacote('00600'))
    expect(capturado).toHaveLength(1)
  })

  it('nao atrapalha a leitura normal de peso', () => {
    const { porta, balanca } = balancaFalsa()
    const pesos = []
    balanca.aoPeso(l => pesos.push(l.peso))
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    balanca.iniciarDiagnostico()
    porta.receber(pacote('00500'))
    expect(pesos).toEqual([0.5])
  })

  it('recusa iniciar sem conexao, em vez de capturar o vazio calado', () => {
    const { balanca } = balancaFalsa()
    const r = balanca.iniciarDiagnostico()
    expect(r.ok).toBe(false)
    expect(r.erro).toMatch(/desconectada/i)
  })

  it('desconectar encerra a captura', () => {
    const { balanca } = balancaFalsa()
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    balanca.iniciarDiagnostico()
    expect(balanca.diagnosticoAtivo()).toBe(true)
    balanca.desconectar()
    expect(balanca.diagnosticoAtivo()).toBe(false)
  })

  it('entrega a linha ja formatada, para o renderer so concatenar', () => {
    // O texto do "Copiar tudo" e a juncao dessas linhas na ordem de chegada.
    const em = new Date(2024, 0, 1, 8, 0, 0, 0).getTime()
    const { porta, balanca } = balancaFalsa({ agora: () => em })
    const linhas = []
    balanca.aoDiagnostico(d => linhas.push(d.linha))
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    balanca.iniciarDiagnostico()

    porta.receber(pacote('00500'))
    porta.receber(Buffer.from([ENQ]))

    expect(linhas.join('\n')).toBe(
      '[08:00:00.000] 02 30 30 35 30 30 0D\n' +
      '[08:00:00.000] 05'
    )
  })
})

describe('ENQ periodico durante o diagnostico', () => {
  afterEach(() => { vi.useRealTimers() })

  it('dispara ENQ na hora e a cada intervalo quando o modo e enq', () => {
    // Balanca em modo sob demanda fica muda; sem cutucar, a captura sai vazia
    // e o cliente conclui que "nao funciona" sem nenhum dado para mandar.
    vi.useFakeTimers()
    const { porta, balanca } = balancaFalsa()
    balanca.conectar({ porta: 'COM3', modo: 'enq' })
    porta.escrito.length = 0

    balanca.iniciarDiagnostico({ intervaloEnqMs: 1000 })
    expect(porta.escrito).toEqual([Buffer.from([ENQ])])

    vi.advanceTimersByTime(3000)
    expect(porta.escrito).toHaveLength(4)
    expect(porta.escrito.every(b => b.equals(Buffer.from([ENQ])))).toBe(true)
  })

  it('nao cutuca a balanca no modo continuo', () => {
    vi.useFakeTimers()
    const { porta, balanca } = balancaFalsa()
    balanca.conectar({ porta: 'COM3', modo: 'continuo' })
    balanca.iniciarDiagnostico({ intervaloEnqMs: 1000 })
    vi.advanceTimersByTime(5000)
    expect(porta.escrito).toEqual([])
  })

  it('parar a captura interrompe o ENQ periodico', () => {
    vi.useFakeTimers()
    const { porta, balanca } = balancaFalsa()
    balanca.conectar({ porta: 'COM3', modo: 'enq' })
    balanca.iniciarDiagnostico({ intervaloEnqMs: 1000 })
    balanca.pararDiagnostico()
    porta.escrito.length = 0
    vi.advanceTimersByTime(5000)
    expect(porta.escrito).toEqual([])
  })
})
