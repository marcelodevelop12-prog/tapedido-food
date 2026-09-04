const { createClient } = require('@supabase/supabase-js')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const ws = require('ws')

const sessao = require('./sessaoSupabase')
const { criarSupervisor } = require('./realtimeSupervisor')

const SUPABASE_URL = sessao.SUPABASE_URL
const SUPABASE_ANON_KEY = sessao.SUPABASE_ANON_KEY
const BUCKET = 'product-images'

let _supabase = null

function sb() {
  if (!_supabase) {
    _supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      // Usa o JWT da Edge Function `entrar` (carrega a claim loja_id) quando
      // existe; senão devolve a chave anon e nada muda. O supabase-js chama
      // isso tanto no REST quanto no Realtime — é o que garante que os canais
      // também vão autenticados, e não só as consultas.
      accessToken: async () => sessao.tokenAtual(),
      realtime: {
        transport: ws,
      },
      global: {
        // Trata o 401: renova a sessao uma vez e repete a chamada. Ver
        // electron/sessaoSupabase.js.
        fetch: sessao.criarFetch(fetch),
      },
    })
  }
  return _supabase
}

const agora = () => new Date().toISOString()

// ── Helpers ────────────────────────────────────────────────────────────────

// crypto.randomInt e nao Math.random: o codigo da loja e credencial de acesso do
// app do garcom, e Math.random e previsivel a partir de saidas observadas.
function gerarCodigoLoja() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let codigo = ''
  for (let i = 0; i < 6; i++) {
    codigo += chars[crypto.randomInt(chars.length)]
  }
  return codigo
}

// Codigo de garcom inicial. Antes toda loja nascia com '1234' fixo: quem
// descobrisse o codigo da loja entrava no salao de qualquer cliente.
function gerarCodigoGarcom() {
  return String(crypto.randomInt(1000, 10000))
}

// O codigo e sorteado, entao pode repetir. Duas lojas com o mesmo codigo fazem
// o app do garcom encontrar duas linhas: o .maybeSingle() estoura e, pior, o
// garcom pode acabar entrando na loja errada. Confere antes de usar.
async function codigoJaExiste(codigo) {
  const [emLojas, emConfig] = await Promise.all([
    sb().from('lojas').select('id').eq('codigo_loja', codigo).limit(1),
    sb().from('configuracoes').select('id').eq('codigo_loja', codigo).limit(1),
  ])
  // Na duvida (erro de rede), trata como existente para sortear outro
  if (emLojas.error || emConfig.error) return true
  return (emLojas.data?.length || 0) > 0 || (emConfig.data?.length || 0) > 0
}

async function gerarCodigoLojaUnico(tentativas = 8) {
  for (let i = 0; i < tentativas; i++) {
    const codigo = gerarCodigoLoja()
    if (!(await codigoJaExiste(codigo))) return codigo
  }
  return null
}

function salvarLog(db, operacao, status, erro = null) {
  try {
    db.prepare(
      'INSERT INTO sync_logs (operacao, status, erro, created_at) VALUES (?, ?, ?, ?)'
    ).run(operacao, status, erro ? String(erro).slice(0, 500) : null, agora())
  } catch {}
}

function extrairStoragePath(publicUrl) {
  if (!publicUrl) return null
  try {
    const match = publicUrl.match(/\/storage\/v1\/object\/public\/product-images\/(.+)/)
    return match ? match[1] : null
  } catch {
    return null
  }
}

async function garantirBucket() {
  try {
    const { data: buckets } = await sb().storage.listBuckets()
    const existe = (buckets || []).find(b => b.name === BUCKET)
    if (!existe) {
      await sb().storage.createBucket(BUCKET, { public: true })
    }
  } catch {}
}

