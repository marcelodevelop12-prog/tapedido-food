/**
 * Ferramenta de SUPORTE. Nao e etapa de release nem pre-requisito de update.
 *
 * A partir da 1.4.0 a limpeza de `ref_externa` duplicada acontece sozinha, na
 * migration que roda a cada abertura do app (limparRefExternaDuplicada, em
 * electron/database/db.js). Ninguem precisa rodar nada: a loja atualiza e o
 * banco fica consistente na primeira vez que o PDV abre.
 *
 * Este script existe para olhar um banco de fora, sem abrir o PDV, quando:
 *   - um cliente reclama de caixa que nao bate e voce quer ver o que a limpeza
 *     automatica removeu (le a tabela `migration_log`);
 *   - voce quer conferir um banco antes de mexer nele na mao.
 *
 * Nao altera nada: abre somente-leitura.
 *
 * Uso (com o PDV FECHADO):
 *   node scripts/diagnostico-ref-externa.js "<caminho do .db>"
 *
 * O better-sqlite3 e compilado para o ABI do Electron e nao carrega no Node do
 * sistema; nesse caso o script cai sozinho no `node:sqlite` (Node 22+). Se os
 * dois falharem, roda pelo Electron:
 *   npx electron scripts/diagnostico-ref-externa.js "<caminho do .db>"
 */
const path = require('path')

// Colunas mostradas em cada ocorrência, na ordem. Só entram as que existirem —
// banco de cliente antigo pode não ter passado por todas as migrations.
const COLUNAS_INTERESSE = ['id', 'tipo', 'forma_pagamento', 'valor', 'descricao', 'sessao_id', 'criado_em']

function primeiraLinha(msg) {
  return String(msg || '').split('\n')[0]
}

function abrirBanco(arquivo) {
  if (!require('fs').existsSync(arquivo)) {
    throw new Error(`Arquivo nao encontrado: ${arquivo}`)
  }
  try {
    const Database = require('better-sqlite3')
    return new Database(arquivo, { readonly: true, fileMustExist: true })
  } catch (err) {
    // ABI errado (Node do sistema x Electron) ou modulo ausente: o sqlite
    // embutido no Node 22+ tem a mesma API de prepare/all que precisamos.
    try {
      const { DatabaseSync } = require('node:sqlite')
      return new DatabaseSync(arquivo, { readOnly: true })
    } catch (err2) {
      throw new Error(
        `Nao foi possivel abrir o banco "${arquivo}".\n` +
        `  better-sqlite3: ${primeiraLinha(err.message)}\n` +
        `  node:sqlite: ${primeiraLinha(err2.message)}\n` +
        `  Se o arquivo existe e mesmo assim falhou, rode pelo Electron:\n` +
        `    npx electron scripts/diagnostico-ref-externa.js "<caminho>"`
      )
    }
  }
}

function colunasDisponiveis(db) {
  const nomes = new Set(db.prepare('PRAGMA table_info(caixa_movimentacoes)').all().map(c => c.name))
  return COLUNAS_INTERESSE.filter(c => nomes.has(c))
}

/**
 * Devolve [{ ref_externa, qtd, ocorrencias: [{...colunas}] }] para cada
 * `ref_externa` que aparece mais de uma vez. NULL nao entra: o indice e parcial
 * e varios NULL nao colidem.
 */
function encontrarDuplicatas(db) {
  const grupos = db.prepare(`
    SELECT ref_externa, COUNT(*) as qtd
    FROM caixa_movimentacoes
    WHERE ref_externa IS NOT NULL
    GROUP BY ref_externa
    HAVING COUNT(*) > 1
  `).all()

  if (grupos.length === 0) return []

  const cols = colunasDisponiveis(db)
  const selecao = cols.length ? cols.join(', ') : 'rowid as id'
  const ordem = cols.includes('id') ? 'ORDER BY id' : ''
  const consulta = db.prepare(
    `SELECT ${selecao} FROM caixa_movimentacoes WHERE ref_externa = ? ${ordem}`
  )

  return grupos.map(g => ({
    ref_externa: g.ref_externa,
    qtd: g.qtd,
    ocorrencias: consulta.all(g.ref_externa),
  }))
}

