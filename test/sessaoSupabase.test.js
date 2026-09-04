import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const caminhoModulo = require.resolve('../electron/sessaoSupabase.js')

// A sessao vive em escopo de modulo (token, arquivo, promise de renovacao em
// curso). Sem limpar o cache, o segundo teste herdaria o token do primeiro.
function carregar(pasta) {
  delete require.cache[caminhoModulo]
  const s = require(caminhoModulo)
  s.configurar(pasta)
  return s
}

const DIA = 86400 * 1000
const emDias = (n) => new Date(Date.now() + n * DIA).toISOString()

// JWT de mentira: o app nunca decodifica o token, so o repassa. O que importa
// no teste e que seja um valor reconhecivel e distinto da chave anon.
const TOKEN = 'jwt.de.teste.assinado.pelo.servidor'

let pasta, sessao, fetchOriginal

function responder(status, corpo) {
  return { status, ok: status >= 200 && status < 300, json: async () => corpo }
}

beforeEach(() => {
  pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'tapedido-sessao-'))
  fetchOriginal = globalThis.fetch
  sessao = carregar(pasta)
})

afterEach(() => {
  globalThis.fetch = fetchOriginal
  delete require.cache[caminhoModulo]
  try { fs.rmSync(pasta, { recursive: true, force: true }) } catch {}
  vi.restoreAllMocks()
})

const CREDENCIAIS = { chave: 'TPF-1111-2222-3333', machineId: 'maquina-1', lojaId: null }

function arquivoSessao() {
  return path.join(pasta, 'sessao-supabase.json')
}

describe('token da Edge Function entrar', () => {
  it('sem sessao, usa a chave anon — o app funciona como antes', () => {
    expect(sessao.tokenAtual()).toBe(sessao.SUPABASE_ANON_KEY)
    expect(sessao.lojaDoToken()).toBe(null)
    expect(sessao.precisaRenovar()).toBe(true)
  })

  it('depois de entrar, toda chamada seguinte usa o token no lugar da chave anon', async () => {
    globalThis.fetch = vi.fn(async () => responder(200, {
      sucesso: true, token: TOKEN, loja_id: 'loja-uuid', expira_em: emDias(30),
    }))

    const r = await sessao.renovar(CREDENCIAIS)

    expect(r).toEqual({ sucesso: true, lojaId: 'loja-uuid' })
    // Reuso: a segunda e a terceira leitura nao chamam o servidor de novo.
    expect(sessao.tokenAtual()).toBe(TOKEN)
    expect(sessao.tokenAtual()).toBe(TOKEN)
    expect(sessao.lojaDoToken()).toBe('loja-uuid')
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('manda tipo pdv com a chave de licenca e o machine_id', async () => {
    globalThis.fetch = vi.fn(async () => responder(200, {
      sucesso: true, token: TOKEN, loja_id: 'l1', expira_em: emDias(30),
    }))

    await sessao.renovar({ chave: 'TPF-1111', machineId: 'm9', lojaId: 'loja-local' })

    const [url, opcoes] = globalThis.fetch.mock.calls[0]
    expect(url).toContain('/functions/v1/entrar')
    expect(JSON.parse(opcoes.body)).toEqual({
      tipo: 'pdv', chave: 'TPF-1111', machine_id: 'm9', loja_id: 'loja-local',
    })
  })

  it('nao chama o servidor sem licenca ativada', async () => {
    globalThis.fetch = vi.fn()
    const r = await sessao.renovar({ chave: null, machineId: 'm1' })
    expect(r.sucesso).toBe(false)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('chamadas concorrentes compartilham uma unica ida ao servidor', async () => {
    globalThis.fetch = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 10))
      return responder(200, { sucesso: true, token: TOKEN, loja_id: 'l1', expira_em: emDias(30) })
    })

    await Promise.all([
      sessao.renovar(CREDENCIAIS), sessao.renovar(CREDENCIAIS), sessao.renovar(CREDENCIAIS),
    ])

    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })
})

