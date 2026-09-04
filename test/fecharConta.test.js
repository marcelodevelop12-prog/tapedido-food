import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { abrirBancoLimpo } = require('./helpers/banco.js')

let ctx, mesa, comanda

beforeEach(() => {
  ctx = abrirBancoLimpo()
  ctx.db.caixa.abrir({ valorInicial: 0 })
  mesa = ctx.db.mesas.criar({ numero: 1, capacidade: 4 })
  comanda = ctx.db.comandas.abrir(mesa.id)
  ctx.db.comandas.addItem({
    comandaId: comanda.id, nomeItem: 'X-Burguer', quantidade: 2, precoUnitario: 15,
  })
})
afterEach(() => ctx.fechar())

function dadosPadrao(extra = {}) {
  return {
    mesaId: mesa.id,
    comandaId: comanda.id,
    total: 30,
    formaPagamento: 'pix',
    nomeMesa: 'Mesa 1',
    refExterna: `comanda-local:${comanda.id}`,
    itens: [{ nomeItem: 'X-Burguer', quantidade: 2, precoUnitario: 15, subtotal: 30 }],
    ...extra,
  }
}

function estado() {
  const bruto = ctx.db.getRawDb()
  return {
    movimentacoes: bruto.prepare("SELECT * FROM caixa_movimentacoes WHERE tipo = 'venda'").all(),
    pedidosMesa: bruto.prepare("SELECT * FROM pedidos WHERE tipo_entrega = 'mesa'").all(),
    comanda: bruto.prepare('SELECT * FROM comandas WHERE id = ?').get(comanda.id),
    mesa: bruto.prepare('SELECT * FROM mesas WHERE id = ?').get(mesa.id),
  }
}

describe('mesas.fecharConta', () => {
  it('lanca no caixa, fecha a comanda e cria o pedido de uma vez', () => {
    const r = ctx.db.mesas.fecharConta(dadosPadrao())
    expect(r.sucesso).toBe(true)

    const e = estado()
    expect(e.movimentacoes).toHaveLength(1)
    expect(e.movimentacoes[0].valor).toBe(30)
    expect(e.pedidosMesa).toHaveLength(1)
    expect(e.comanda.status).toBe('fechada')
    expect(e.mesa.status).toBe('livre')
  })

  it('soma no total da forma de pagamento da sessao', () => {
    ctx.db.mesas.fecharConta(dadosPadrao())
    expect(ctx.db.caixa.sessaoAtual().total_pix).toBe(30)
  })

  it('grava os itens no pedido, para o relatorio de lucro e a baixa de estoque', () => {
    const r = ctx.db.mesas.fecharConta(dadosPadrao())
    const itens = ctx.db.getRawDb()
      .prepare('SELECT * FROM itens_pedido WHERE pedido_id = ?').all(r.pedido.id)
    expect(itens).toHaveLength(1)
    expect(itens[0].quantidade).toBe(2)
  })

  it('nao deixa nada pela metade quando um dos passos falha', () => {
    // Era o buraco do fluxo antigo: tres IPCs soltos, e uma queda entre o
    // primeiro e o terceiro deixava dinheiro no caixa sem pedido nenhum.
    // Aqui a falha e injetada de verdade — o INSERT dos itens quebra.
    ctx.db.getRawDb().exec('DROP TABLE itens_pedido')

    expect(() => ctx.db.mesas.fecharConta(dadosPadrao())).toThrow()

    const e = estado()
    expect(e.movimentacoes).toHaveLength(0)
    expect(e.pedidosMesa).toHaveLength(0)
    expect(e.comanda.status).toBe('aberta')
    expect(e.mesa.status).toBe('ocupada')
  })

  it('recusa quando nao ha caixa aberto, sem tocar na comanda', () => {
    ctx.db.caixa.fechar({ valorFinal: 0 })
    const r = ctx.db.mesas.fecharConta(dadosPadrao())

    expect(r.erro).toMatch(/caixa/i)
    const e = estado()
    expect(e.pedidosMesa).toHaveLength(0)
    expect(e.comanda.status).toBe('aberta')
    expect(e.mesa.status).toBe('ocupada')
  })

  it('nao lanca a venda duas vezes com a mesma refExterna', () => {
    // Clique duplo ou eco do realtime do app do garcom.
    ctx.db.mesas.fecharConta(dadosPadrao())
    const segunda = ctx.db.mesas.fecharConta(dadosPadrao())

    expect(segunda.duplicada).toBe(true)
    const e = estado()
    expect(e.movimentacoes).toHaveLength(1)
    expect(e.pedidosMesa).toHaveLength(1)
    expect(ctx.db.caixa.sessaoAtual().total_pix).toBe(30)
  })

  it('fecha mesa aberta pelo garcom, que nao tem comanda local', () => {
    const outra = ctx.db.mesas.criar({ numero: 2, capacidade: 2 })
    const r = ctx.db.mesas.fecharConta({
      mesaId: outra.id,
      comandaId: null,
      total: 45,
      formaPagamento: 'dinheiro',
      nomeMesa: 'Mesa 2',
      refExterna: 'comanda:uuid-do-garcom',
      itens: [{ nomeItem: 'Pizza', quantidade: 1, precoUnitario: 45, subtotal: 45 }],
    })

    expect(r.sucesso).toBe(true)
    const bruto = ctx.db.getRawDb()
    expect(bruto.prepare('SELECT status FROM mesas WHERE id = ?').get(outra.id).status).toBe('livre')
    expect(bruto.prepare("SELECT COUNT(*) c FROM pedidos WHERE tipo_entrega = 'mesa'").get().c).toBe(1)
  })

  it('recusa total negativo', () => {
    const r = ctx.db.mesas.fecharConta(dadosPadrao({ total: -30 }))
    expect(r.erro).toMatch(/total/i)
    expect(estado().movimentacoes).toHaveLength(0)
  })

  it('devolve o pedido criado para a tela imprimir o recibo', () => {
    const r = ctx.db.mesas.fecharConta(dadosPadrao())
    expect(r.pedido.numero_pedido).toBeGreaterThan(0)
    expect(r.pedido.tipo_entrega).toBe('mesa')
    expect(r.pedido.total).toBe(30)
  })
})
