const TAMANHO_PAGINA = 50

function criarImportadorCozinha({ cliente, lojaId, registrar, aoNovoItem, aoFalhar }) {
  let pendente
  let repetir = false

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
      if (comandas.length < TAMANHO_PAGINA) return
    }
  }

  return () => {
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
}

module.exports = { criarImportadorCozinha }
