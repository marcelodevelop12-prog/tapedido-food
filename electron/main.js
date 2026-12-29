const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron')
const path = require('path')
const fs = require('fs')
const isDev = !app.isPackaged
const updater = require('./updater')
const supabaseSync = require('./supabaseSync')
const { protocoloPermitido } = require('./urlExterna')

let mainWindow
let importarFechamentosGarcom
let estaEmDemo = false

function createWindow() {
  Menu.setApplicationMenu(null)

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    titleBarStyle: 'default',
    title: 'TáPedido Food',
    icon: path.join(__dirname, '../assets/icons/icon.png'),
    show: false,
  })

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173')
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }

  mainWindow.webContents.on('console-message', (event, level, message) => {
    console.log(`[RENDERER LOG] ${message}`)
  })

  mainWindow.webContents.on('did-fail-load', (e, code, desc, url) => {
    console.error('[RENDERER] did-fail-load:', code, desc, url)
  })

  // DevTools só em desenvolvimento. Em produção ele expunha a chave anon e
  // deixava o gate de licença (estado React) trivialmente editável pelo cliente.
  if (isDev) {
    mainWindow.webContents.openDevTools()
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow.show()
    mainWindow.maximize()
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

// Duas instancias abrindo o mesmo SQLite geram numero de pedido repetido, duas
// sessoes de caixa abertas e venda lancada em dobro. A segunda instancia devolve
// o foco para a que ja esta rodando e sai.
const instanciaUnica = app.requestSingleInstanceLock()
if (!instanciaUnica) {
  console.log('[startup] ja existe uma instancia rodando, encerrando esta')
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

app.whenReady().then(() => {
  // ── Database handlers ────────────────────────────────────────────────────
  // Must be inside whenReady so app.getPath('userData') is available in db.js
  const db = require('./database/db')

  // Se a sessao anterior caiu com o demo ativo, o before-quit nao rodou e o banco
  // ficou com dados ficticios. Limpa antes de qualquer tela aparecer.
  try { db.licenca.limparDemoResidual() } catch (e) {
    console.error('[startup] limparDemoResidual falhou:', e.message)
  }

  // Pega o token com a claim loja_id (ver electron/sessaoSupabase.js). Não
  // espera: falhar aqui só mantém o app na chave anon, como é hoje.
  db.licenca.renovarSessaoSupabase().catch((e) => {
    console.error('[startup] renovarSessaoSupabase falhou:', e.message)
  })

  // Backup
  ipcMain.handle('backup:exportar', () => db.backup.exportar())
  ipcMain.handle('backup:importar', () => db.backup.importar())

  // Licença
  ipcMain.handle('licenca:verificar', () => db.licenca.verificar())
  ipcMain.handle('licenca:ativar', (_, chave) => db.licenca.ativar(chave))
  ipcMain.handle('licenca:ativarDemo', () => {
    estaEmDemo = true
    return db.licenca.ativarDemo()
  })
  ipcMain.handle('licenca:resetar', () => db.licenca.resetar())
  ipcMain.handle('licenca:verificarPeriodico', async () => {
    const r = await db.licenca.verificarPeriodicamente()
    // Mesma cadência da verificação de licença: renova o token quando estiver
    // perto de vencer. `renovarSessaoSupabase` sai na hora se ainda está válido.
    db.licenca.renovarSessaoSupabase().catch(() => {})
    return r
  })
  ipcMain.handle('licenca:info', () => db.licenca.info())

  // Token da sessão para o renderer (realtime). Devolve a chave anon quando não
  // há token — ver electron/sessaoSupabase.js.
  ipcMain.handle('sessao:token', () => {
    try { return require('./sessaoSupabase').tokenAtual() } catch { return null }
  })

  // Pedido de renovacao vindo do renderer: e o que a tela faz quando um canal
  // de realtime cai com o token recusado. Forca porque o token pode estar
  // dentro do prazo e mesmo assim ter sido rejeitado pelo servidor.
  ipcMain.handle('sessao:renovar', async () => {
    try { return await db.licenca.renovarSessaoSupabase({ forcar: true }) } catch (e) {
      console.error('[sessao] renovacao pedida pelo renderer falhou:', e.message)
      return { sucesso: false }
    }
  })

  // Loja
  ipcMain.handle('loja:get', () => db.loja.get())
  ipcMain.handle('loja:update', (_, dados) => db.loja.update(dados))

  // Produtos / Cardápio
  ipcMain.handle('produtos:listar', () => db.produtos.listar())
  ipcMain.handle('produtos:criar', (_, dados) => db.produtos.criar(dados))
  ipcMain.handle('produtos:atualizar', (_, dados) => db.produtos.atualizar(dados))
  ipcMain.handle('produtos:deletar', (_, id) => db.produtos.deletar(id))
  ipcMain.handle('produtos:toggleDisponivel', (_, id) => db.produtos.toggleDisponivel(id))
  ipcMain.handle('produtos:buscarPorCodigoBarras', (_, codigo) => db.produtos.buscarPorCodigoBarras(codigo))

  // Categorias
  ipcMain.handle('categorias:listar', (_, incluirInativas) => db.categorias.listar(incluirInativas))
  ipcMain.handle('categorias:criar', (_, dados) => db.categorias.criar(dados))
  ipcMain.handle('categorias:atualizar', (_, dados) => db.categorias.atualizar(dados))
  ipcMain.handle('categorias:deletar', (_, id) => db.categorias.deletar(id))

  // Mesas
  ipcMain.handle('mesas:listar', () => db.mesas.listar())
  ipcMain.handle('mesas:criar', async (_, dados) => {
    const mesa = db.mesas.criar(dados)
    const lojaId = db.config.get()?.supabase_loja_id
    if (lojaId) {
      const supabaseId = await supabaseSync.sincronizarMesaCriada(lojaId, mesa)
      // Se o Supabase retornou um ID diferente (conflito com mesa já existente),
      // atualiza o SQLite para usar o UUID que o garçom já conhece.
      if (supabaseId && supabaseId !== mesa.supabase_id) {
        db.getRawDb().prepare('UPDATE mesas SET supabase_id = ? WHERE id = ?').run(supabaseId, mesa.id)
        mesa.supabase_id = supabaseId
        console.log('[mesas:criar] supabase_id corrigido para', supabaseId)
      }
    }
    return mesa
  })

  ipcMain.handle('mesas:atualizarSupabaseId', (_, { localId, supabaseId }) => {
    db.getRawDb().prepare('UPDATE mesas SET supabase_id = ? WHERE id = ?').run(supabaseId, localId)
    return { sucesso: true }
  })
  ipcMain.handle('mesas:atualizar', async (_, dados) => {
    const mesa = db.mesas.atualizar(dados)
    const lojaId = db.config.get()?.supabase_loja_id
    if (lojaId && mesa.supabase_id) await supabaseSync.sincronizarMesaAtualizada(lojaId, mesa)
    return mesa
  })
  // Fechamento de conta de mesa: caixa + comanda + pedido numa transacao so.
  ipcMain.handle('mesas:fecharConta', (_, dados) => db.mesas.fecharConta(dados))

  ipcMain.handle('mesas:deletar', async (_, id) => {
    const resultado = db.mesas.deletar(id)
    const lojaId = db.config.get()?.supabase_loja_id
    if (lojaId) {
      if (resultado.supabase_id) {
        await supabaseSync.sincronizarMesaDeletada(resultado.supabase_id)
      } else {
        // Fallback: deleta pelo numero da mesa no Supabase
        await supabaseSync.deletarMesaPorNumero(lojaId, resultado.numero)
        console.log('[mesas:deletar] fallback delete por numero:', resultado.numero)
      }
    }
    return resultado
  })

  // Comandas
  ipcMain.handle('comandas:abrir', (_, mesaId) => db.comandas.abrir(mesaId))
  ipcMain.handle('comandas:fechar', (_, id) => db.comandas.fechar(id))
  ipcMain.handle('comandas:getByMesa', (_, mesaId) => db.comandas.getByMesa(mesaId))
  ipcMain.handle('comandas:addItem', (_, dados) => db.comandas.addItem(dados))
  ipcMain.handle('comandas:removeItem', (_, id) => db.comandas.removeItem(id))
  ipcMain.handle('comandas:listarAbertas', () => db.comandas.listarAbertas())

  // Pedidos
  ipcMain.handle('pedidos:listar', (_, filtros) => db.pedidos.listar(filtros))
  ipcMain.handle('pedidos:criar', (_, dados) => db.pedidos.criar(dados))
  ipcMain.handle('pedidos:atualizar', (_, dados) => db.pedidos.atualizar(dados))
  ipcMain.handle('pedidos:getById', (_, id) => db.pedidos.getById(id))
  ipcMain.handle('pedidos:dashboard', (_, periodo) => db.pedidos.dashboard(periodo))

  // Pedidos de cozinha (tickets de item de mesa vindos do garcom)
  ipcMain.handle('pedidosCozinha:listar', () => db.pedidosCozinha.listar())
  ipcMain.handle('pedidosCozinha:atualizar', (_, dados) => db.pedidosCozinha.atualizar(dados))
  ipcMain.handle('pedidosCozinha:resolverPorMesa', (_, mesa) => db.pedidosCozinha.resolverPorMesa(mesa))

  // Estoque
  ipcMain.handle('estoque:listar', () => db.estoque.listar())
  ipcMain.handle('estoque:movimentar', (_, dados) => db.estoque.movimentar(dados))
  ipcMain.handle('estoque:alertas', () => db.estoque.alertas())
  ipcMain.handle('estoque:historico', (_, produtoId) => db.estoque.historico(produtoId))

  // Caixa
  ipcMain.handle('caixa:sessaoAtual', () => db.caixa.sessaoAtual())
  ipcMain.handle('caixa:sessoes', (_, dias) => db.caixa.sessoes(dias))
  ipcMain.handle('caixa:abrir', async (_, dados) => {
    const sessao = db.caixa.abrir(dados)
    void importarFechamentosGarcom?.()
    return sessao
  })
  ipcMain.handle('caixa:fechar', (_, dados) => db.caixa.fechar(dados))
  ipcMain.handle('caixa:registrarVenda', (_, dados) => db.caixa.registrarVenda(dados))
  ipcMain.handle('caixa:registrarVendaDelivery', (_, dados) => db.caixa.registrarVendaDelivery(dados))
  ipcMain.handle('caixa:sangria', (_, dados) => db.caixa.sangria(dados))
  ipcMain.handle('caixa:suprimento', (_, dados) => db.caixa.suprimento(dados))
  ipcMain.handle('caixa:movimentacoes', (_, sessaoId) => db.caixa.movimentacoes(sessaoId))
  ipcMain.handle('caixa:resumo', (_, sessaoId) => db.caixa.resumo(sessaoId))

  // Financeiro
  ipcMain.handle('financeiro:contasPagar', () => db.financeiro.contasPagar())
  ipcMain.handle('financeiro:contasReceber', () => db.financeiro.contasReceber())
  ipcMain.handle('financeiro:criarContaPagar', (_, dados) => db.financeiro.criarContaPagar(dados))
  ipcMain.handle('financeiro:criarContaReceber', (_, dados) => db.financeiro.criarContaReceber(dados))
  ipcMain.handle('financeiro:pagarConta', (_, id) => db.financeiro.pagarConta(id))
  ipcMain.handle('financeiro:receberConta', (_, id) => db.financeiro.receberConta(id))
  ipcMain.handle('financeiro:fluxoCaixa', (_, periodo) => db.financeiro.fluxoCaixa(periodo))

  // Fornecedores
  ipcMain.handle('fornecedores:listar', () => db.fornecedores.listar())
  ipcMain.handle('fornecedores:criar', (_, dados) => db.fornecedores.criar(dados))
  ipcMain.handle('fornecedores:atualizar', (_, dados) => db.fornecedores.atualizar(dados))

  // Clientes
  ipcMain.handle('clientes:buscarPorTelefone', (_, telefone) => db.clientes.buscarPorTelefone(telefone))
  ipcMain.handle('clientes:listar', () => db.clientes.listar())
  ipcMain.handle('clientes:criar', (_, dados) => db.clientes.criar(dados))
  ipcMain.handle('clientes:atualizar', (_, dados) => db.clientes.atualizar(dados))

  // Entregadores
  ipcMain.handle('entregadores:listar', (_, incluirInativos) => db.entregadores.listar(incluirInativos))
  ipcMain.handle('entregadores:criar', (_, dados) => db.entregadores.criar(dados))
  ipcMain.handle('entregadores:atualizar', (_, dados) => db.entregadores.atualizar(dados))
  ipcMain.handle('entregadores:deletar', (_, id) => db.entregadores.deletar(id))

  // Colaboradores
  ipcMain.handle('colaboradores:listar', (_, incluirInativos) => db.colaboradores.listar(incluirInativos))
  ipcMain.handle('colaboradores:criar', (_, dados) => db.colaboradores.criar(dados))
  ipcMain.handle('colaboradores:atualizar', (_, dados) => db.colaboradores.atualizar(dados))
  ipcMain.handle('colaboradores:deletar', (_, id) => db.colaboradores.deletar(id))

  // Zonas de entrega
  ipcMain.handle('zonas:listar', () => db.zonas.listar())
  ipcMain.handle('zonas:criar', (_, dados) => db.zonas.criar(dados))
  ipcMain.handle('zonas:atualizar', (_, dados) => db.zonas.atualizar(dados))
  ipcMain.handle('zonas:deletar', (_, id) => db.zonas.deletar(id))

  // Relatórios
  ipcMain.handle('relatorios:vendas', (_, periodo) => db.relatorios.vendas(periodo))
  ipcMain.handle('relatorios:produtosMaisVendidos', (_, periodo) => db.relatorios.produtosMaisVendidos(periodo))
  ipcMain.handle('relatorios:estoque', () => db.relatorios.estoque())
  ipcMain.handle('relatorios:custoLucro', (_, periodo) => db.relatorios.custoLucro(periodo))

  // Configurações
  ipcMain.handle('config:get', () => db.config.get())
  ipcMain.handle('config:update', (_, dados) => db.config.update(dados))
  ipcMain.handle('config:resetDemo', () => db.config.resetDemo())

  // Impressão
  ipcMain.handle('impressao:comanda', (_, dados) => db.impressao.comanda(dados))
  ipcMain.handle('impressao:recibo', (_, dados) => db.impressao.recibo(dados))
  ipcMain.handle('impressao:teste', () => db.impressao.teste())

  // Lista as impressoras instaladas no Windows. Antes o lojista tinha que
  // digitar o nome exato como aparece no painel de controle — um espaco a mais
  // e a impressao falhava sem dizer por que.
  ipcMain.handle('impressao:listar', async () => {
    try {
      return await mainWindow.webContents.getPrintersAsync()
    } catch (err) {
      console.error('[impressao] nao foi possivel listar impressoras:', err.message)
      return []
    }
  })

  // Diálogo de arquivo
  ipcMain.handle('dialog:openFile', async (_, options) => {
    const result = await dialog.showOpenDialog(mainWindow, options)
    return result
  })

  // Upload de imagem do produto — abre seletor, copia para userData/images/, retorna file:// URL
  ipcMain.handle('imagem:salvar', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'Imagens', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
    })
    if (result.canceled || !result.filePaths.length) return null

    const src = result.filePaths[0]
    const imagesDir = path.join(app.getPath('userData'), 'images')
    if (!fs.existsSync(imagesDir)) fs.mkdirSync(imagesDir, { recursive: true })

    const ext = path.extname(src)
    const dest = path.join(imagesDir, `img_${Date.now()}${ext}`)
    fs.copyFileSync(src, dest)

    // Return a file:// URL so Electron's renderer can load it directly
    return 'file:///' + dest.replace(/\\/g, '/')
  })

  // Abre URL no navegador padrão do sistema. So os quatro protocolos que o app
  // usa — ver electron/urlExterna.js.
  ipcMain.handle('shell:openExternal', (_, url) => {
    if (!protocoloPermitido(url)) {
      console.warn('[shell] openExternal recusado, protocolo nao permitido:', url)
      return { sucesso: false, erro: 'Protocolo de link não permitido' }
    }
    shell.openExternal(url)
    return { sucesso: true }
  })

  // ── Supabase / App Garçom ─────────────────────────────────────────────────
  ipcMain.handle('supabase:statusConexao', () => supabaseSync.verificarConexao())

  ipcMain.handle('supabase:sincronizarLoja', async () => {
    try {
      const cfg = db.config.get()
      console.log('[SYNC] cfg atual:', JSON.stringify(cfg))
      if (cfg?.supabase_loja_id) {
        return { sucesso: true, codigoLoja: cfg.codigo_loja, jaExistia: true }
      }
      const loja = db.loja.get()
      console.log('[SYNC] loja local:', JSON.stringify(loja))
      const nomeLoja = loja?.nome || 'Minha Loja'
      const resultado = await supabaseSync.criarLoja(db.getRawDb(), nomeLoja)
      console.log('[SYNC] resultado criarLoja:', JSON.stringify(resultado))
      if (!resultado) return { sucesso: false, erro: 'Não foi possível conectar ao Supabase' }
      const updateResult = db.config.update({ supabase_loja_id: resultado.lojaId, codigo_loja: resultado.codigoLoja })
      console.log('[SYNC] update config:', JSON.stringify(updateResult))

      // Sincroniza mesas existentes com o Supabase
      const mesas = db.mesas.listar()
      if (mesas.length > 0) {
        const mapeamento = await supabaseSync.sincronizarTodasMesas(resultado.lojaId, mesas)
        const rawDb = db.getRawDb()
        for (const { localId, supabaseId } of mapeamento) {
          rawDb.prepare('UPDATE mesas SET supabase_id = ? WHERE id = ?').run(supabaseId, localId)
        }
        console.log('[SYNC] mesas sincronizadas:', mapeamento.length)
      }

      return { sucesso: true, codigoLoja: resultado.codigoLoja }
    } catch (err) {
      console.error('[SYNC] erro geral:', err)
      return { sucesso: false, erro: err.message }
    }
  })

  ipcMain.handle('garcons:listar', async () => {
    const cfg = db.config.get()
    if (!cfg?.supabase_loja_id) return []
    return supabaseSync.listarGarcons(cfg.supabase_loja_id)
  })

  ipcMain.handle('garcons:adicionar', async (_, nome, codigo) => {
    const cfg = db.config.get()
    if (!cfg?.supabase_loja_id) throw new Error('Loja ainda não configurada no Supabase')
    return supabaseSync.adicionarGarcom(cfg.supabase_loja_id, nome, codigo)
  })

  ipcMain.handle('garcons:deletar', async (_, id) => {
    return supabaseSync.deletarGarcom(id)
  })

  // ── Balança serial ────────────────────────────────────────────────────────
  const balanca = require('./balanca')

  function enviarAoRenderer(canal, payload) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(canal, payload)
  }

  // Assinado uma vez so: o renderer pode montar e desmontar o modal a vontade
  // sem que a conexao com a balanca seja reaberta.
  balanca.aoPeso(leitura => enviarAoRenderer('balanca:peso', leitura))
  balanca.aoStatus(status => enviarAoRenderer('balanca:status', status))

  ipcMain.handle('balanca:listarPortas', () => balanca.listarPortas())
  ipcMain.handle('balanca:conectar', (_, opts) => balanca.conectar(opts))
  ipcMain.handle('balanca:desconectar', () => { balanca.desconectar(); return true })
  ipcMain.handle('balanca:status', () => balanca.estaConectado())
  ipcMain.handle('balanca:solicitar', () => balanca.solicitarPeso())
  ipcMain.handle('balanca:ultimaLeitura', () => balanca.ultimaLeitura())

  // Diagnostico: captura crua para o cliente mandar o que a balanca dele emite.
  balanca.aoDiagnostico(d => enviarAoRenderer('balanca:diagnostico', d))
  ipcMain.handle('balanca:diagIniciar', () => balanca.iniciarDiagnostico())
  ipcMain.handle('balanca:diagParar', () => balanca.pararDiagnostico())
  ipcMain.handle('balanca:diagAtivo', () => balanca.diagnosticoAtivo())

  // Update handlers
  updater.registrarHandlers()

  console.log('handlers registered')

  createWindow()

  // Conecta a balanca no boot. Antes so o botao das Configuracoes conectava, o
  // que obrigava o operador a repetir isso toda vez que abria o PDV.
  const cfgBalanca = db.config.get()
  if (cfgBalanca?.balanca_porta) {
    const r = balanca.conectar({
      porta: cfgBalanca.balanca_porta,
      baud: cfgBalanca.balanca_baud,
      modo: cfgBalanca.balanca_modo,
    })
    if (!r.ok) console.error('[startup] balanca nao conectou:', r.erro)
  }

  // Inicia Realtime do app do garcom
  const realtimeCfg = db.config.get()
  if (realtimeCfg?.supabase_loja_id) {
    importarFechamentosGarcom = supabaseSync.iniciarRealtime(realtimeCfg.supabase_loja_id, mainWindow, db)
    console.log('[Realtime] iniciado para loja:', realtimeCfg.supabase_loja_id)

    // Reconcilia supabase_ids das mesas em background — corrige divergências entre
    // o UUID local e o UUID que o garçom usa (id das mesas no Supabase).
    setImmediate(() => {
      supabaseSync.reconciliarMesasStartup(db.getRawDb(), realtimeCfg.supabase_loja_id)
        .catch(e => console.error('[startup] reconciliarMesasStartup falhou:', e.message))
    })
  }
  updater.setupUpdater(mainWindow)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

} // fim do else de instanciaUnica

app.on('before-quit', () => {
  // Wipe demo data so the next launch starts fresh with the activation screen
  if (estaEmDemo) {
    try {
      const db = require('./database/db')
      db.licenca.limparDadosDemo()
    } catch {}
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

