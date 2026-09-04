// Whitelist de protocolo para `shell.openExternal`.
//
// O handler recebia qualquer string do renderer e entregava direto ao sistema.
// No Windows, `shell.openExternal('file:///C:/...exe')` executa o binario, entao
// qualquer XSS no renderer viraria execucao de codigo. Aqui so passam os quatro
// protocolos que o app realmente usa: link de ajuda, WhatsApp, e-mail e telefone.
const PROTOCOLOS_PERMITIDOS = ['https:', 'http:', 'mailto:', 'tel:']

function protocoloPermitido(url) {
  if (typeof url !== 'string') return false
  try {
    // `new URL` normaliza caixa e resolve o protocolo de verdade — comparar por
    // prefixo de string deixaria passar coisas como 'https-evil://'.
    return PROTOCOLOS_PERMITIDOS.includes(new URL(url.trim()).protocol)
  } catch {
    return false
  }
}

module.exports = { PROTOCOLOS_PERMITIDOS, protocoloPermitido }
