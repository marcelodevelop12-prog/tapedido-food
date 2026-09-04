import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { abrirBancoLimpo } = require('./helpers/banco.js')

const raizProjeto = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fonteDb = fs.readFileSync(path.join(raizProjeto, 'electron/database/db.js'), 'utf8')

let ctx
beforeEach(() => { ctx = abrirBancoLimpo() })
afterEach(() => ctx.fechar())

// ── Guarda estrutural (auditoria #1) ─────────────────────────────────────────
// A chave anon vai dentro do binario distribuido. Enquanto o app falar direto
// com a tabela `licencas`, o GRANT que permite isso precisa continuar aberto —
// e com ele qualquer um lista as chaves nao vendidas e ativa de graca. Estes
// testes existem para o fallback nao voltar sem querer.

describe('acesso a tabela licencas', () => {
  it('o app nao consulta nem escreve na tabela licencas', () => {
    expect(fonteDb).not.toMatch(/from\(\s*['"]licencas['"]\s*\)/)
  })

  it('toda licenca passa por Edge Function', () => {
    expect(fonteDb).toMatch(/chamarEdgeLicenca\(\s*['"]licenca-ativar['"]/)
    expect(fonteDb).toMatch(/chamarEdgeLicenca\(\s*['"]licenca-verificar['"]/)
  })

  it('nenhum outro arquivo do processo principal fala com a tabela licencas', () => {
    for (const arquivo of ['electron/main.js', 'electron/supabaseSync.js', 'electron/sessaoSupabase.js']) {
      const fonte = fs.readFileSync(path.join(raizProjeto, arquivo), 'utf8')
      expect(fonte, arquivo).not.toMatch(/from\(\s*['"]licencas['"]\s*\)/)
    }
  })

  it('o renderer tambem nao fala com a tabela licencas', () => {
    const fonte = fs.readFileSync(path.join(raizProjeto, 'src/lib/supabaseClient.js'), 'utf8')
    expect(fonte).not.toMatch(/licencas/)
  })
})

describe('licenca.ativar', () => {
  it('recusa chave vazia sem chamar o servidor', async () => {
    for (const chave of ['', '   ', null, undefined]) {
      const r = await ctx.db.licenca.ativar(chave)
      expect(r.sucesso).toBe(false)
      expect(r.erro).toMatch(/inv[aá]lida/i)
    }
    expect(ctx.db.licenca.verificar().ativa).toBe(false)
  })

  it('recusa chave sem nenhum caractere aproveitavel', async () => {
    const r = await ctx.db.licenca.ativar('---   ---')
    expect(r.sucesso).toBe(false)
    expect(r.erro).toMatch(/inv[aá]lida/i)
  })
})

describe('licenca.verificar', () => {
  it('sem licenca gravada, o app nao esta ativo', () => {
    expect(ctx.db.licenca.verificar()).toEqual({ ativa: false, demo: false })
  })

  it('licenca revogada bloqueia mesmo com a linha local presente', () => {
    ctx.db.getRawDb().prepare(`
      INSERT INTO licenca (chave, machine_id, ativada_em, modo_demo, revogada_em)
      VALUES ('TPF-1111-2222-3333', 'm1', ?, 0, ?)
    `).run(new Date().toISOString(), new Date().toISOString())
    expect(ctx.db.licenca.verificar()).toMatchObject({ ativa: false, cancelada: true })
  })

  it('modo demo nunca conta como licenca ativa', () => {
    ctx.db.licenca.ativarDemo()
    expect(ctx.db.licenca.verificar().ativa).toBe(false)
  })
})
