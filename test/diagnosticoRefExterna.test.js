import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')
const { encontrarDuplicatas, montarRelatorio, lerLogLimpeza } =
  require('../scripts/diagnostico-ref-externa.js')

let pasta, arquivo, db

beforeEach(() => {
  pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'tapedido-diag-'))
  arquivo = path.join(pasta, 'teste.db')
  db = new Database(arquivo)
  db.exec(`
    CREATE TABLE caixa_movimentacoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sessao_id INTEGER,
      tipo TEXT,
      forma_pagamento TEXT,
      valor REAL,
      descricao TEXT,
      ref_externa TEXT,
      criado_em TEXT
    )
  `)
})

afterEach(() => {
  try { db.close() } catch {}
  fs.rmSync(pasta, { recursive: true, force: true })
})

function inserir({ tipo = 'venda', valor = 10, ref = null, criadoEm = '2026-09-01T10:00:00.000Z' }) {
  return db.prepare(`
    INSERT INTO caixa_movimentacoes (sessao_id, tipo, forma_pagamento, valor, descricao, ref_externa, criado_em)
    VALUES (1, ?, 'pix', ?, 'x', ?, ?)
  `).run(tipo, valor, ref, criadoEm).lastInsertRowid
}

describe('encontrarDuplicatas', () => {
  it('devolve lista vazia quando nao ha duplicata', () => {
    inserir({ ref: 'comanda:a' })
    inserir({ ref: 'comanda:b' })
    expect(encontrarDuplicatas(db)).toEqual([])
  })

  it('nao considera duplicata as linhas sem ref_externa', () => {
    // Sangria, suprimento e venda de balcao gravam NULL. O indice e parcial
    // justamente por isso — varios NULL nao colidem entre si.
    inserir({ tipo: 'sangria', ref: null })
    inserir({ tipo: 'suprimento', ref: null })
    inserir({ tipo: 'venda', ref: null })
    expect(encontrarDuplicatas(db)).toEqual([])
  })

  it('agrupa as ocorrencias de uma ref repetida', () => {
    const id1 = inserir({ ref: 'comanda:x', valor: 30, criadoEm: '2026-09-01T10:00:00.000Z' })
    const id2 = inserir({ ref: 'comanda:x', valor: 30, criadoEm: '2026-09-01T10:00:04.000Z' })

    const dups = encontrarDuplicatas(db)
    expect(dups).toHaveLength(1)
    expect(dups[0].ref_externa).toBe('comanda:x')
    expect(dups[0].qtd).toBe(2)
    expect(dups[0].ocorrencias.map(o => o.id)).toEqual([id1, id2])
  })

  it('traz as colunas que interessam para decidir qual linha manter', () => {
    inserir({ ref: 'comanda:y', valor: 42.5, tipo: 'venda' })
    inserir({ ref: 'comanda:y', valor: 42.5, tipo: 'venda' })

    const [dup] = encontrarDuplicatas(db)
    const primeira = dup.ocorrencias[0]
    expect(primeira).toHaveProperty('id')
    expect(primeira).toHaveProperty('valor', 42.5)
    expect(primeira).toHaveProperty('tipo', 'venda')
    expect(primeira).toHaveProperty('criado_em')
  })

  it('lista todas as refs duplicadas, nao so a primeira', () => {
    inserir({ ref: 'comanda:1' }); inserir({ ref: 'comanda:1' })
    inserir({ ref: 'comanda:2' }); inserir({ ref: 'comanda:2' }); inserir({ ref: 'comanda:2' })

    const dups = encontrarDuplicatas(db)
    expect(dups.map(d => d.ref_externa).sort()).toEqual(['comanda:1', 'comanda:2'])
    expect(dups.find(d => d.ref_externa === 'comanda:2').qtd).toBe(3)
  })

  it('nao quebra quando a tabela nao tem alguma coluna opcional', () => {
    // Banco de cliente muito antigo, antes de alguma migration.
    db.exec('DROP TABLE caixa_movimentacoes')
    db.exec(`CREATE TABLE caixa_movimentacoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, valor REAL, ref_externa TEXT
    )`)
    db.prepare('INSERT INTO caixa_movimentacoes (valor, ref_externa) VALUES (1, ?)').run('r')
    db.prepare('INSERT INTO caixa_movimentacoes (valor, ref_externa) VALUES (2, ?)').run('r')

    const dups = encontrarDuplicatas(db)
    expect(dups).toHaveLength(1)
    expect(dups[0].ocorrencias[0]).toHaveProperty('valor')
    expect(dups[0].ocorrencias[0]).not.toHaveProperty('tipo')
  })
})