function formatarOcorrencia(o) {
  return '    ' + Object.entries(o).map(([k, v]) => `${k}=${v === null ? 'NULL' : v}`).join('  ')
}

/**
 * Le o que a limpeza automatica da migration removeu. Devolve [] em banco
 * anterior a 1.4.0, onde a tabela ainda nao existe.
 */
function lerLogLimpeza(db) {
  try {
    return db.prepare(`
      SELECT * FROM migration_log
      WHERE migracao = 'ref_externa_duplicada'
      ORDER BY executado_em, id
    `).all()
  } catch {
    return []
  }
}

function secaoHistorico(limpezas) {
  if (!limpezas || limpezas.length === 0) return []

  const total = limpezas.reduce((t, l) => t + (l.valor || 0), 0)
  const linhas = [
    '',
    `A limpeza automática já removeu ${limpezas.length} linha(s) duplicada(s), ` +
    `somando R$ ${total.toFixed(2)} descontados dos totais de caixa:`,
    '',
  ]
  for (const l of limpezas) {
    linhas.push(
      `    ${l.executado_em}  ref=${l.ref_externa}  removido id=${l.id_removido} ` +
      `(mantido id=${l.id_mantido})  valor=${l.valor}  ${l.forma_pagamento}  ` +
      `sessao=${l.sessao_id}  coluna=${l.coluna_ajustada || 'nenhuma'}  ` +
      `gravado_em=${l.criado_em_original}`
    )
  }
  return linhas
}

function montarRelatorio(duplicatas, arquivo, limpezas = []) {
  const linhas = [`Banco: ${arquivo}`, '']

  if (duplicatas.length === 0) {
    linhas.push('OK — nenhuma duplicata, índice pode ser criado com segurança.')
    linhas.push(...secaoHistorico(limpezas))
    return linhas.join('\n')
  }

  const excesso = duplicatas.reduce((t, d) => t + (d.qtd - 1), 0)
  linhas.push(
    `ATENÇÃO: ${duplicatas.length} ref_externa duplicadas, ${excesso} linhas em excesso.`,
    'O índice UNIQUE não vai ser criado enquanto elas existirem.',
    'Nada foi alterado — decida caso a caso qual linha manter.',
    ''
  )

  for (const d of duplicatas) {
    linhas.push(`  ref_externa: ${d.ref_externa}  (${d.qtd} ocorrências)`)
    for (const o of d.ocorrencias) linhas.push(formatarOcorrencia(o))
    linhas.push('')
  }

  linhas.push(...secaoHistorico(limpezas))
  return linhas.join('\n')
}

function main() {
  const arquivo = process.argv[2]
  if (!arquivo) {
    console.error('Uso: node scripts/diagnostico-ref-externa.js "<caminho do arquivo .db>"')
    process.exit(2)
  }

  let db
  try {
    db = abrirBanco(path.resolve(arquivo))
  } catch (err) {
    console.error(err.message)
    process.exit(2)
  }

  try {
    const duplicatas = encontrarDuplicatas(db)
    console.log(montarRelatorio(duplicatas, arquivo, lerLogLimpeza(db)))
    // Codigo 1 com duplicata, para dar para encadear numa checagem automatica.
    process.exit(duplicatas.length === 0 ? 0 : 1)
  } catch (err) {
    console.error('Falha ao consultar o banco:', err.message)
    process.exit(2)
  } finally {
    try { db.close() } catch {}
  }
}

if (require.main === module) main()

module.exports = { encontrarDuplicatas, montarRelatorio, lerLogLimpeza, colunasDisponiveis }
