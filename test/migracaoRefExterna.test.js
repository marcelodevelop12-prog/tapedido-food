import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { abrirBancoLimpo, reabrirBanco } = require('./helpers/banco.js')

// A migration roda no require de db.js. Para simular a loja que atualiza o app
// com o banco ja sujo, o teste desfaz o estado da versao nova (derruba o indice),
// planta as duplicatas e reabre o modulo — que e o que acontece quando o cliente
// abre o PDV atualizado pela primeira vez.

let ctx, arquivo, db

beforeEach(() => {
  ctx = abrirBancoLimpo()
  arquivo = process.env.TAPEDIDO_DB_PATH
  db = ctx.db
  db.caixa.abrir({ valorInicial: 0 })
})

afterEach(() => ctx.fechar())

function bruto() { return db.getRawDb() }

// Grava direto na tabela, sem passar pelo dedupe do lancarVenda — e o unico
// jeito de recriar o estado que a versao antiga do app deixava.
function plantarDuplicata({ ref, valor, forma = 'pix', quando, sessaoId }) {
  return bruto().prepare(`
    INSERT INTO caixa_movimentacoes (sessao_id, tipo, forma_pagamento, valor, descricao, ref_externa, criado_em)
    VALUES (?, 'venda', ?, ?, 'Mesa 1', ?, ?)
  `).run(sessaoId, forma, valor, ref, quando).lastInsertRowid
}

function derrubarIndice() {
  bruto().exec('DROP INDEX IF EXISTS idx_caixa_mov_ref')
}

function reabrir() {
  const arq = arquivo
  try { bruto().close() } catch {}
  db = reabrirBanco(arq)
  return db
}

function movimentacoes() {
  return bruto().prepare('SELECT * FROM caixa_movimentacoes ORDER BY id').all()
}

function logs() {
  return bruto().prepare("SELECT * FROM migration_log WHERE migracao = 'ref_externa_duplicada' ORDER BY id").all()
}

function indiceExiste() {
  return !!bruto().prepare(
    "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_caixa_mov_ref'"
  ).get()
}

describe('limpeza automatica de ref_externa duplicada', () => {
  it('apaga as repetidas, mantem a primeira gravacao e cria o indice', () => {
    const sessao = db.caixa.sessaoAtual()
    derrubarIndice()
    const primeiro = plantarDuplicata({ ref: 'comanda:x', valor: 30, quando: '2026-09-01T10:00:00.000Z', sessaoId: sessao.id })
    const segundo = plantarDuplicata({ ref: 'comanda:x', valor: 30, quando: '2026-09-01T10:00:04.000Z', sessaoId: sessao.id })

    reabrir()

    const ids = movimentacoes().map(m => m.id)
    expect(ids).toContain(primeiro)
    expect(ids).not.toContain(segundo)
    expect(indiceExiste()).toBe(true)
  })

  it('mantem a linha de menor id mesmo quando o criado_em esta fora de ordem', () => {
    // O relogio da maquina pode andar para tras; o id do SQLite, nao.
    const sessao = db.caixa.sessaoAtual()
    derrubarIndice()
    const primeiro = plantarDuplicata({ ref: 'comanda:y', valor: 20, quando: '2026-09-01T23:00:00.000Z', sessaoId: sessao.id })
    plantarDuplicata({ ref: 'comanda:y', valor: 20, quando: '2026-09-01T08:00:00.000Z', sessaoId: sessao.id })

    reabrir()

    expect(movimentacoes().map(m => m.id)).toEqual([primeiro])
  })

  it('desconta do total da sessao o que foi apagado', () => {
    // A duplicata nao so criou uma linha: ela somou de novo em total_pix quando
    // foi gravada. Apagar a linha sem descontar deixaria o caixa inflado.
    const sessao = db.caixa.sessaoAtual()
    derrubarIndice()
    plantarDuplicata({ ref: 'comanda:z', valor: 55, quando: '2026-09-01T13:00:00.000Z', sessaoId: sessao.id })
    plantarDuplicata({ ref: 'comanda:z', valor: 55, quando: '2026-09-01T13:00:02.000Z', sessaoId: sessao.id })
    bruto().prepare('UPDATE caixa_sessoes SET total_pix = 110 WHERE id = ?').run(sessao.id)

    reabrir()

    expect(bruto().prepare('SELECT total_pix FROM caixa_sessoes WHERE id = ?').get(sessao.id).total_pix).toBe(55)
  })

  it('nao desconta nada quando a forma de pagamento nunca entrou em coluna nenhuma', () => {
    // Forma nao mapeada grava a movimentacao mas nao soma em total nenhum —
    // descontar aqui criaria um buraco no caixa.
    const sessao = db.caixa.sessaoAtual()
    derrubarIndice()
    plantarDuplicata({ ref: 'comanda:w', valor: 40, forma: 'vale refeicao', quando: '2026-09-01T10:00:00.000Z', sessaoId: sessao.id })
    plantarDuplicata({ ref: 'comanda:w', valor: 40, forma: 'vale refeicao', quando: '2026-09-01T10:00:03.000Z', sessaoId: sessao.id })
    bruto().prepare('UPDATE caixa_sessoes SET total_dinheiro = 0, total_pix = 0 WHERE id = ?').run(sessao.id)

    reabrir()

    const s = bruto().prepare('SELECT * FROM caixa_sessoes WHERE id = ?').get(sessao.id)
    expect(s.total_dinheiro).toBe(0)
    expect(s.total_pix).toBe(0)
    expect(movimentacoes()).toHaveLength(1)
  })

  it('limpa varios grupos de uma vez', () => {
    const sessao = db.caixa.sessaoAtual()
    derrubarIndice()
    plantarDuplicata({ ref: 'a', valor: 10, quando: '2026-09-01T10:00:00.000Z', sessaoId: sessao.id })
    plantarDuplicata({ ref: 'a', valor: 10, quando: '2026-09-01T10:00:01.000Z', sessaoId: sessao.id })
    plantarDuplicata({ ref: 'b', valor: 20, quando: '2026-09-01T11:00:00.000Z', sessaoId: sessao.id })
    plantarDuplicata({ ref: 'b', valor: 20, quando: '2026-09-01T11:00:01.000Z', sessaoId: sessao.id })
    plantarDuplicata({ ref: 'b', valor: 20, quando: '2026-09-01T11:00:02.000Z', sessaoId: sessao.id })

    reabrir()

    expect(movimentacoes()).toHaveLength(2)
    expect(logs()).toHaveLength(3)
  })

  it('nao encosta em linhas sem ref_externa', () => {
    const sessao = db.caixa.sessaoAtual()
    db.caixa.sangria({ valor: 5 })
    db.caixa.sangria({ valor: 6 })
    db.caixa.registrarVenda({ valor: 7, formaPagamento: 'dinheiro' })
    derrubarIndice()
    plantarDuplicata({ ref: 'comanda:q', valor: 9, quando: '2026-09-01T10:00:00.000Z', sessaoId: sessao.id })
    plantarDuplicata({ ref: 'comanda:q', valor: 9, quando: '2026-09-01T10:00:02.000Z', sessaoId: sessao.id })

    reabrir()

    const semRef = movimentacoes().filter(m => m.ref_externa === null)
    expect(semRef).toHaveLength(3)
  })
})