async function uploadImagem(lojaId, supabaseId, imagemUrl) {
  if (!imagemUrl || !imagemUrl.startsWith('file:///')) return null
  try {
    await garantirBucket()

    // Converte file:///C:/... -> C:\...  no Windows
    let filePath = imagemUrl.replace('file:///', '')
    if (process.platform === 'win32') {
      filePath = filePath.replace(/\//g, '\\')
      if (filePath.startsWith('\\') && filePath[2] === ':') {
        filePath = filePath.slice(1)
      }
    }

    if (!fs.existsSync(filePath)) return null

    const ext = path.extname(filePath).toLowerCase() || '.jpg'
    const mimeTypes = { '.png': 'image/png', '.webp': 'image/webp' }
    const mimeType = mimeTypes[ext] || 'image/jpeg'
    const storagePath = `${lojaId}/${supabaseId}${ext}`
    const buffer = fs.readFileSync(filePath)

    const { error } = await sb().storage.from(BUCKET).upload(storagePath, buffer, {
      contentType: mimeType,
      upsert: true,
    })
    if (error) return null

    const { data } = sb().storage.from(BUCKET).getPublicUrl(storagePath)
    return data?.publicUrl || null
  } catch {
    return null
  }
}

async function deletarImagemStorage(storagePath) {
  if (!storagePath) return
  try {
    await sb().storage.from(BUCKET).remove([storagePath])
  } catch {}
}

// ── Tarefa 1 — Criacao de loja ─────────────────────────────────────────────

async function criarLoja(db, nomeLoja) {
  try {
    const lojaId = crypto.randomUUID()
    const codigoLoja = await gerarCodigoLojaUnico()
    if (!codigoLoja) {
      console.error('[supabaseSync] nao foi possivel gerar um codigo de loja unico')
      salvarLog(db, 'criar_loja', 'erro', 'codigo de loja unico nao gerado')
      return null
    }

    const { error: errLoja } = await sb().from('lojas').insert({
      id: lojaId,
      nome: nomeLoja || 'Minha Loja',
      cor_primaria: '#F97316',
      plano: 'compartilhado',
      codigo_loja: codigoLoja,
      ativo: true,
    })

    if (errLoja) {
      console.error('[supabaseSync] erro ao criar loja:', errLoja.message, errLoja.code, errLoja.details)
      salvarLog(db, 'criar_loja', 'erro', errLoja.message)
      return null
    }

    const codigoGarcom = gerarCodigoGarcom()
    const { error: errCfg } = await sb().from('configuracoes').insert({
      loja_id: lojaId,
      codigo_garcom: codigoGarcom,
      codigo_loja: codigoLoja,
    })
    if (errCfg) {
      console.error('[supabaseSync] erro ao criar configuracoes:', errCfg.message, errCfg.code)
      // Tenta UPDATE caso a linha já exista
      await sb().from('configuracoes').update({ codigo_loja: codigoLoja }).eq('loja_id', lojaId)
    }

    salvarLog(db, 'criar_loja', 'sucesso')
    return { lojaId, codigoLoja }
  } catch (err) {
    console.error('[supabaseSync] excecao em criarLoja:', err)
    salvarLog(db, 'criar_loja', 'erro', err.message)
    return null
  }
}

// ── Tarefa 2 — Sincronizacao de produtos ──────────────────────────────────

async function sincronizarProdutoCriado(db, produto, lojaId) {
  if (!lojaId) return
  try {
    const supabaseId = produto.supabase_id || crypto.randomUUID()

    // Salva o supabase_id localmente se ainda nao estava definido
    if (!produto.supabase_id) {
      db.prepare('UPDATE menu_items SET supabase_id = ? WHERE id = ?').run(supabaseId, produto.id)
    }

    let imagemUrl = produto.imagem || null
    if (imagemUrl && imagemUrl.startsWith('file:///')) {
      const url = await uploadImagem(lojaId, supabaseId, imagemUrl)
      if (url) {
        imagemUrl = url
        db.prepare('UPDATE menu_items SET imagem = ? WHERE id = ?').run(url, produto.id)
      }
    }

    const adicionais = produto.adicionais
      ? (typeof produto.adicionais === 'string' ? JSON.parse(produto.adicionais) : produto.adicionais)
      : []

    const { error } = await sb().from('menu_items').insert({
      id: supabaseId,
      loja_id: lojaId,
      name: produto.nome,
      description: produto.descricao || '',
      price: produto.preco,
      image: imagemUrl,
      category: produto.categoria || '',
      available: produto.disponivel !== 0,
      adicionais,
      sort_order: produto.sort_order || 0,
    })

    if (error) salvarLog(db, `produto_criar_${produto.id}`, 'erro', error.message)
    else salvarLog(db, `produto_criar_${produto.id}`, 'sucesso')
  } catch (err) {
    salvarLog(db, `produto_criar_${produto.id}`, 'erro', err.message)
  }
}

async function sincronizarProdutoAtualizado(db, produto, lojaId, imagemAnterior) {
  if (!lojaId || !produto.supabase_id) return
  try {
    let imagemUrl = produto.imagem || null

    if (imagemUrl && imagemUrl.startsWith('file:///')) {
      // Deleta imagem antiga do Storage se era uma URL do Supabase
      if (imagemAnterior && !imagemAnterior.startsWith('file:///')) {
        const oldPath = extrairStoragePath(imagemAnterior)
        if (oldPath) await deletarImagemStorage(oldPath)
      }

      const url = await uploadImagem(lojaId, produto.supabase_id, imagemUrl)
      if (url) {
        imagemUrl = url
        db.prepare('UPDATE menu_items SET imagem = ? WHERE id = ?').run(url, produto.id)
      }
    }

    const adicionais = produto.adicionais
      ? (typeof produto.adicionais === 'string' ? JSON.parse(produto.adicionais) : produto.adicionais)
      : []

    const { error } = await sb().from('menu_items').update({
      name: produto.nome,
      description: produto.descricao || '',
      price: produto.preco,
      image: imagemUrl,
      category: produto.categoria || '',
      available: produto.disponivel !== 0,
      adicionais,
      sort_order: produto.sort_order || 0,
    }).eq('id', produto.supabase_id)

    if (error) salvarLog(db, `produto_atualizar_${produto.id}`, 'erro', error.message)
    else salvarLog(db, `produto_atualizar_${produto.id}`, 'sucesso')
  } catch (err) {
    salvarLog(db, `produto_atualizar_${produto.id}`, 'erro', err.message)
  }
}

async function sincronizarProdutoDeletado(db, produtoSnapshot, lojaId) {
  if (!lojaId || !produtoSnapshot?.supabase_id) return
  try {
    // Deleta imagem do Storage se for URL publica do Supabase
    if (produtoSnapshot.imagem && !produtoSnapshot.imagem.startsWith('file:///')) {
      const storagePath = extrairStoragePath(produtoSnapshot.imagem)
      if (storagePath) await deletarImagemStorage(storagePath)
    }

    const { error } = await sb().from('menu_items').delete().eq('id', produtoSnapshot.supabase_id)
    if (error) salvarLog(db, `produto_deletar_${produtoSnapshot.id}`, 'erro', error.message)
    else salvarLog(db, `produto_deletar_${produtoSnapshot.id}`, 'sucesso')
  } catch (err) {
    salvarLog(db, `produto_deletar_${produtoSnapshot.id}`, 'erro', err.message)
  }
}

async function toggleDisponivelSupabase(db, supabaseId, disponivel) {
  if (!supabaseId) return
  try {
    const { error } = await sb().from('menu_items').update({ available: disponivel }).eq('id', supabaseId)
    if (error) salvarLog(db, `produto_toggle_${supabaseId}`, 'erro', error.message)
  } catch (err) {
    salvarLog(db, `produto_toggle_${supabaseId}`, 'erro', err.message)
  }
}

// ── Status de conexao ──────────────────────────────────────────────────────

async function verificarConexao() {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5000)
    // O signal precisa ser passado para a query, senao o timeout nao tem efeito
    // e a verificacao fica pendurada ate o timeout padrao da rede.
    const { error } = await sb().from('lojas').select('id').limit(1).abortSignal(controller.signal)
    clearTimeout(timer)
    return !error
  } catch {
    return false
  }
}