describe('renovacao automatica', () => {
  it('token novo nao precisa renovar', async () => {
    globalThis.fetch = vi.fn(async () => responder(200, {
      sucesso: true, token: TOKEN, loja_id: 'l1', expira_em: emDias(30),
    }))
    await sessao.renovar(CREDENCIAIS)
    expect(sessao.precisaRenovar()).toBe(false)
  })

  it('pede renovacao antes de vencer, nao depois', async () => {
    // Vencer para so entao renovar deixaria o app na chave anon no intervalo —
    // e, com a RLS fechada, isso e o app parado no meio do servico.
    globalThis.fetch = vi.fn(async () => responder(200, {
      sucesso: true, token: TOKEN, loja_id: 'l1', expira_em: emDias(3),
    }))
    await sessao.renovar(CREDENCIAIS)

    expect(sessao.precisaRenovar()).toBe(true)
    // Ainda vale: continua usando o token enquanto a renovacao nao acontece.
    expect(sessao.tokenAtual()).toBe(TOKEN)
  })

  it('token vencido volta para a chave anon', async () => {
    globalThis.fetch = vi.fn(async () => responder(200, {
      sucesso: true, token: TOKEN, loja_id: 'l1', expira_em: emDias(-1),
    }))
    await sessao.renovar(CREDENCIAIS)

    expect(sessao.tokenAtual()).toBe(sessao.SUPABASE_ANON_KEY)
    expect(sessao.lojaDoToken()).toBe(null)
    expect(sessao.precisaRenovar()).toBe(true)
  })

  it('a sessao sobrevive ao fechar e abrir o app', async () => {
    globalThis.fetch = vi.fn(async () => responder(200, {
      sucesso: true, token: TOKEN, loja_id: 'loja-uuid', expira_em: emDias(30),
    }))
    await sessao.renovar(CREDENCIAIS)

    const reaberto = carregar(pasta)

    expect(reaberto.tokenAtual()).toBe(TOKEN)
    expect(reaberto.lojaDoToken()).toBe('loja-uuid')
  })
})

describe('fallback quando entrar falha', () => {
  it('503 (JWT_SECRET ausente) nao trava nada: segue na chave anon', async () => {
    globalThis.fetch = vi.fn(async () => responder(503, { sucesso: false, erro: 'Servico indisponivel' }))

    const r = await sessao.renovar(CREDENCIAIS)

    expect(r).toEqual({ sucesso: false, indisponivel: true })
    expect(sessao.tokenAtual()).toBe(sessao.SUPABASE_ANON_KEY)
  })

  it('erro de rede nao trava nada: segue na chave anon', async () => {
    globalThis.fetch = vi.fn(async () => { throw new Error('getaddrinfo ENOTFOUND') })

    const r = await sessao.renovar(CREDENCIAIS)

    expect(r).toEqual({ sucesso: false, indisponivel: true })
    expect(sessao.tokenAtual()).toBe(sessao.SUPABASE_ANON_KEY)
  })

  it('indisponibilidade preserva o token que ja existia', async () => {
    globalThis.fetch = vi.fn(async () => responder(200, {
      sucesso: true, token: TOKEN, loja_id: 'l1', expira_em: emDias(30),
    }))
    await sessao.renovar(CREDENCIAIS)

    globalThis.fetch = vi.fn(async () => responder(503, {}))
    await sessao.renovar(CREDENCIAIS)

    // Rede caida nao e motivo para rebaixar o app: o token continua valendo.
    expect(sessao.tokenAtual()).toBe(TOKEN)
    expect(fs.existsSync(arquivoSessao())).toBe(true)
  })

  it('recusa explicita (403) descarta a sessao guardada', async () => {
    globalThis.fetch = vi.fn(async () => responder(200, {
      sucesso: true, token: TOKEN, loja_id: 'l1', expira_em: emDias(30),
    }))
    await sessao.renovar(CREDENCIAIS)

    // Licenca revogada ou maquina trocada: o token de antes nao vale mais.
    globalThis.fetch = vi.fn(async () => responder(403, { sucesso: false, erro: 'Licenca revogada' }))
    const r = await sessao.renovar(CREDENCIAIS)

    expect(r.sucesso).toBe(false)
    expect(r.indisponivel).toBeUndefined()
    expect(sessao.tokenAtual()).toBe(sessao.SUPABASE_ANON_KEY)
    expect(fs.existsSync(arquivoSessao())).toBe(false)
  })

  it('resposta 200 sem token e tratada como recusa, nao como sessao valida', async () => {
    globalThis.fetch = vi.fn(async () => responder(200, { sucesso: true }))
    const r = await sessao.renovar(CREDENCIAIS)
    expect(r.sucesso).toBe(false)
    expect(sessao.tokenAtual()).toBe(sessao.SUPABASE_ANON_KEY)
  })

  it('nao explode quando o corpo nem e JSON', async () => {
    globalThis.fetch = vi.fn(async () => ({
      status: 200, ok: true, json: async () => { throw new Error('nao e json') },
    }))
    const r = await sessao.renovar(CREDENCIAIS)
    expect(r.sucesso).toBe(false)
  })
})

