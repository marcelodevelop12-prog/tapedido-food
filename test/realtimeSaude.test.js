import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  vigiarCanal, assinarSaude, saudeAtual, relatarEstado, esquecerCanal, _limpar,
} from '../src/lib/realtimeSaude.js'

// O indicador do PDV nasce daqui: o operador nao precisa saber qual dos quatro
// canais caiu, so que a tela parou de se atualizar sozinha.

beforeEach(() => _limpar())

function vigia(nome, extra = {}) {
  return vigiarCanal(nome, {
    renovar: extra.renovar ?? vi.fn(async () => ({ sucesso: true })),
    reconectar: extra.reconectar ?? vi.fn(async () => {}),
  })
}

describe('estado consolidado', () => {
  it('sem canal nenhum, nada esta quebrado', () => {
    expect(saudeAtual()).toBe('ok')
  })

  it('um canal caido derruba a saude geral, mesmo com os outros ok', async () => {
    const a = vigia('mesas')
    const b = vigia('pedidos')

    await a('SUBSCRIBED')
    await b('CHANNEL_ERROR')
    await b('CHANNEL_ERROR')

    expect(saudeAtual()).toBe('caido')
  })

  it('caido tem prioridade sobre reconectando', async () => {
    const a = vigia('mesas')
    const b = vigia('pedidos')

    await a('CHANNEL_ERROR') // reconectando
    await b('CHANNEL_ERROR')
    await b('CHANNEL_ERROR') // caido

    expect(saudeAtual()).toBe('caido')
  })

  it('todos de volta ao ar, a saude volta a ok', async () => {
    const a = vigia('mesas')
    await a('CHANNEL_ERROR')
    await a('CHANNEL_ERROR')
    expect(saudeAtual()).toBe('caido')

    await a('SUBSCRIBED')
    expect(saudeAtual()).toBe('ok')
  })
})

describe('aviso para a tela', () => {
  it('avisa o estado atual assim que alguem assina', () => {
    const visto = []
    assinarSaude((s) => visto.push(s))
    expect(visto).toEqual(['ok'])
  })

  it('o indicador aparece quando o canal cai de vez', async () => {
    const visto = []
    assinarSaude((s) => visto.push(s))
    const a = vigia('mesas')

    await a('CHANNEL_ERROR')
    await a('CHANNEL_ERROR')

    expect(visto).toEqual(['ok', 'reconectando', 'caido'])
  })

  it('assinatura cancelada para de receber', async () => {
    const visto = []
    const parar = assinarSaude((s) => visto.push(s))
    parar()

    const a = vigia('mesas')
    await a('CHANNEL_ERROR')

    expect(visto).toEqual(['ok'])
  })

  it('ouvinte que lanca nao impede os outros de receber', async () => {
    const visto = []
    assinarSaude(() => { throw new Error('componente desmontado') })
    assinarSaude((s) => visto.push(s))

    const a = vigia('mesas')
    await a('CHANNEL_ERROR')

    expect(visto).toContain('reconectando')
  })
})

describe('tentativa unica, nunca em laco', () => {
  it('renova e reconecta uma vez so, por mais que o canal insista em cair', async () => {
    const renovar = vi.fn(async () => ({ sucesso: true }))
    const reconectar = vi.fn(async () => {})
    const a = vigia('mesas', { renovar, reconectar })

    for (let i = 0; i < 8; i++) await a('CHANNEL_ERROR')

    expect(renovar).toHaveBeenCalledTimes(1)
    expect(reconectar).toHaveBeenCalledTimes(1)
    expect(saudeAtual()).toBe('caido')
  })

  it('renova antes de reconectar', async () => {
    const ordem = []
    const a = vigia('mesas', {
      renovar: vi.fn(async () => ordem.push('renovar')),
      reconectar: vi.fn(async () => ordem.push('reconectar')),
    })

    await a('CHANNEL_ERROR')

    expect(ordem).toEqual(['renovar', 'reconectar'])
  })

  it('reconexao que falha marca caido na hora', async () => {
    const a = vigia('mesas', {
      reconectar: vi.fn(async () => { throw new Error('nao subiu') }),
    })
    await a('CHANNEL_ERROR')
    expect(saudeAtual()).toBe('caido')
  })

  it('CLOSED nao alarma nem consome tentativa', async () => {
    const reconectar = vi.fn(async () => {})
    const a = vigia('mesas', { reconectar })

    await a('CLOSED')

    expect(saudeAtual()).toBe('ok')
    expect(reconectar).not.toHaveBeenCalled()
  })

  it('depois de reconectar com sucesso, uma nova queda ganha nova tentativa', async () => {
    const reconectar = vi.fn(async () => {})
    const a = vigia('mesas', { reconectar })

    await a('CHANNEL_ERROR')
    await a('SUBSCRIBED')
    await a('CHANNEL_ERROR')

    expect(reconectar).toHaveBeenCalledTimes(2)
  })
})

describe('canal do processo principal', () => {
  it('entra no calculo pelo IPC, sem passar por vigiarCanal', () => {
    relatarEstado('pdv-realtime', 'caido')
    expect(saudeAtual()).toBe('caido')
  })

  it('convive com os canais do renderer', async () => {
    const a = vigia('mesas')
    await a('SUBSCRIBED')
    relatarEstado('pdv-realtime', 'reconectando')
    expect(saudeAtual()).toBe('reconectando')
  })
})

describe('tela fechada', () => {
  it('esquecer o canal tira o aviso da frente do operador', async () => {
    const a = vigia('comanda-itens')
    await a('CHANNEL_ERROR')
    await a('CHANNEL_ERROR')
    expect(saudeAtual()).toBe('caido')

    // A tela da comanda foi fechada: o canal dela nao existe mais e nao faz
    // sentido continuar acusando falha por ele.
    esquecerCanal('comanda-itens')

    expect(saudeAtual()).toBe('ok')
  })

  it('esquecer canal desconhecido nao avisa ninguem a toa', () => {
    const visto = []
    assinarSaude((s) => visto.push(s))
    esquecerCanal('nao-existe')
    expect(visto).toEqual(['ok'])
  })
})