// ── Garcons ────────────────────────────────────────────────────────────────

async function listarGarcons(lojaId) {
  try {
    const { data, error } = await sb()
      .from('garcons')
      .select('*')
      .eq('loja_id', lojaId)
      .eq('ativo', true)
      .order('nome')
    if (error) return []
    return data || []
  } catch {
    return []
  }
}

async function adicionarGarcom(lojaId, nome, codigo) {
  const { data, error } = await sb()
    .from('garcons')
    .insert({ loja_id: lojaId, nome, codigo, ativo: true })
    .select()
    .single()
  if (error) throw new Error(error.message)
  return data
}

async function deletarGarcom(id) {
  const { error } = await sb().from('garcons').delete().eq('id', id)
  if (error) throw new Error(error.message)
  return { sucesso: true }
}

// ── Mesas ──────────────────────────────────────────────────────────────────

async function sincronizarMesaCriada(lojaId, mesa) {
  if (!lojaId) return null
  const { error } = await sb().from('mesas').insert({
    id: mesa.supabase_id,
    loja_id: lojaId,
    numero: mesa.numero,
    status: mesa.status || 'livre',
  })
  if (!error) {
    console.log('[supabaseSync] sincronizarMesaCriada OK: mesa', mesa.numero, mesa.supabase_id)
    return mesa.supabase_id
  }

  console.error('[supabaseSync] sincronizarMesaCriada ERRO:', error.message, error.code, error.details)

  // Conflict: mesa with same numero already exists in Supabase (previous sync).
  // Fetch existing id so SQLite uses the same UUID the garcom app already knows.
  try {
    const { data: existente } = await sb()
      .from('mesas')
      .select('id')
      .eq('loja_id', lojaId)
      .eq('numero', mesa.numero)
      .maybeSingle()
    if (existente?.id) {
      console.log('[supabaseSync] sincronizarMesaCriada: reusing existing id', existente.id, 'for mesa', mesa.numero)
      return existente.id
    }
  } catch (e) {
    console.error('[supabaseSync] sincronizarMesaCriada fallback error:', e.message)
  }
  return null
}

