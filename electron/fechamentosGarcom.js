// O Supabase mantém cada fechamento pendente até o commit no SQLite.
function criarImportadorFechamentos({ listar, registrar, confirmar, aoRegistrar, aoFalhar }) {
  let execucao

  async function importar() {
    let cursor = 0
    for (;;) {
      const registros = await listar(cursor)
      if (!registros.length) return

      for (const registro of registros) {
        cursor = registro.id
        try {
          const resultado = await registrar(registro)
          if (resultado.caixaFechado) return
          if (!resultado.duplicada) aoRegistrar?.(registro)
          await confirmar(registro.id)
        } catch (erro) {
          aoFalhar?.(erro, registro.id)
        }
      }
    }
  }

  return () => {
    if (!execucao) {
      execucao = importar().catch(erro => aoFalhar?.(erro)).finally(() => { execucao = null })
    }
    return execucao
  }
}

module.exports = { criarImportadorFechamentos }
