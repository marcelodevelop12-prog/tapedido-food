import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { abrirBancoLimpo } = require('./helpers/banco')
const { criarImportadorCozinha } = require('../electron/cozinhaGarcom')

let ctx
let itens
let loja
let comanda
let criadoEm
let online
beforeEach(() => {
  ctx = abrirBancoLimpo()
  loja = 'loja-teste'
  comanda = { id: 'c1', loja_id: loja, status: 'aberta', mesa_id: 'm1' }
  criadoEm = new Date(Date.now() - 10_000).toISOString()
  itens = []
  online = true
})
afterEach(() => ctx.fechar())

function item(id, nome = 'Café') {
  return { id, comanda_id: comanda.id, loja_id: loja, nome_item: nome, quantidade: 1, created_at: criadoEm }
}

function cliente() {
  return {
    from(tabela) {
      const filtros = []
      let max = Infinity
      let inicio = 0
      const consulta = {
        select: () => consulta,
        eq: (k, v) => { filtros.push(row => row[k] === v); return consulta },
        gt: (k, v) => { filtros.push(row => row[k] > v); return consulta },
        in: (k, v) => { filtros.push(row => v.includes(row[k])); return consulta },
        order: () => consulta,
        limit: (v) => { max = v; return consulta },
        range: (a, b) => { inicio = a; max = b - a + 1; return consulta },
        then: (resolve) => {
          if (!online) return Promise.resolve({ error: Error('conexão interrompida') }).then(resolve)
          const dados = { comandas: [comanda], mesas: [{ id: 'm1', loja_id: loja, nome: 'Mesa de teste' }], comanda_itens: itens }
          return Promise.resolve({ data: dados[tabela].filter(row => filtros.every(fn => fn(row))).slice(inicio, inicio + max) }).then(resolve)
        },
      }
      return consulta
    },
  }
}
function preparar() {
  const nouvinte = vi.fn()
  const falha = vi.fn()
  const cancelou = vi.fn()
  const { importar, reconciliarCancelamentos } = criarImportadorCozinha({
    cliente, lojaId: loja, registrar: dados => ctx.db.pedidosCozinha.registrarItemRemoto(dados),
    listarAtivos: ids => ctx.db.pedidosCozinha.listarItensRemotosAtivos(ids),
    cancelar: ids => ctx.db.pedidosCozinha.cancelarItensRemotos(ids),
    aoNovoItem: nouvinte, aoCancelar: cancelou, aoFalhar: falha,
  })
  return { importar, reconciliarCancelamentos, nouvinte, cancelou, falha }
}

describe('recuperação da cozinha do Garçom', () => {
  it('recupera um item perdido e mantém uma linha por ID depois de notificações repetidas', async () => {
    const { importar, nouvinte, falha } = preparar()
    itens.push(item('i1'))
    await Promise.all([importar(), importar()])
    online = false
    itens.push(item('i2', 'Água'))
    await importar()
    expect(falha).toHaveBeenCalledTimes(1)
    expect(ctx.db.pedidosCozinha.listar()).toHaveLength(1)
    online = true
    await importar()
    await importar()
    expect(ctx.db.pedidosCozinha.listar().map(t => t.item_supabase_id)).toEqual(['i1', 'i2'])
    expect(nouvinte).toHaveBeenCalledTimes(2)
  })

  it('preserva um ticket antigo em preparo e separa dois itens iguais com IDs diferentes', async () => {
    const antigo = ctx.db.pedidosCozinha.criar({ comandaId: comanda.id, mesa: 'Mesa de teste', nomeItem: 'Café', quantidade: 1 })
    ctx.db.pedidosCozinha.atualizar({ id: antigo.id, status: 'em_preparo' })
    itens.push(item('i1'), item('i2'))
    const { importar, nouvinte } = preparar()
    await importar()
    const tickets = ctx.db.getRawDb().prepare('SELECT id, item_supabase_id, status FROM pedidos_cozinha ORDER BY id').all()
    expect(tickets).toEqual([
      { id: antigo.id, item_supabase_id: 'i1', status: 'em_preparo' },
      { id: antigo.id + 1, item_supabase_id: 'i2', status: 'recebido' },
    ])
    expect(nouvinte).toHaveBeenCalledTimes(1)
  })

  it('mantém item de comanda aberta visível após a virada do dia, sem importar outra loja', async () => {
    itens.push({ ...item('i1'), created_at: new Date(Date.now() - 26 * 3600000).toISOString() })
    itens.push({ ...item('outra-loja'), loja_id: 'outra' })
    const { importar } = preparar()
    await importar()
    expect(ctx.db.pedidosCozinha.listar().map(t => t.item_supabase_id)).toEqual(['i1'])
  })

  it('não coloca na fila de preparo itens de uma comanda que fechou durante a queda', async () => {
    itens.push(item('i1'))
    comanda.status = 'fechada'
    const { importar, nouvinte } = preparar()
    await importar()
    expect(ctx.db.pedidosCozinha.listar()).toHaveLength(0)
    expect(nouvinte).not.toHaveBeenCalled()
  })

  it('cancela um item em preparo só após confirmar que foi removido e mantém o cancelamento ao fechar', async () => {
    const { importar, cancelou, falha } = preparar()
    itens.push({ ...item('i1'), created_at: new Date(Date.now() - 26 * 3600000).toISOString() }, item('i2', 'Água'))
    await importar()
    const cozinha = ctx.db.pedidosCozinha
    const cafe = cozinha.listar().find(ticket => ticket.item_supabase_id === 'i1')
    cozinha.atualizar({ id: cafe.id, status: 'em_preparo' })
    itens.shift()
    online = false
    await importar()
    expect(falha).toHaveBeenCalledTimes(1)
    expect(cozinha.listar().find(ticket => ticket.id === cafe.id).status).toBe('em_preparo')
    online = true
    await importar()
    await importar()
    expect(cancelou).toHaveBeenCalledTimes(1)
    expect(cozinha.atualizar({ id: cafe.id, status: 'pronto' }).status).toBe('cancelado')

    ctx.db.caixa.abrir({})
    ctx.db.caixa.registrarFechamentoGarcom({ comanda_id: comanda.id, mesa_nome: 'Mesa de teste', forma_pagamento: 'PIX', total: 5, itens: [] })
    expect(cozinha.listar().map(ticket => [ticket.item_supabase_id, ticket.status])).toEqual([
      ['i1', 'cancelado'], ['i2', 'entregue'],
    ])
  })

  it('verifica os itens de uma comanda que fechou antes da reconciliação periódica', async () => {
    const { importar, reconciliarCancelamentos } = preparar()
    itens.push(item('i1'), item('i2', 'Água'))
    await importar()
    itens.shift()
    comanda.status = 'fechada'
    await reconciliarCancelamentos([comanda.id])
    expect(ctx.db.pedidosCozinha.listar().map(ticket => [ticket.item_supabase_id, ticket.status])).toEqual([
      ['i1', 'cancelado'], ['i2', 'recebido'],
    ])
  })
})
