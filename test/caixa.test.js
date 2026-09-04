import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { abrirBancoLimpo } = require('./helpers/banco.js')

let ctx
beforeEach(() => {
  ctx = abrirBancoLimpo()
  ctx.db.caixa.abrir({ valorInicial: 100 })
})
afterEach(() => ctx.fechar())

describe('caixa.registrarVenda', () => {
  it('soma na coluna da forma de pagamento', () => {
    ctx.db.caixa.registrarVenda({ valor: 50, formaPagamento: 'pix', descricao: 'Mesa 1' })
    const sessao = ctx.db.caixa.sessaoAtual()
    expect(sessao.total_pix).toBe(50)
    expect(sessao.total_dinheiro).toBe(0)
  })

  it('normaliza variantes da forma de pagamento', () => {
    // O PDV grava 'pix'/'debito'; o app do garcom grava 'PIX'/'Débito'. Sem
    // normalizar, o valor entrava como forma desconhecida e sumia do total da
    // sessao sem aviso nenhum ao lojista.
    ctx.db.caixa.registrarVenda({ valor: 10, formaPagamento: 'PIX', descricao: 'a' })
    ctx.db.caixa.registrarVenda({ valor: 20, formaPagamento: 'Débito', descricao: 'b' })
    ctx.db.caixa.registrarVenda({ valor: 30, formaPagamento: 'cartao de credito', descricao: 'c' })
    const s = ctx.db.caixa.sessaoAtual()
    expect(s.total_pix).toBe(10)
    expect(s.total_debito).toBe(20)
    expect(s.total_credito).toBe(30)
  })

  it('avisa quando a forma de pagamento nao entra em nenhum total', () => {
    // Grava a movimentacao mas nao soma em coluna nenhuma. O aviso existe para
    // a tela mostrar: antes isso so ia para o console e o caixa fechava sem
    // bater, sem explicacao.
    const r = ctx.db.caixa.registrarVenda({ valor: 25, formaPagamento: 'vale refeicao' })
    expect(r.aviso).toMatch(/não entra no total/)
    const s = ctx.db.caixa.sessaoAtual()
    expect(s.total_dinheiro + s.total_pix + s.total_debito + s.total_credito).toBe(0)
  })

  it('nao lanca a mesma venda duas vezes quando ha refExterna', () => {
    // Defesa contra o eco do realtime do app do garcom: o PDV fecha a mesa e o
    // evento volta pelo canal, tentando lancar de novo.
    ctx.db.caixa.registrarVenda({ valor: 40, formaPagamento: 'dinheiro', refExterna: 'comanda:abc' })
    const segunda = ctx.db.caixa.registrarVenda({ valor: 40, formaPagamento: 'dinheiro', refExterna: 'comanda:abc' })
    expect(segunda.duplicada).toBe(true)
    expect(ctx.db.caixa.sessaoAtual().total_dinheiro).toBe(40)
  })

  it('lanca vendas distintas com referencias distintas', () => {
    ctx.db.caixa.registrarVenda({ valor: 10, formaPagamento: 'dinheiro', refExterna: 'comanda:a' })
    ctx.db.caixa.registrarVenda({ valor: 15, formaPagamento: 'dinheiro', refExterna: 'comanda:b' })
    expect(ctx.db.caixa.sessaoAtual().total_dinheiro).toBe(25)
  })

  it('recusa lancamento com o caixa fechado', () => {
    const outro = abrirBancoLimpo() // sem abrir caixa
    const r = outro.db.caixa.registrarVenda({ valor: 10, formaPagamento: 'pix' })
    expect(r.erro).toMatch(/Nenhum caixa aberto/)
    outro.fechar()
  })

  it('sangria e suprimento entram no saldo', () => {
    ctx.db.caixa.registrarVenda({ valor: 100, formaPagamento: 'dinheiro', refExterna: 'v:1' })
    ctx.db.caixa.sangria({ valor: 30, descricao: 'troco' })
    ctx.db.caixa.suprimento({ valor: 20, descricao: 'reforco' })
    const s = ctx.db.caixa.sessaoAtual()
    expect(s.total_sangria).toBe(30)
    expect(s.total_suprimento).toBe(20)
    // saldo em dinheiro = inicial + vendas em dinheiro + suprimento - sangria
    expect(s.valor_inicial + s.total_dinheiro + s.total_suprimento - s.total_sangria).toBe(190)
  })
})

// ── Sangria e suprimento (auditoria #8) ──────────────────────────────────────

