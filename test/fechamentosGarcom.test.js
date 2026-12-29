import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { abrirBancoLimpo } = require('./helpers/banco.js')
const { criarImportadorFechamentos } = require('../electron/fechamentosGarcom')

let ctx
let registro
beforeEach(() => {
  ctx = abrirBancoLimpo()
  const produto = ctx.db.produtos.criar({ nome: 'Água', preco: 8, estoqueAtual: 10 })
  registro = {
    id: 1,
    comanda_id: 'comanda-testada',
    mesa_nome: 'Mesa 2',
    forma_pagamento: 'PIX',
    total: 16,
    itens: [{ menuItemId: produto.id, nomeItem: 'Água', quantidade: 2, precoUnitario: 8 }],
  }
})
afterEach(() => ctx.fechar())

function saldo() {
  return ctx.db.produtos.listar().find(p => p.id === registro.itens[0].menuItemId).estoque_atual
}

describe('fechamentos do Garçom', () => {
  it('espera o caixa abrir e confirma apenas depois de gravar toda a venda', async () => {
    const confirmar = vi.fn()
    const importar = criarImportadorFechamentos({
      listar: async id => id === 0 ? [registro] : [],
      registrar: r => ctx.db.caixa.registrarFechamentoGarcom(r),
      confirmar,
    })
    await importar()
    expect(confirmar).not.toHaveBeenCalled()
    expect(ctx.db.pedidos.listar()).toHaveLength(0)
    expect(saldo()).toBe(10)
    ctx.db.caixa.abrir({})
    await importar()
    expect(confirmar).toHaveBeenCalledWith(registro.id)
    expect(ctx.db.caixa.sessaoAtual().total_pix).toBe(16)
    expect(ctx.db.pedidos.listar()).toHaveLength(1)
    expect(saldo()).toBe(8)
  })

  it('recupera perda da confirmação remota sem duplicar caixa, pedido ou estoque', async () => {
    ctx.db.caixa.abrir({})
    const confirmar = vi.fn()
      .mockRejectedValueOnce(new Error('conexão caiu depois da gravação local'))
      .mockResolvedValueOnce(undefined)
    const aoRegistrar = vi.fn()
    const dependencias = {
      listar: async id => id === 0 ? [registro] : [],
      registrar: r => ctx.db.caixa.registrarFechamentoGarcom(r),
      confirmar,
      aoRegistrar,
    }
    const importar = criarImportadorFechamentos(dependencias)
    const primeiro = importar()
    expect(importar()).toBe(primeiro)
    await primeiro
    ctx.db.caixa.fechar({})
    await criarImportadorFechamentos(dependencias)()
    expect(confirmar).toHaveBeenCalledTimes(2)
    expect(aoRegistrar).toHaveBeenCalledTimes(1)
    expect(ctx.db.pedidos.listar()).toHaveLength(1)
    expect(ctx.db.getRawDb().prepare('SELECT count(*) AS n FROM caixa_movimentacoes').get().n).toBe(1)
    expect(saldo()).toBe(8)
  })

  it('desfaz o pagamento se gravar o pedido falhar, deixando o fechamento recuperável', () => {
    ctx.db.caixa.abrir({})
    const sqlite = ctx.db.getRawDb()
    sqlite.exec("CREATE TRIGGER falhar_pedido BEFORE INSERT ON pedidos BEGIN SELECT RAISE(ABORT,'simulação'); END")
    expect(() => ctx.db.caixa.registrarFechamentoGarcom(registro)).toThrow('simulação')
    expect(ctx.db.caixa.sessaoAtual().total_pix).toBe(0)
    expect(ctx.db.pedidos.listar()).toHaveLength(0)
    expect(saldo()).toBe(10)
    sqlite.exec('DROP TRIGGER falhar_pedido')
    expect(ctx.db.caixa.registrarFechamentoGarcom(registro).pedido.total).toBe(16)
    expect(ctx.db.caixa.sessaoAtual().total_pix).toBe(16)
    expect(saldo()).toBe(8)
  })

  it('limpa só os tickets da comanda importada, ainda que a mesa já tenha outra', () => {
    const dados = { mesa: registro.mesa_nome, nomeItem: 'Água', quantidade: 1 }
    const antigo = ctx.db.pedidosCozinha.criar({ ...dados, comandaId: registro.comanda_id })
    const novo = ctx.db.pedidosCozinha.criar({ ...dados, comandaId: 'outra-comanda' })
    ctx.db.caixa.abrir({})
    ctx.db.caixa.registrarFechamentoGarcom(registro)
    const tickets = ctx.db.getRawDb().prepare('SELECT id, status FROM pedidos_cozinha ORDER BY id').all()
    expect(tickets).toEqual([{ id: antigo.id, status: 'entregue' }, { id: novo.id, status: 'recebido' }])
  })
})