describe('montarRelatorio', () => {
  it('avisa que o indice pode ser criado quando esta limpo', () => {
    const texto = montarRelatorio([], '/caminho/tapedido.db')
    expect(texto).toContain('OK — nenhuma duplicata, índice pode ser criado com segurança')
  })

  it('lista cada ocorrencia com os campos, sem sugerir apagar nada sozinho', () => {
    const texto = montarRelatorio([{
      ref_externa: 'comanda:x',
      qtd: 2,
      ocorrencias: [
        { id: 1, tipo: 'venda', valor: 30, criado_em: '2026-09-01T10:00:00.000Z' },
        { id: 7, tipo: 'venda', valor: 30, criado_em: '2026-09-01T10:00:04.000Z' },
      ],
    }], '/caminho/tapedido.db')

    expect(texto).toContain('comanda:x')
    expect(texto).toContain('2 ocorrências')
    expect(texto).toMatch(/id=1\b/)
    expect(texto).toMatch(/id=7\b/)
    expect(texto).toContain('2026-09-01T10:00:04.000Z')
    // O script nunca apaga: quem decide o que fica e uma pessoa.
    expect(texto).not.toMatch(/apaguei|removid|deletad/i)
  })

  it('conta o total de linhas em excesso', () => {
    const texto = montarRelatorio([
      { ref_externa: 'a', qtd: 2, ocorrencias: [{ id: 1 }, { id: 2 }] },
      { ref_externa: 'b', qtd: 3, ocorrencias: [{ id: 3 }, { id: 4 }, { id: 5 }] },
    ], '/x.db')
    // 2 refs duplicadas, 3 linhas a mais do que deveria existir.
    expect(texto).toContain('2 ref_externa duplicadas')
    expect(texto).toContain('3 linhas em excesso')
  })
})

// ── Leitura do historico da limpeza automatica ───────────────────────────────
// Depois da 1.4.0 a limpeza acontece sozinha na migration. O que sobra para o
// script e mostrar o que ela removeu, quando um cliente reclama de caixa.

describe('lerLogLimpeza', () => {
  function criarLog() {
    db.exec(`CREATE TABLE migration_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, migracao TEXT NOT NULL, ref_externa TEXT,
      id_removido INTEGER, id_mantido INTEGER, sessao_id INTEGER, tipo TEXT,
      forma_pagamento TEXT, valor REAL, coluna_ajustada TEXT,
      criado_em_original TEXT, executado_em TEXT NOT NULL
    )`)
  }

  it('devolve vazio quando a tabela de log nem existe', () => {
    // Banco de uma versao anterior a 1.4.0.
    expect(lerLogLimpeza(db)).toEqual([])
  })

  it('devolve vazio quando a migration nao removeu nada', () => {
    criarLog()
    expect(lerLogLimpeza(db)).toEqual([])
  })

  it('lista o que a migration removeu', () => {
    criarLog()
    db.prepare(`
      INSERT INTO migration_log (migracao, ref_externa, id_removido, id_mantido, sessao_id,
        tipo, forma_pagamento, valor, coluna_ajustada, criado_em_original, executado_em)
      VALUES ('ref_externa_duplicada', 'comanda:x', 2, 1, 5, 'venda', 'pix', 30, 'total_pix',
        '2026-09-01T10:00:04.000Z', '2026-09-03T21:00:00.000Z')
    `).run()

    const linhas = lerLogLimpeza(db)
    expect(linhas).toHaveLength(1)
    expect(linhas[0]).toMatchObject({ ref_externa: 'comanda:x', id_removido: 2, valor: 30 })
  })
})

describe('relatorio com historico de limpeza', () => {
  it('mostra o que a migration ja removeu, mesmo sem duplicata pendente', () => {
    const texto = montarRelatorio([], '/x.db', [
      { ref_externa: 'comanda:x', id_removido: 2, id_mantido: 1, valor: 30,
        forma_pagamento: 'pix', coluna_ajustada: 'total_pix', sessao_id: 5,
        criado_em_original: '2026-09-01T10:00:04.000Z', executado_em: '2026-09-03T21:00:00.000Z' },
    ])
    expect(texto).toContain('OK — nenhuma duplicata')
    expect(texto).toContain('limpeza automática já removeu 1 linha')
    expect(texto).toContain('comanda:x')
    expect(texto).toContain('total_pix')
  })

  it('nao inventa secao de historico quando nao houve limpeza', () => {
    const texto = montarRelatorio([], '/x.db', [])
    expect(texto).not.toMatch(/limpeza autom/i)
  })
})