async function sincronizarMesaAtualizada(lojaId, mesa) {
  if (!lojaId || !mesa.supabase_id) return
  const { error } = await sb().from('mesas').update({
    numero: mesa.numero,
    status: mesa.status || 'livre',
  }).eq('id', mesa.supabase_id)
  if (error) {
    console.error('[supabaseSync] sincronizarMesaAtualizada ERRO:', error.message, error.code)
  }
}

async function sincronizarMesaDeletada(supabaseId) {
  if (!supabaseId) return
  const { error } = await sb().from('mesas').delete().eq('id', supabaseId)
  if (error) {
    console.error('[supabaseSync] sincronizarMesaDeletada ERRO:', error.message, error.code)
  }
}

// Fallback para mesa sem supabase_id. Fica aqui para o main.js nao precisar
// instanciar um segundo cliente Supabase (com a chave repetida) a cada chamada.
async function deletarMesaPorNumero(lojaId, numero) {
  if (!lojaId || numero == null) return
  const { error } = await sb().from('mesas').delete().eq('loja_id', lojaId).eq('numero', numero)
  if (error) {
    console.error('[supabaseSync] deletarMesaPorNumero ERRO:', error.message, error.code)
  }
}

async function fecharComandaSupabase(mesaSupabaseId) {
  if (!mesaSupabaseId) {
    console.error('[supabaseSync] fecharComandaSupabase: mesaSupabaseId e null/undefined — abortando')
    return
  }

  console.log('[supabaseSync] fecharComandaSupabase: iniciando para mesa.supabase_id =', mesaSupabaseId)

  // Fecha a comanda ativa no Supabase — erros aqui nao bloqueiam o UPDATE da mesa
  try {
    const { data: dataComanda, error: errComanda } = await sb()
      .from('comandas')
      .update({ status: 'fechada', fechado_em: new Date().toISOString() })
      .eq('mesa_id', mesaSupabaseId)
      .eq('status', 'aberta')
      .select('id')
    if (errComanda) {
      console.error('[supabaseSync] UPDATE comandas -> ERRO:', errComanda.message, errComanda.details)
    } else {
      console.log('[supabaseSync] UPDATE comandas -> OK, linhas afetadas:', dataComanda?.length ?? 0)
    }
  } catch (e) {
    console.error('[supabaseSync] UPDATE comandas -> excecao:', e.message)
  }

  // Libera a mesa no Supabase
  try {
    const { data: dataMesa, error: errMesa } = await sb()
      .from('mesas')
      .update({ status: 'livre' })
      .eq('id', mesaSupabaseId)
      .select('id, status')
    if (errMesa) {
      console.error('[supabaseSync] UPDATE mesas -> ERRO:', errMesa.message, errMesa.details)
    } else {
      console.log('[supabaseSync] UPDATE mesas -> OK:', dataMesa)
    }
  } catch (e) {
    console.error('[supabaseSync] UPDATE mesas -> excecao:', e.message)
  }
}