describe('caixa.sangria', () => {
  it('registra a movimentacao e soma no total da sessao', () => {
    ctx.db.caixa.sangria({ valor: 30, descricao: 'Troco' })
    const s = ctx.db.caixa.sessaoAtual()
    expect(s.total_sangria).toBe(30)
    expect(ctx.db.caixa.movimentacoes(s.id).some(m => m.tipo === 'sangria')).toBe(true)
  })

  it('recusa valor negativo em vez de aumentar o caixa', () => {
    // Sangria negativa somava um valor negativo em total_sangria, que e
    // subtraido do esperado no fechamento — ou seja, inflava o caixa.
    const r = ctx.db.caixa.sangria({ valor: -50, descricao: 'Troco' })
    expect(r.erro).toMatch(/positivo/i)
    const s = ctx.db.caixa.sessaoAtual()
    expect(s.total_sangria).toBe(0)
    expect(ctx.db.caixa.movimentacoes(s.id)).toHaveLength(0)
  })

  it('recusa valor zero, ausente ou nao numerico', () => {
    for (const valor of [0, null, undefined, 'abc', NaN]) {
      expect(ctx.db.caixa.sangria({ valor }).erro, String(valor)).toMatch(/positivo/i)
    }
    expect(ctx.db.caixa.sessaoAtual().total_sangria).toBe(0)
  })

  it('nao grava movimentacao sem atualizar o total', () => {
    // INSERT e UPDATE soltos: uma falha entre os dois deixava a movimentacao
    // registrada e o total da sessao sem ela, e o caixa fechava sem bater.
    ctx.db.caixa.sangria({ valor: 10 })
    ctx.db.caixa.sangria({ valor: 15 })
    const s = ctx.db.caixa.sessaoAtual()
    const soma = ctx.db.caixa.movimentacoes(s.id)
      .filter(m => m.tipo === 'sangria')
      .reduce((t, m) => t + m.valor, 0)
    expect(s.total_sangria).toBe(soma)
  })
})

describe('caixa.suprimento', () => {
  it('registra e soma no total da sessao', () => {
    ctx.db.caixa.suprimento({ valor: 80 })
    expect(ctx.db.caixa.sessaoAtual().total_suprimento).toBe(80)
  })

  it('recusa valor negativo', () => {
    const r = ctx.db.caixa.suprimento({ valor: -80 })
    expect(r.erro).toMatch(/positivo/i)
    expect(ctx.db.caixa.sessaoAtual().total_suprimento).toBe(0)
  })
})

describe('caixa.abrir', () => {
  it('recusa valor inicial negativo', () => {
    ctx.db.caixa.fechar({ valorFinal: 0 })
    const r = ctx.db.caixa.abrir({ valorInicial: -100 })
    expect(r.erro).toMatch(/negativo/i)
    expect(ctx.db.caixa.sessaoAtual()).toBeFalsy()
  })

  it('aceita abrir com zero', () => {
    ctx.db.caixa.fechar({ valorFinal: 0 })
    const r = ctx.db.caixa.abrir({ valorInicial: 0 })
    expect(r.erro).toBeUndefined()
    expect(r.valor_inicial).toBe(0)
  })

  it('nao abre uma segunda sessao quando ja existe uma aberta', () => {
    const r = ctx.db.caixa.abrir({ valorInicial: 500 })
    expect(r.jaEstavaAberto).toBe(true)
    const abertas = ctx.db.getRawDb()
      .prepare("SELECT COUNT(*) c FROM caixa_sessoes WHERE status = 'aberto'").get()
    expect(abertas.c).toBe(1)
  })
})

// ── Dedupe garantido pelo banco (auditoria #5) ───────────────────────────────

describe('unicidade de ref_externa', () => {
  it('o banco recusa duas movimentacoes com a mesma ref_externa', () => {
    // O dedupe de lancarVenda era so um SELECT antes do INSERT: duas instancias
    // do app podiam passar as duas pelo check e lancar a venda em dobro. Agora
    // quem garante e um indice unico, que nenhum caminho consegue driblar.
    ctx.db.caixa.registrarVenda({ valor: 10, formaPagamento: 'pix', refExterna: 'comanda:x' })
    const bruto = ctx.db.getRawDb()
    const sessao = ctx.db.caixa.sessaoAtual()
    expect(() => {
      bruto.prepare(`
        INSERT INTO caixa_movimentacoes (sessao_id, tipo, forma_pagamento, valor, descricao, ref_externa, criado_em)
        VALUES (?, 'venda', 'pix', 10, 'dup', 'comanda:x', ?)
      `).run(sessao.id, new Date().toISOString())
    }).toThrow(/UNIQUE/i)
  })

  it('permite varias movimentacoes sem ref_externa', () => {
    // Indice parcial: sangria, suprimento e venda de balcao nao tem referencia
    // externa, e todas gravam NULL — nao podem colidir entre si.
    ctx.db.caixa.sangria({ valor: 5 })
    ctx.db.caixa.sangria({ valor: 6 })
    ctx.db.caixa.registrarVenda({ valor: 7, formaPagamento: 'dinheiro' })
    ctx.db.caixa.registrarVenda({ valor: 8, formaPagamento: 'dinheiro' })
    const s = ctx.db.caixa.sessaoAtual()
    expect(ctx.db.caixa.movimentacoes(s.id)).toHaveLength(4)
  })

  it('duplicata nao soma no total da sessao', () => {
    ctx.db.caixa.registrarVenda({ valor: 25, formaPagamento: 'pix', refExterna: 'comanda:y' })
    ctx.db.caixa.registrarVenda({ valor: 25, formaPagamento: 'pix', refExterna: 'comanda:y' })
    expect(ctx.db.caixa.sessaoAtual().total_pix).toBe(25)
  })
})