// ── 401 vindo do PostgREST ──────────────────────────────────────────────────
// Renovar so pelo relogio nao cobre tudo: o servidor pode recusar um token que
// ainda nao venceu (segredo trocado no projeto, sessao invalidada). Sem isto o
// PDV ficaria com um token recusado ate a proxima janela de renovacao — dias.

describe('renovacao disparada por 401', () => {
  // O `renovador` e fornecido pelo db.js, que e quem sabe ler a licenca do
  // SQLite. Aqui ele e simulado.
  function comRenovador(fn) {
    sessao.registrarRenovador(fn)
  }

  function respostaSimples(status) {
    return { status, ok: status < 400, headers: new Headers() }
  }

  it('resposta normal passa direto, sem chamar o renovador', async () => {
    const renovador = vi.fn()
    comRenovador(renovador)
    const base = vi.fn(async () => respostaSimples(200))

    const r = await sessao.criarFetch(base)('https://x/rest/v1/pedidos', {})

    expect(r.status).toBe(200)
    expect(base).toHaveBeenCalledTimes(1)
    expect(renovador).not.toHaveBeenCalled()
  })

  it('401 renova e repete a chamada com o token novo', async () => {
    const renovador = vi.fn(async () => {
      globalThis.fetch = vi.fn(async () => responder(200, {
        sucesso: true, token: TOKEN, loja_id: 'l1', expira_em: emDias(30),
      }))
      return sessao.renovar(CREDENCIAIS)
    })
    comRenovador(renovador)

    const base = vi.fn()
      .mockResolvedValueOnce(respostaSimples(401))
      .mockResolvedValueOnce(respostaSimples(200))

    const r = await sessao.criarFetch(base)('https://x/rest/v1/pedidos', {
      headers: { Authorization: 'Bearer velho', apikey: 'anon' },
    })

    expect(r.status).toBe(200)
    expect(base).toHaveBeenCalledTimes(2)
    // A repeticao vai com o token novo — repetir com o mesmo levaria outro 401.
    const cabecalhos = new Headers(base.mock.calls[1][1].headers)
    expect(cabecalhos.get('Authorization')).toBe(`Bearer ${TOKEN}`)
    // apikey identifica o projeto, nao a sessao: continua sendo a chave anon.
    expect(cabecalhos.get('apikey')).toBe('anon')
  })

  it('renovacao falhou: devolve o 401 e o app segue no fallback de hoje', async () => {
    comRenovador(async () => ({ sucesso: false, indisponivel: true }))
    const base = vi.fn(async () => respostaSimples(401))

    const r = await sessao.criarFetch(base)('https://x/rest/v1/pedidos', {})

    expect(r.status).toBe(401)
    // Uma tentativa de renovacao, nao um retry as cegas.
    expect(base).toHaveBeenCalledTimes(1)
    expect(sessao.tokenAtual()).toBe(sessao.SUPABASE_ANON_KEY)
  })

  it('nao insiste depois de uma renovacao que falhou', async () => {
    // Servidor de licenca fora do ar: 200 requisicoes num turno de almoco nao
    // podem virar 200 chamadas a `entrar`.
    const renovador = vi.fn(async () => ({ sucesso: false, indisponivel: true }))
    comRenovador(renovador)
    const base = vi.fn(async () => respostaSimples(401))
    const f = sessao.criarFetch(base)

    await f('https://x/a', {})
    await f('https://x/b', {})
    await f('https://x/c', {})

    expect(renovador).toHaveBeenCalledTimes(1)
  })

  it('403 nao dispara renovacao — e a RLS negando, com token valido', async () => {
    const renovador = vi.fn()
    comRenovador(renovador)
    const base = vi.fn(async () => respostaSimples(403))

    const r = await sessao.criarFetch(base)('https://x/rest/v1/pedidos', {})

    expect(r.status).toBe(403)
    expect(renovador).not.toHaveBeenCalled()
  })

  it('sem renovador registrado nao quebra: devolve o 401', async () => {
    const base = vi.fn(async () => respostaSimples(401))
    const r = await sessao.criarFetch(base)('https://x/y', {})
    expect(r.status).toBe(401)
  })

  it('renovador que lanca nao derruba a chamada', async () => {
    comRenovador(async () => { throw new Error('boom') })
    const base = vi.fn(async () => respostaSimples(401))
    const r = await sessao.criarFetch(base)('https://x/y', {})
    expect(r.status).toBe(401)
  })
})