async function sincronizarTodasMesas(lojaId, mesas) {
  if (!lojaId || !mesas?.length) return []
  try {
    const mapeamento = mesas.map(m => ({
      localId: m.id,
      supabaseId: m.supabase_id || crypto.randomUUID(),
      numero: m.numero,
      nome: m.nome || `Mesa ${m.numero}`,
      status: m.status || 'livre',
    }))
    const rows = mapeamento.map(({ supabaseId, numero, nome, status }) => ({
      id: supabaseId,
      loja_id: lojaId,
      numero,
      nome,
      status,
    }))
    console.log('[supabaseSync] sincronizarTodasMesas: enviando', rows.length, 'mesas para loja_id', lojaId)
    console.log('[supabaseSync] rows:', JSON.stringify(rows))
    const { error, data } = await sb().from('mesas').upsert(rows, { onConflict: 'id' })
    if (error) {
      console.error('[supabaseSync] sincronizarTodasMesas ERRO:', error.message, error.code, error.details, error.hint)
      return []
    }
    console.log('[supabaseSync] sincronizarTodasMesas OK:', mapeamento.length, 'mesas. data:', JSON.stringify(data))
    return mapeamento.map(({ localId, supabaseId }) => ({ localId, supabaseId }))
  } catch (err) {
    console.error('[supabaseSync] sincronizarTodasMesas excecao:', err?.message || err)
    return []
  }
}


// Reconcile supabase_ids on startup.
// Ensures SQLite mesas use the same UUID as Supabase (and the garcom app).
// Called once when the app starts. rawDb = better-sqlite3 instance.
async function reconciliarMesasStartup(rawDb, lojaId) {
  if (!lojaId) return
  try {
    const { data: remotas, error } = await sb()
      .from('mesas')
      .select('id, numero')
      .eq('loja_id', lojaId)

    if (error || !remotas?.length) return

    const locais = rawDb.prepare('SELECT id, numero, supabase_id FROM mesas').all()
    let atualizadas = 0

    for (const local of locais) {
      const remota = remotas.find(r => r.id === local.supabase_id || r.numero === local.numero)
      if (remota && remota.id !== local.supabase_id) {
        rawDb.prepare('UPDATE mesas SET supabase_id = ? WHERE id = ?').run(remota.id, local.id)
        console.log('[supabaseSync] reconciliar: mesa', local.numero, local.supabase_id, '->', remota.id)
        atualizadas++
      }
    }

    if (atualizadas > 0) {
      console.log('[supabaseSync] reconciliar: fixed', atualizadas, 'mesa(s)')
    }
  } catch (e) {
    console.error('[supabaseSync] reconciliarMesasStartup error:', e.message)
  }
}

// ── Realtime ──────────────────────────────────────────────────────────────────

// Cache de comanda_id -> pertence a esta loja. Evita uma consulta por item.
// Como o canal recebe itens de TODAS as lojas, o cache cresceria sem limite num
// PDV que fica dias ligado. Descarta a entrada mais antiga ao atingir o teto.
const donoDaComanda = new Map()
const LIMITE_CACHE_COMANDAS = 500

function lembrarDono(comandaId, pertence) {
  if (donoDaComanda.size >= LIMITE_CACHE_COMANDAS) {
    const maisAntiga = donoDaComanda.keys().next().value
    donoDaComanda.delete(maisAntiga)
  }
  donoDaComanda.set(comandaId, pertence)
}