describe('banco ja limpo', () => {
  it('nao perde nenhuma linha quando nao ha duplicata', () => {
    db.caixa.registrarVenda({ valor: 10, formaPagamento: 'pix', refExterna: 'comanda:a' })
    db.caixa.registrarVenda({ valor: 20, formaPagamento: 'dinheiro', refExterna: 'comanda:b' })
    db.caixa.sangria({ valor: 5 })
    const antes = movimentacoes()
    const sessaoAntes = db.caixa.sessaoAtual()

    reabrir()

    expect(movimentacoes()).toEqual(antes)
    expect(logs()).toHaveLength(0)
    const depois = bruto().prepare('SELECT * FROM caixa_sessoes WHERE id = ?').get(sessaoAntes.id)
    expect(depois.total_pix).toBe(sessaoAntes.total_pix)
    expect(depois.total_dinheiro).toBe(sessaoAntes.total_dinheiro)
  })

  it('rodar a migration de novo nao apaga nem registra nada a mais', () => {
    const sessao = db.caixa.sessaoAtual()
    derrubarIndice()
    plantarDuplicata({ ref: 'comanda:r', valor: 12, quando: '2026-09-01T10:00:00.000Z', sessaoId: sessao.id })
    plantarDuplicata({ ref: 'comanda:r', valor: 12, quando: '2026-09-01T10:00:01.000Z', sessaoId: sessao.id })

    reabrir()
    const depoisDaPrimeira = movimentacoes()
    const logsPrimeira = logs()
    const totalPrimeira = bruto().prepare('SELECT total_pix FROM caixa_sessoes WHERE id = ?').get(sessao.id).total_pix

    reabrir()

    expect(movimentacoes()).toEqual(depoisDaPrimeira)
    expect(logs()).toEqual(logsPrimeira)
    expect(bruto().prepare('SELECT total_pix FROM caixa_sessoes WHERE id = ?').get(sessao.id).total_pix).toBe(totalPrimeira)
  })

  it('abrir tres vezes seguidas mantem o banco estavel', () => {
    db.caixa.registrarVenda({ valor: 10, formaPagamento: 'pix', refExterna: 'comanda:s' })
    reabrir(); reabrir(); reabrir()
    expect(movimentacoes()).toHaveLength(1)
    expect(indiceExiste()).toBe(true)
  })
})

describe('log da limpeza', () => {
  it('registra o que foi removido, com o que precisa para auditar depois', () => {
    const sessao = db.caixa.sessaoAtual()
    derrubarIndice()
    const mantido = plantarDuplicata({ ref: 'comanda:log', valor: 33.5, quando: '2026-09-01T10:00:00.000Z', sessaoId: sessao.id })
    const removido = plantarDuplicata({ ref: 'comanda:log', valor: 33.5, quando: '2026-09-01T10:00:06.000Z', sessaoId: sessao.id })

    reabrir()

    const [linha] = logs()
    expect(linha.ref_externa).toBe('comanda:log')
    expect(linha.id_removido).toBe(removido)
    expect(linha.id_mantido).toBe(mantido)
    expect(linha.valor).toBe(33.5)
    expect(linha.forma_pagamento).toBe('pix')
    expect(linha.sessao_id).toBe(sessao.id)
    expect(linha.coluna_ajustada).toBe('total_pix')
    expect(linha.criado_em_original).toBe('2026-09-01T10:00:06.000Z')
    expect(linha.executado_em).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('a tabela de log sobrevive a reaberturas', () => {
    const sessao = db.caixa.sessaoAtual()
    derrubarIndice()
    plantarDuplicata({ ref: 'comanda:p', valor: 1, quando: '2026-09-01T10:00:00.000Z', sessaoId: sessao.id })
    plantarDuplicata({ ref: 'comanda:p', valor: 1, quando: '2026-09-01T10:00:01.000Z', sessaoId: sessao.id })

    reabrir()
    reabrir()

    expect(logs()).toHaveLength(1)
  })
})