describe('o token e credencial', () => {
  it('nunca aparece no console, nem no sucesso nem na falha', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    globalThis.fetch = vi.fn(async () => responder(200, {
      sucesso: true, token: TOKEN, loja_id: 'l1', expira_em: emDias(30),
    }))
    await sessao.renovar(CREDENCIAIS)
    globalThis.fetch = vi.fn(async () => responder(403, { sucesso: false, erro: 'Credenciais invalidas' }))
    await sessao.renovar(CREDENCIAIS)

    const tudo = [...log.mock.calls, ...warn.mock.calls].flat().join(' ')
    expect(tudo).not.toContain(TOKEN)
    // A chave de licenca tambem nao: e o que se troca pelo token.
    expect(tudo).not.toContain(CREDENCIAIS.chave)
  })

  it('grava so na pasta do usuario, sem permissao para outros no POSIX', async () => {
    globalThis.fetch = vi.fn(async () => responder(200, {
      sucesso: true, token: TOKEN, loja_id: 'l1', expira_em: emDias(30),
    }))
    await sessao.renovar(CREDENCIAIS)

    const arq = arquivoSessao()
    expect(fs.existsSync(arq)).toBe(true)
    // O `mode: 0o600` do gravar() so vale no POSIX. No Windows — a unica
    // plataforma em que o PDV roda hoje — os bits sao ignorados e quem protege
    // e a ACL do perfil do usuario, exatamente como ja acontece com o SQLite
    // sem criptografia que fica na mesma pasta. Nao ha regressao a detectar
    // aqui, entao a assercao so existe onde o modo significa alguma coisa.
    if (process.platform !== 'win32') {
      expect(fs.statSync(arq).mode & 0o777).toBe(0o600)
    }
  })

  it('limpar apaga o arquivo, nao so a memoria', async () => {
    globalThis.fetch = vi.fn(async () => responder(200, {
      sucesso: true, token: TOKEN, loja_id: 'l1', expira_em: emDias(30),
    }))
    await sessao.renovar(CREDENCIAIS)

    sessao.limpar()

    expect(fs.existsSync(arquivoSessao())).toBe(false)
    expect(carregar(pasta).tokenAtual()).toBe(sessao.SUPABASE_ANON_KEY)
  })
})