async function itemPertenceALoja(comandaId, lojaId) {
  if (!comandaId) return false
  if (donoDaComanda.has(comandaId)) return donoDaComanda.get(comandaId)
  try {
    const { data, error } = await sb()
      .from('comandas')
      .select('id')
      .eq('id', comandaId)
      .eq('loja_id', lojaId)
      .maybeSingle()
    if (error) return false
    const pertence = !!data
    lembrarDono(comandaId, pertence)
    return pertence
  } catch {
    return false
  }
}

// `comandas` no Supabase nao guarda o nome da mesa — so `mesa_id`. Precisa
// buscar em `mesas` pelo numero/nome pra identificar qual mesa fez o pedido;
// sem isto todo ticket de cozinha e todo pedido fechado pelo garcom mostrava
// so "Mesa" generico, sem dizer qual.
async function resolverNomeMesa(mesaId) {
  if (!mesaId) return 'Mesa'
  try {
    const { data } = await sb().from('mesas').select('numero, nome').eq('id', mesaId).maybeSingle()
    if (!data) return 'Mesa'
    return data.nome || `Mesa ${data.numero}`
  } catch {
    return 'Mesa'
  }
}

function iniciarRealtime(lojaId, mainWindow, db) {
  if (!lojaId) return

  let canal = null

  // O canal cai calado (ver electron/realtimeSupervisor.js). Este e o mais
  // critico dos quatro do PDV: e por ele que chega o item lancado pelo garcom.
  // Sem aviso, a cozinha simplesmente para de receber comanda e ninguem sabe.
  const supervisor = criarSupervisor({
    renovar: () => db?.licenca?.renovarSessaoSupabase?.({ forcar: true }),
    reconectar: () => {
      // Nome novo a cada tentativa: reaproveitar o anterior esbarra num canal
      // que o servidor ainda considera subscrito.
      if (canal) { try { sb().removeChannel(canal) } catch {} }
      montarCanal()
    },
    aoEstado: (estado) => {
      console.log('[Realtime] saude do canal:', estado)
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('realtime:estado', { canal: 'pdv-realtime', estado })
      }
    },
  })

  function montarCanal() {
    canal = sb().channel(`pdv-realtime-${Date.now()}`)
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'comanda_itens',
        // Filtro no servidor. Antes comanda_itens nao tinha loja_id e este canal
        // recebia os itens de TODAS as lojas — dado de um cliente trafegando para
        // a maquina de outro. A coluna e preenchida por trigger no banco, sempre
        // derivada da comanda, entao nao da para forjar pelo payload.
        filter: `loja_id=eq.${lojaId}`,
      }, async (payload) => {
        // Segunda barreira, de proposito: se o filtro acima for removido ou
        // configurado errado um dia, o vazamento nao volta silenciosamente.
        // O resultado fica em cache, entao custa uma consulta por comanda.
        if (!(await itemPertenceALoja(payload.new.comanda_id, lojaId))) return
        console.log('[Realtime] comanda_itens INSERT:', payload.new)
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('realtime:novoItem', payload.new)
        }
        // Vira um ticket de cozinha na esteira de Pedidos (Novo -> Preparando ->
        // Pronto), igual delivery. Antes disto, item pedido pelo garcom nao
        // aparecia em lugar nenhum ate a conta fechar — a cozinha nao tinha como
        // saber que tinha pedido novo.
        try {
          const { data: comanda } = await sb()
            .from('comandas')
            .select('mesa_id')
            .eq('id', payload.new.comanda_id)
            .maybeSingle()
          const mesaNome = await resolverNomeMesa(comanda?.mesa_id)
          db.pedidosCozinha.criar({
            mesa: mesaNome,
            nomeItem: payload.new.nome_item,
            quantidade: payload.new.quantidade,
          })
        } catch (err) {
          console.error('[Realtime] erro ao criar ticket de cozinha:', err.message)
        }
      })
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'comandas',
        filter: `loja_id=eq.${lojaId}`,
      }, async (payload) => {
        console.log('[Realtime] comandas UPDATE:', payload.new)
        if (payload.new.status !== 'fechada') return
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('realtime:comandaFechada', payload.new)
        }
        // Registra venda no caixa automaticamente e cria o pedido no historico.
        //
        // Cuidado: quando e o PROPRIO PDV que fecha a mesa, ele ja lancou a venda
        // no caixa e ja criou o pedido, e so depois marcou a comanda como fechada
        // no Supabase — o que faz este mesmo listener receber o eco da alteracao.
        // Repetir aqui duplicava toda venda de mesa fechada pelo PDV.
        //
        // Quem fecha pelo app do garcom sempre grava forma_pagamento; o PDV nao
        // grava. A ausencia do campo identifica o eco.
        const formaPagamento = payload.new.forma_pagamento
        const total = payload.new.total || 0
        const mesaNome = await resolverNomeMesa(payload.new.mesa_id)
        if (!formaPagamento) {
          console.log('[Realtime] comanda fechada pelo proprio PDV, venda ja lancada — ignorando')
        } else if (total > 0) {
          try {
            db.caixa.registrarVenda({
              formaPagamento,
              valor: total,
              descricao: 'Mesa fechada pelo garçom',
              refExterna: `comanda:${payload.new.id}`,
            })
            console.log('[Realtime] venda registrada no caixa:', total, formaPagamento)
          } catch (err) {
            console.error('[Realtime] erro ao registrar venda:', err.message)
          }
          // Sem isto a venda ficava so no caixa — nunca aparecia na esteira de
          // Pedidos (aba Finalizados), porque so o PDV fechando a propria mesa
          // criava esse registro. Mesmo bug de "path duplo" que o caixa ja
          // resolve com refExterna; aqui faltava o equivalente para pedidos.
          try {
            const { data: itensSupabase } = await sb()
              .from('comanda_itens')
              .select('*')
              .eq('comanda_id', payload.new.id)
            db.pedidos.criar({
              tipoEntrega: 'mesa',
              nomeCliente: mesaNome,
              mesa: mesaNome,
              formaPagamento,
              subtotal: total,
              total,
              status: 'entregue',
              itens: (itensSupabase || []).map(i => ({
                menuItemId: i.menu_item_id ?? null,
                nomeItem: i.nome_item,
                quantidade: i.quantidade,
                precoUnitario: i.preco_unitario,
                subtotal: i.subtotal ?? (i.preco_unitario * i.quantidade),
              })),
            })
            console.log('[Realtime] pedido registrado no historico:', payload.new.id)
          } catch (err) {
            console.error('[Realtime] erro ao registrar pedido da mesa:', err.message)
          }
        }
        // Qualquer ticket de cozinha que a mesa ainda tinha em aberto vira
        // 'entregue' — a mesa ja pagou e foi embora, nao faz sentido continuar
        // preso em "Novo"/"Preparando" na esteira.
        try {
          db.pedidosCozinha.resolverPorMesa(mesaNome)
        } catch (err) {
          console.error('[Realtime] erro ao resolver tickets de cozinha:', err.message)
        }
        // Impressao automatica se configurado
        try {
          const cfg = db.config.get()
          if (cfg?.impressao_automatica) {
            const itens = payload.new.itens || []
            db.impressao.recibo({
              tipo: 'mesa',
              mesa: mesaNome,
              formaPagamento: payload.new.forma_pagamento || 'dinheiro',
              total: payload.new.total || 0,
              itens,
            })
          }
        } catch (err) {
          console.error('[Realtime] erro ao imprimir recibo:', err.message)
        }
      })
      .subscribe(supervisor)
  }

  montarCanal()
}
module.exports = {
  criarLoja,
  sincronizarProdutoCriado,
  sincronizarProdutoAtualizado,
  sincronizarProdutoDeletado,
  toggleDisponivelSupabase,
  verificarConexao,
  listarGarcons,
  adicionarGarcom,
  deletarGarcom,
  salvarLog,
  gerarCodigoLoja,
  gerarCodigoLojaUnico,
  sincronizarMesaCriada,
  sincronizarMesaAtualizada,
  sincronizarMesaDeletada,
  deletarMesaPorNumero,
  gerarCodigoGarcom,
  sincronizarTodasMesas,
  reconciliarMesasStartup,
  fecharComandaSupabase,
  iniciarRealtime,
}

