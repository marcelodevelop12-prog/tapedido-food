const TAMANHO_PAGINA = 50

function criarImportadorCozinha({ cliente, lojaId, registrar, listarAtivos, cancelar, aoNovoItem, aoCancelar, aoFalhar }) {
  let pendente
  let repetir = false

  async function reconciliarCancelamentos(comandas) {
    const ids = listarAtivos(comandas)
    for (let inicio = 0; inicio < ids.length; inicio += TAMANHO_PAGINA) {
      const lote = ids.slice(inicio, inicio + TAMANHO_PAGINA)
      // Uma busca pelos próprios IDs evita tratar uma página incompleta como remoção.
      const { data, error } = await cliente().from('comanda_itens').select('id')
        .eq('loja_id', lojaId).in('comanda_id', comandas).in('id', lote)
      if (error) throw error
      const presentes = new Set(data.map(item => item.id))
      const removidos = lote.filter(id => !presentes.has(id))
      if (removidos.length && cancelar(removidos)) aoCancelar?.()
    }
  }

  async function recuperar() {
    const supabase = cliente()
    let cursor = null
    for (;;) {
      let leitura = supabase.from('comandas')
        .select('id, mesa_id').eq('loja_id', lojaId).eq('status', 'aberta')
        .order('id').limit(TAMANHO_PAGINA)
      if (cursor) leitura = leitura.gt('id', cursor)
      const { data: comandas, error } = await leitura
      if (error) throw error
      if (!comandas.length) return
      cursor = comandas.at(-1).id

      const comandasPorId = new Map(comandas.map(c => [c.id, c]))
      const idsMesas = [...new Set(comandas.map(c => c.mesa_id).filter(Boolean))]
      const mesasPorId = new Map()
      if (idsMesas.length) {
        const { data: mesas, error: erroMesas } = await supabase.from('mesas')
          .select('id, nome, numero').eq('loja_id', lojaId).in('id', idsMesas)
        if (erroMesas) throw erroMesas
        for (const mesa of mesas) mesasPorId.set(mesa.id, mesa.nome || `Mesa ${mesa.numero}`)
      }

      for (let inicio = 0; ; inicio += TAMANHO_PAGINA) {
        const { data: itens, error: erroItens } = await supabase.from('comanda_itens')
          .select('id, comanda_id, nome_item, quantidade, created_at')
          .eq('loja_id', lojaId).in('comanda_id', [...comandasPorId.keys()])
          .order('created_at').order('id').range(inicio, inicio + TAMANHO_PAGINA - 1)
        if (erroItens) throw erroItens

        for (const item of itens) {
          const comanda = comandasPorId.get(item.comanda_id)
          if (!comanda) continue
          try {
            const { novo } = registrar({
              itemId: item.id,
              comandaId: comanda.id,
              mesa: mesasPorId.get(comanda.mesa_id) || 'Mesa',
              nomeItem: item.nome_item,
              quantidade: item.quantidade,
              criadoEm: item.created_at,
            })
            if (novo) aoNovoItem?.(item)
          } catch (erro) {
            aoFalhar?.(erro)
          }
        }
        if (itens.length < TAMANHO_PAGINA) break
      }
      await reconciliarCancelamentos([...comandasPorId.keys()])
      if (comandas.length < TAMANHO_PAGINA) return
    }
  }

  function importar() {
    if (pendente) {
      repetir = true
      return pendente
    }
    pendente = (async () => {
      do {
        repetir = false
        await recuperar()
      } while (repetir)
    })().catch(erro => aoFalhar?.(erro)).finally(() => { pendente = null })
    return pendente
  }
  return { importar, reconciliarCancelamentos }
}

module.exports = { criarImportadorCozinha }
