import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { protocoloPermitido, PROTOCOLOS_PERMITIDOS } = require('../electron/urlExterna.js')

describe('protocoloPermitido', () => {
  it('aceita https e http', () => {
    expect(protocoloPermitido('https://wa.me/5521999999999?text=oi')).toBe(true)
    expect(protocoloPermitido('http://localhost:5173/x')).toBe(true)
  })

  it('aceita mailto e tel', () => {
    expect(protocoloPermitido('mailto:suporte@tapedido.com')).toBe(true)
    expect(protocoloPermitido('tel:+552199999999')).toBe(true)
  })

  it('recusa file:', () => {
    // shell.openExternal com file:// executa o binario no Windows. Sem esta
    // trava, qualquer XSS no renderer viraria execucao de codigo.
    expect(protocoloPermitido('file:///C:/Windows/System32/calc.exe')).toBe(false)
  })

  it('recusa outros protocolos', () => {
    for (const url of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'ms-msdt:/id PCWDiagnostic',
      'smb://servidor/share',
      'vbscript:msgbox',
    ]) {
      expect(protocoloPermitido(url), url).toBe(false)
    }
  })

  it('recusa entrada que nem e URL', () => {
    expect(protocoloPermitido('')).toBe(false)
    expect(protocoloPermitido(null)).toBe(false)
    expect(protocoloPermitido(undefined)).toBe(false)
    expect(protocoloPermitido('C:\\Windows\\calc.exe')).toBe(false)
    expect(protocoloPermitido({})).toBe(false)
  })

  it('nao se deixa enganar por espaco ou maiuscula no protocolo', () => {
    expect(protocoloPermitido('  https://exemplo.com  ')).toBe(true)
    expect(protocoloPermitido('HTTPS://exemplo.com')).toBe(true)
    expect(protocoloPermitido('  FILE:///C:/x.exe')).toBe(false)
  })

  it('recusa protocolo que apenas comeca com um permitido', () => {
    // 'https-evil:' comeca com 'https' mas nao e https.
    expect(protocoloPermitido('https-evil://exemplo.com')).toBe(false)
    expect(protocoloPermitido('telnet://servidor')).toBe(false)
  })

  it('expoe a lista de permitidos', () => {
    expect(PROTOCOLOS_PERMITIDOS).toEqual(['https:', 'http:', 'mailto:', 'tel:'])
  })
})
