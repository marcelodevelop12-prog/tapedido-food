import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { criarSupervisor } = require('../electron/realtimeSupervisor.js')

// O canal do realtime cai calado: o supabase-js avisa por um status no callback
// do subscribe e mais nada acontece. Sem isto a tela fica com a cara de quem
// esta atualizada, mostrando dado velho — o pior tipo de falha num PDV, porque
// o dono olha o caixa consolidado e acredita.

function montar(extra = {}) {
  const estados = []
  const renovar = extra.renovar ?? vi.fn(async () => ({ sucesso: true }))
  const reconectar = extra.reconectar ?? vi.fn(async () => {})
  const aoStatus = criarSupervisor({
    renovar,
    reconectar,
    aoEstado: (e) => estados.push(e),
  })
  return { aoStatus, estados, renovar, reconectar }
}

describe('canal saudavel', () => {
  it('SUBSCRIBED reporta ok e nao mexe em nada', async () => {
    const { aoStatus, estados, renovar, reconectar } = montar()
    await aoStatus('SUBSCRIBED')
    expect(estados).toEqual(['ok'])
    expect(renovar).not.toHaveBeenCalled()
    expect(reconectar).not.toHaveBeenCalled()
  })

  it('CLOSED e ignorado — e o que o removeChannel provoca ao desmontar a tela', async () => {
    const { aoStatus, estados, reconectar } = montar()
    await aoStatus('CLOSED')
    expect(estados).toEqual([])
    expect(reconectar).not.toHaveBeenCalled()
  })

  it('status intermediario nao vira alarme', async () => {
    const { aoStatus, estados } = montar()
    await aoStatus('JOINING')
    expect(estados).toEqual([])
  })
})

describe('primeira falha', () => {
  it('renova a sessao e reconecta uma vez', async () => {
    const { aoStatus, estados, renovar, reconectar } = montar()

    await aoStatus('CHANNEL_ERROR')

    expect(renovar).toHaveBeenCalledTimes(1)
    expect(reconectar).toHaveBeenCalledTimes(1)
    expect(estados).toEqual(['reconectando'])
  })

  it('renova antes de reconectar — reconectar com o token recusado repetiria a falha', async () => {
    const ordem = []
    const { aoStatus } = montar({
      renovar: vi.fn(async () => { ordem.push('renovar') }),
      reconectar: vi.fn(async () => { ordem.push('reconectar') }),
    })

    await aoStatus('CHANNEL_ERROR')

    expect(ordem).toEqual(['renovar', 'reconectar'])
  })

  it('TIMED_OUT conta como falha, igual a CHANNEL_ERROR', async () => {
    const { aoStatus, reconectar } = montar()
    await aoStatus('TIMED_OUT')
    expect(reconectar).toHaveBeenCalledTimes(1)
  })

  it('a reconexao acontece mesmo se a renovacao falhar — pode ser so rede instavel', async () => {
    const { aoStatus, reconectar } = montar({
      renovar: vi.fn(async () => ({ sucesso: false, indisponivel: true })),
    })
    await aoStatus('CHANNEL_ERROR')
    expect(reconectar).toHaveBeenCalledTimes(1)
  })

  it('renovar que lanca nao impede a reconexao', async () => {
    const { aoStatus, reconectar, estados } = montar({
      renovar: vi.fn(async () => { throw new Error('sem rede') }),
    })
    await aoStatus('CHANNEL_ERROR')
    expect(reconectar).toHaveBeenCalledTimes(1)
    expect(estados).toEqual(['reconectando'])
  })

  it('reconectar que lanca cai direto para caido', async () => {
    const { aoStatus, estados } = montar({
      reconectar: vi.fn(async () => { throw new Error('canal nao subiu') }),
    })
    await aoStatus('CHANNEL_ERROR')
    expect(estados).toEqual(['reconectando', 'caido'])
  })
})

describe('segunda falha: para de tentar', () => {
  it('marca caido e nao tenta de novo', async () => {
    const { aoStatus, estados, renovar, reconectar } = montar()

    await aoStatus('CHANNEL_ERROR')
    await aoStatus('CHANNEL_ERROR')

    expect(renovar).toHaveBeenCalledTimes(1)
    expect(reconectar).toHaveBeenCalledTimes(1)
    expect(estados).toEqual(['reconectando', 'caido'])
  })

  it('dez falhas seguidas continuam sendo uma unica tentativa', async () => {
    // Servidor de realtime fora do ar nao pode virar uma tempestade de
    // reconexoes — e o mesmo erro que ja estourou cota de egress antes.
    const { aoStatus, renovar, reconectar } = montar()

    for (let i = 0; i < 10; i++) await aoStatus('CHANNEL_ERROR')

    expect(renovar).toHaveBeenCalledTimes(1)
    expect(reconectar).toHaveBeenCalledTimes(1)
  })

  it('nao repete o estado caido a cada falha nova', async () => {
    const { aoStatus, estados } = montar()
    for (let i = 0; i < 5; i++) await aoStatus('CHANNEL_ERROR')
    expect(estados.filter(e => e === 'caido')).toHaveLength(1)
  })
})

describe('recuperacao', () => {
  it('reconectou de verdade: volta a ok e ganha nova tentativa', async () => {
    const { aoStatus, estados, reconectar } = montar()

    await aoStatus('CHANNEL_ERROR')
    // A reconexao vale: o canal novo reporta SUBSCRIBED neste mesmo supervisor.
    await aoStatus('SUBSCRIBED')
    // Uma queda muito depois, ja recuperada, merece nova tentativa — senao um
    // tropeco de rede pela manha deixaria a tela sem realtime o dia inteiro.
    await aoStatus('CHANNEL_ERROR')

    expect(reconectar).toHaveBeenCalledTimes(2)
    expect(estados).toEqual(['reconectando', 'ok', 'reconectando'])
  })

  it('caido tambem se recupera se o canal voltar sozinho', async () => {
    const { aoStatus, estados } = montar()
    await aoStatus('CHANNEL_ERROR')
    await aoStatus('CHANNEL_ERROR')
    await aoStatus('SUBSCRIBED')
    expect(estados).toEqual(['reconectando', 'caido', 'ok'])
  })
})
